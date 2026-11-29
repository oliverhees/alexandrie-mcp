import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AlexandrieClient } from './alexandrie/client.js';
import { ROLE_NAMES } from './alexandrie/types.js';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import { NodeService } from './services/nodes.js';
import { parseTags, renderTree } from './services/tree.js';
import { ALL_TOOLS } from './tools/index.js';
import { registerTools, type ToolContext } from './tools/registry.js';
import { NAME, VERSION } from './version.js';

const INSTRUCTIONS = `This server connects you to Alexandrie, a self-hosted Markdown knowledge base.

Structure: team > workspace > category > document (documents can contain sub-documents). Uploaded files are "resources". Every id is a numeric string.

Recommended workflow:
1. alexandrie_whoami once, then alexandrie_get_tree to understand the structure.
2. Before writing, alexandrie_search to avoid duplicates; read with alexandrie_get_node.
3. Create with alexandrie_create_document inside a fitting workspace/category; prefer existing tags (alexandrie_list_tags).
4. Change text surgically with alexandrie_edit_content (append/replace/section ops) and pass expected_updated_timestamp from your last read to avoid overwriting human edits.
5. Workspaces/categories can act as Kanban boards (alexandrie_kanban_*): child documents are cards.
6. Deleting is permanent and recursive – always do a dry run first.

Markdown: GFM, task lists, tables, LaTeX ($...$), mermaid blocks, ::: containers, ==highlight==, footnotes, internal links "#<document-id>".`;

export interface CreatedServer {
  server: McpServer;
  tools: string[];
}

export interface ServerDeps {
  config: Config;
  logger: Logger;
  client: AlexandrieClient;
}

/** Shared Alexandrie client – one authenticated session for the whole process. */
export function createAlexandrieClient(config: Config, logger: Logger, fetchImpl?: typeof fetch): AlexandrieClient {
  return new AlexandrieClient({
    apiUrl: config.alexandrie.apiUrl,
    username: config.alexandrie.username,
    password: config.alexandrie.password,
    totpSecret: config.alexandrie.totpSecret,
    timeoutMs: config.alexandrie.timeoutMs,
    userAgent: `${NAME}/${VERSION} (+https://github.com/oliverhees/alexandrie-mcp)`,
    logger,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}

/** Build a fully configured MCP server instance (one per MCP session). */
export function createServer({ config, logger, client }: ServerDeps): CreatedServer {
  const server = new McpServer(
    { name: NAME, version: VERSION, title: 'Alexandrie Knowledge Base' },
    { instructions: INSTRUCTIONS, capabilities: { logging: {} } },
  );
  const nodes = new NodeService(client);
  const ctx: ToolContext = { client, nodes, config, logger };

  const tools = registerTools(server, ALL_TOOLS, ctx);
  registerResources(server, ctx);
  registerPrompts(server, config);
  return { server, tools };
}

function registerResources(server: McpServer, ctx: ToolContext): void {
  server.registerResource(
    'knowledge-base-tree',
    'alexandrie://tree',
    { title: 'Knowledge base tree', description: 'Outline of all teams, workspaces, categories and documents', mimeType: 'text/markdown' },
    async uri => {
      const { nodes } = await ctx.nodes.listAll();
      const tree = renderTree(nodes, { maxDepth: 10, includeRoles: new Set([0, 1, 2, 3]), maxLines: 3000 });
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: tree.text || '(empty)' }] };
    },
  );

  server.registerResource(
    'node',
    new ResourceTemplate('alexandrie://node/{id}', {
      list: async () => {
        const { nodes } = await ctx.nodes.listAll();
        return {
          resources: nodes
            .filter(n => n.role === 3)
            .sort((a, b) => b.updated_timestamp - a.updated_timestamp)
            .slice(0, 200)
            .map(n => ({ uri: `alexandrie://node/${n.id}`, name: n.name, mimeType: 'text/markdown', description: n.description ?? undefined })),
        };
      },
    }),
    { title: 'Alexandrie document', description: 'Markdown source of a document with YAML front matter', mimeType: 'text/markdown' },
    async (uri, vars) => {
      const id = String(vars.id ?? '');
      if (!/^\d{1,20}$/.test(id)) throw new Error('invalid node id');
      const { node } = await ctx.nodes.get(id);
      const front = [
        '---',
        `id: "${node.id}"`,
        `title: ${JSON.stringify(node.name)}`,
        `type: ${ROLE_NAMES[node.role] ?? node.role}`,
        node.description ? `description: ${JSON.stringify(node.description)}` : '',
        parseTags(node.tags).length
          ? `tags: [${parseTags(node.tags)
              .map(t => JSON.stringify(t))
              .join(', ')}]`
          : '',
        `updated: ${new Date(node.updated_timestamp).toISOString()}`,
        '---',
      ]
        .filter(Boolean)
        .join('\n');
      const body = (node.content ?? '').slice(0, ctx.config.safety.maxContentChars);
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: `${front}\n\n${body}` }] };
    },
  );
}

function registerPrompts(server: McpServer, config: Config): void {
  const write = !config.safety.readOnly;

  server.registerPrompt(
    'alexandrie_ask_knowledge_base',
    {
      title: 'Answer from the knowledge base',
      description: 'Answer a question using only information stored in Alexandrie, with citations.',
      argsSchema: { question: z.string().describe('The question to answer') },
    },
    ({ question }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Answer the following question using the Alexandrie knowledge base.\n\nQuestion: ${question}\n\nSteps: search with alexandrie_search (try 2-3 phrasings), read the most relevant documents with alexandrie_get_node, then answer concisely. Cite every source as [document name](app_url or id). If the knowledge base does not contain the answer, say so clearly instead of guessing.`,
          },
        },
      ],
    }),
  );

  if (write) {
    server.registerPrompt(
      'alexandrie_save_to_knowledge_base',
      {
        title: 'Save information as a document',
        description: 'Store findings/notes in the right place of the knowledge base without creating duplicates.',
        argsSchema: {
          topic: z.string().describe('Title or topic of the information'),
          content: z.string().describe('The information to store (raw notes are fine)'),
        },
      },
      ({ topic, content }) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Save the following information about "${topic}" in Alexandrie.\n\n1. alexandrie_search for existing documents on this topic. If one exists, extend it with alexandrie_edit_content instead of creating a new one.\n2. Otherwise pick the best workspace/category via alexandrie_get_tree and create a well-structured Markdown document (headings, lists, a short summary at the top) with alexandrie_create_document.\n3. Reuse existing tags from alexandrie_list_tags.\n4. Reply with the link/id of the document.\n\nInformation:\n${content}`,
            },
          },
        ],
      }),
    );

    server.registerPrompt(
      'alexandrie_kanban_standup',
      {
        title: 'Kanban stand-up',
        description: 'Summarize a Kanban board and suggest next steps.',
        argsSchema: { board_id: z.string().describe('Id of the workspace/category with the board') },
      },
      ({ board_id }) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Load the Kanban board ${board_id} with alexandrie_kanban_get_board. Summarize per column what is in progress, what is blocked or stale (not updated for > 7 days) and what was finished. Propose the next 3 cards to work on. Do not move cards unless I confirm.`,
            },
          },
        ],
      }),
    );
  }
}
