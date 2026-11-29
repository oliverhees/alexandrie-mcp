import { basename } from 'node:path';
import { z } from 'zod';
import { AlexandrieApiError, ToolInputError } from '../alexandrie/errors.js';
import type { AlexandrieNode } from '../alexandrie/types.js';
import type { Config } from '../config.js';
import { iso } from '../services/tree.js';
import { defineTool, idSchema, ok } from './registry.js';

/** MIME types accepted by a default Alexandrie installation (backend/config.toml). */
export const SUPPORTED_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/bmp',
  'image/webp',
  'image/avif',
  'image/svg+xml',
  'image/vnd.microsoft.icon',
  'video/mp4',
  'video/x-msvideo',
  'video/quicktime',
  'video/x-ms-wmv',
  'video/x-flv',
  'video/x-matroska',
  'video/webm',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'audio/flac',
  'audio/aac',
  'audio/webm',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  'application/zip',
  'application/x-rar-compressed',
  'application/x-tar',
  'application/gzip',
  'application/x-bzip2',
] as const;

const MAX_DOWNLOAD_TEXT_BYTES = 2 * 1024 * 1024;

/** Public CDN URL of an uploaded file (requires ALEXANDRIE_CDN_URL). */
export function resourceUrl(node: Pick<AlexandrieNode, 'user_id' | 'metadata' | 'content'>, config: Config): string | undefined {
  const { cdnUrl, cdnEndpoint } = config.alexandrie;
  const path = (node.metadata as { transformed_path?: string } | null)?.transformed_path ?? node.content;
  if (!cdnUrl || !path) return undefined;
  return `${cdnUrl}${cdnEndpoint}${encodeURIComponent(node.user_id)}/${encodeURIComponent(path)}`;
}

export const uploadFile = defineTool({
  name: 'alexandrie_upload_file',
  title: 'Upload file',
  description:
    'Uploads a file (image, PDF, office document, CSV, audio, video, archive …) into Alexandrie, optionally inside a workspace/category/document. Pass the bytes base64-encoded, or plain text via content_text. Returns the resource id and URL that can be embedded in Markdown (e.g. ![alt](url)).',
  toolset: 'resources',
  kind: 'write',
  input: {
    filename: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .transform(f => basename(f))
      .refine(f => !/[\0/\\]/.test(f) && f !== '.' && f !== '..', 'invalid filename'),
    mime_type: z.enum(SUPPORTED_MIME_TYPES),
    content_base64: z.string().optional().describe('File bytes, base64 encoded'),
    content_text: z.string().optional().describe('Alternative for text/plain or text/csv files'),
    parent_id: idSchema.optional(),
  },
  handler: async (args, ctx, { signal }) => {
    if ((args.content_base64 === undefined) === (args.content_text === undefined)) {
      throw new ToolInputError('pass exactly one of content_base64 or content_text');
    }
    let bytes: Buffer;
    if (args.content_text !== undefined) {
      if (!args.mime_type.startsWith('text/') && args.mime_type !== 'image/svg+xml') {
        throw new ToolInputError('content_text is only allowed for text/* and SVG files; use content_base64');
      }
      bytes = Buffer.from(args.content_text, 'utf8');
    } else {
      const b64 = args.content_base64!.replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new ToolInputError('content_base64 is not valid base64');
      bytes = Buffer.from(b64, 'base64');
    }
    if (bytes.length === 0) throw new ToolInputError('file is empty');
    if (bytes.length > ctx.config.safety.maxUploadBytes) {
      throw new ToolInputError(`file is ${bytes.length} bytes; limit is ${ctx.config.safety.maxUploadBytes} bytes`);
    }
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type: args.mime_type }), args.filename);
    if (args.parent_id) form.append('parent_id', args.parent_id);
    const node = await ctx.client.post<AlexandrieNode>('/resources', { form, signal });
    const url = resourceUrl(node, ctx.config);
    return ok(
      {
        id: node.id,
        name: node.name,
        size_bytes: node.size ?? bytes.length,
        mime_type: args.mime_type,
        parent_id: node.parent_id ?? null,
        url: url ?? null,
        markdown: url ? (args.mime_type.startsWith('image/') ? `![${node.name}](${url})` : `[${node.name}](${url})`) : null,
        hint: url ? undefined : 'Set ALEXANDRIE_CDN_URL to get direct file URLs.',
      },
      `Uploaded "${node.name}".`,
    );
  },
});

export const getFile = defineTool({
  name: 'alexandrie_get_file',
  title: 'Get file info / text content',
  description: 'Returns metadata and the URL of an uploaded file. For text/plain and text/csv files, download=true also returns the text (max 2 MB).',
  toolset: 'resources',
  kind: 'read',
  openWorld: false,
  input: { id: idSchema, download: z.boolean().default(false) },
  handler: async (args, ctx, { signal }) => {
    const { node } = await ctx.nodes.get(args.id, signal);
    if (node.role !== 4) throw new ToolInputError(`node ${args.id} is not an uploaded file`);
    const mime = (node.metadata as { filetype?: string } | null)?.filetype ?? null;
    const url = resourceUrl(node, ctx.config);
    const data: Record<string, unknown> = {
      id: node.id,
      name: node.name,
      mime_type: mime,
      size_bytes: node.size ?? null,
      parent_id: node.parent_id ?? null,
      url: url ?? null,
      created_at: iso(node.created_timestamp),
    };
    if (args.download) {
      if (!url) throw new ToolInputError('download requires ALEXANDRIE_CDN_URL to be configured');
      if (!mime || !/^text\/(plain|csv)$/.test(mime)) throw new ToolInputError('only text/plain and text/csv files can be downloaded as text');
      const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(ctx.config.alexandrie.timeoutMs)]), redirect: 'error' });
      if (!res.ok) throw new AlexandrieApiError(res.status, 'could not download file from CDN');
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_DOWNLOAD_TEXT_BYTES) throw new ToolInputError(`file too large to download as text (${len} bytes)`);
      const buf = Buffer.from(await res.arrayBuffer());
      data.text = buf.subarray(0, MAX_DOWNLOAD_TEXT_BYTES).toString('utf8');
      data.text_truncated = buf.length > MAX_DOWNLOAD_TEXT_BYTES;
    }
    return ok(data);
  },
});

export const resourceTools = [uploadFile, getFile];
