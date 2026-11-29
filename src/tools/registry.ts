import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { AlexandrieClient } from '../alexandrie/client.js';
import { errorToAgentMessage } from '../alexandrie/errors.js';
import type { Config, Toolset } from '../config.js';
import type { Logger } from '../logger.js';
import type { NodeService } from '../services/nodes.js';

export interface ToolContext {
  client: AlexandrieClient;
  nodes: NodeService;
  config: Config;
  logger: Logger;
}

/**
 * - `read`: never changes data
 * - `write`: creates or modifies data (hidden in read-only mode)
 * - `destructive`: deletes data or revokes access (hidden in read-only mode and when ALEXANDRIE_ALLOW_DESTRUCTIVE=false)
 */
export type ToolKind = 'read' | 'write' | 'destructive';

type Shape = z.ZodRawShape;

export interface ToolDefinition<S extends Shape> {
  name: string;
  title: string;
  description: string;
  toolset: Toolset;
  kind: ToolKind;
  /** Set for write tools that are safe to repeat with the same arguments. */
  idempotent?: boolean;
  /** True when the tool talks to services other than the configured Alexandrie instance. */
  openWorld?: boolean;
  input: S;
  handler: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext, extra: { signal: AbortSignal }) => Promise<CallToolResult>;
}

export function defineTool<S extends Shape>(def: ToolDefinition<S>): ToolDefinition<S> {
  return def;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyToolDefinition = ToolDefinition<any>;

export function isToolEnabled(def: AnyToolDefinition, config: Config): boolean {
  if (!config.safety.toolsets.has(def.toolset)) return false;
  if (config.safety.readOnly && def.kind !== 'read') return false;
  if (def.kind === 'destructive' && !config.safety.allowDestructive) return false;
  return true;
}

export function annotationsFor(def: AnyToolDefinition): ToolAnnotations {
  return {
    title: def.title,
    readOnlyHint: def.kind === 'read',
    destructiveHint: def.kind === 'destructive',
    idempotentHint: def.kind === 'read' ? true : (def.idempotent ?? false),
    openWorldHint: def.openWorld ?? false,
  };
}

export function registerTools(server: McpServer, defs: AnyToolDefinition[], ctx: ToolContext): string[] {
  const registered: string[] = [];
  for (const def of defs) {
    if (!isToolEnabled(def, ctx.config)) continue;
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.input,
        annotations: annotationsFor(def),
      },
      async (args: unknown, extra: { signal: AbortSignal }) => {
        const started = Date.now();
        try {
          const result = await def.handler(args as never, ctx, extra);
          ctx.logger.info('tool call', { tool: def.name, ms: Date.now() - started, ok: !result.isError });
          return result;
        } catch (err) {
          ctx.logger.warn('tool call failed', { tool: def.name, ms: Date.now() - started, error: (err as Error)?.message });
          return fail(errorToAgentMessage(err));
        }
      },
    );
    registered.push(def.name);
  }
  return registered;
}

// --- result helpers ----------------------------------------------------------

/** Successful result with a JSON payload (as text for every client + structuredContent). */
export function ok(data: Record<string, unknown>, summary?: string): CallToolResult {
  const json = JSON.stringify(data, null, 2);
  return {
    content: [{ type: 'text', text: summary ? `${summary}\n\n${json}` : json }],
    structuredContent: data,
  };
}

/** Successful result that is primarily text (e.g. Markdown or an outline). */
export function okText(text: string, data?: Record<string, unknown>): CallToolResult {
  return data ? { content: [{ type: 'text', text }], structuredContent: data } : { content: [{ type: 'text', text }] };
}

export function fail(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

// --- shared schemas ------------------------------------------------------------

export const idSchema = z
  .string()
  .trim()
  .regex(/^\d{1,20}$/, 'must be a numeric Alexandrie id (snowflake as string), e.g. "782256047785250817"');

export const tagsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(50)
      .regex(/^[^,]+$/, 'tags must not contain commas'),
  )
  .max(30);

export const visibilitySchema = z
  .enum(['private', 'draft', 'published'])
  .describe('"private" (only you/shared users), "draft", or "published" (readable by anyone with the public link)');

export const expectedTimestampSchema = z
  .number()
  .int()
  .optional()
  .describe('Optimistic concurrency guard: pass the updated_timestamp you read; the write fails if the node changed in the meantime.');

/** Limit concurrency for fan-out requests. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return results;
}
