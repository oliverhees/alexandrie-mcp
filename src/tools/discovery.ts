import { z } from 'zod';
import { ToolInputError } from '../alexandrie/errors.js';
import {
  ACCESSIBILITY_BY_NAME,
  ACCESSIBILITY_NAMES,
  ORDER_PINNED,
  PERMISSION_NAMES,
  ROLE_BY_NAME,
  ROLE_NAMES,
  USER_ROLE_ADMIN,
  type AlexandrieNode,
} from '../alexandrie/types.js';
import { outline } from '../services/content-edit.js';
import { nodeLinks } from '../services/nodes.js';
import { ancestry, descendants, iso, parseTags, renderTree, summarize } from '../services/tree.js';
import { resourceUrl } from './resources.js';
import { defineTool, idSchema, mapLimit, ok, okText, type ToolContext } from './registry.js';

const roleEnum = z.enum(['team', 'workspace', 'category', 'document', 'resource']);

export function describeNode(node: AlexandrieNode, ctx: ToolContext): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: node.id,
    name: node.name,
    role: ROLE_NAMES[node.role] ?? node.role,
    parent_id: node.parent_id ?? null,
    owner_id: node.user_id,
    description: node.description ?? null,
    tags: parseTags(node.tags),
    visibility: node.accessibility != null ? (ACCESSIBILITY_NAMES[node.accessibility] ?? node.accessibility) : null,
    public_access: node.access === 2 ? 'edit' : 'view',
    pinned: node.order === ORDER_PINNED,
    theme: node.theme ?? null,
    icon: node.icon ?? null,
    color: node.color ?? null,
    size_bytes: node.size ?? null,
    created_at: iso(node.created_timestamp),
    updated_at: iso(node.updated_timestamp),
    updated_timestamp: node.updated_timestamp,
    ...nodeLinks(node, ctx.config.alexandrie.frontendUrl),
  };
  if (node.role === 4) {
    out.file = {
      mime_type: (node.metadata as { filetype?: string } | null)?.filetype ?? null,
      url: resourceUrl(node, ctx.config) ?? null,
    };
  }
  return out;
}

export const whoami = defineTool({
  name: 'alexandrie_whoami',
  title: 'Who am I / server capabilities',
  description:
    'Returns the Alexandrie account this MCP server acts as and which capabilities are enabled (read-only mode, destructive actions, toolsets). Call this first when you start working with Alexandrie.',
  toolset: 'nodes',
  kind: 'read',
  input: {},
  handler: async (_args, ctx, { signal }) => {
    const me = await ctx.client.currentUser(signal);
    return ok({
      user: {
        id: me.id,
        username: me.username,
        firstname: me.firstname ?? null,
        lastname: me.lastname ?? null,
        is_admin: (me.role & USER_ROLE_ADMIN) === USER_ROLE_ADMIN,
        totp_enabled: me.totp_enabled,
      },
      server: {
        alexandrie_api: ctx.config.alexandrie.apiUrl,
        frontend_url: ctx.config.alexandrie.frontendUrl ?? null,
        read_only: ctx.config.safety.readOnly,
        destructive_actions: ctx.config.safety.allowDestructive,
        toolsets: [...ctx.config.safety.toolsets],
        max_content_chars: ctx.config.safety.maxContentChars,
      },
      concepts: {
        hierarchy: 'team > workspace > category > document (documents can nest). Resources are uploaded files.',
        ids: 'All ids are numeric strings (snowflakes).',
        internal_links: 'Write #<document-id> in Markdown to link to another document.',
      },
    });
  },
});

export const getTree = defineTool({
  name: 'alexandrie_get_tree',
  title: 'Get knowledge base tree',
  description:
    'Returns the hierarchy of teams, workspaces, categories and documents as a compact indented outline (with ids). Best first step to orient yourself or to find where to put a new document. Use root_id to zoom into a subtree.',
  toolset: 'nodes',
  kind: 'read',
  input: {
    root_id: idSchema.optional().describe('Only show this node and its descendants'),
    max_depth: z.number().int().min(0).max(20).default(6).describe('Maximum depth to expand (0 = only top level)'),
    include_documents: z.boolean().default(true).describe('Include documents (set false for just the folder structure)'),
    include_resources: z.boolean().default(false).describe('Include uploaded files'),
    include_shared: z.boolean().default(true).describe('Include nodes other users shared with this account'),
    max_lines: z.number().int().min(10).max(5000).default(800),
  },
  handler: async (args, ctx, { signal }) => {
    const { nodes } = await ctx.nodes.listAll(signal, args.include_shared);
    if (args.root_id && !nodes.some(n => n.id === args.root_id)) {
      throw new ToolInputError(`node ${args.root_id} not found in the tree visible to this account`);
    }
    const roles = new Set<number>([0, 1, 2]);
    if (args.include_documents) roles.add(3);
    if (args.include_resources) roles.add(4);
    const tree = renderTree(nodes, { rootId: args.root_id, maxDepth: args.max_depth, includeRoles: roles, maxLines: args.max_lines });
    const header = `Alexandrie tree (${nodes.length} nodes visible${tree.truncated ? `, truncated to ${tree.lines} lines – use root_id or max_depth` : ''}):`;
    return okText(tree.text ? `${header}\n${tree.text}` : 'The knowledge base is empty. Create a workspace with alexandrie_create_container.', {
      total_nodes: nodes.length,
      lines: tree.lines,
      truncated: tree.truncated,
    });
  },
});

export const listNodes = defineTool({
  name: 'alexandrie_list_nodes',
  title: 'List / filter nodes',
  description:
    'Lists nodes (metadata only, no content) with filters: role, parent, tag, name, visibility, pinned. Sort by recently updated to find what changed. Paginated.',
  toolset: 'nodes',
  kind: 'read',
  input: {
    roles: z.array(roleEnum).optional().describe('Only these node types'),
    parent_id: z
      .union([idSchema, z.literal('root')])
      .optional()
      .describe('Direct children of this node; "root" for top-level nodes'),
    recursive: z.boolean().default(false).describe('With parent_id: include all descendants, not only direct children'),
    tag: z.string().optional().describe('Only nodes having this tag (case-insensitive)'),
    name_contains: z.string().optional().describe('Case-insensitive substring match on the name'),
    visibility: z.enum(['private', 'draft', 'published']).optional(),
    pinned: z.boolean().optional(),
    include_shared: z.boolean().default(true),
    sort: z.enum(['updated_desc', 'updated_asc', 'created_desc', 'name']).default('updated_desc'),
    limit: z.number().int().min(1).max(500).default(50),
    offset: z.number().int().min(0).default(0),
  },
  handler: async (args, ctx, { signal }) => {
    const { nodes, sharedIds } = await ctx.nodes.listAll(signal, args.include_shared);
    let list = nodes;
    if (args.parent_id === 'root') {
      const ids = new Set(nodes.map(n => n.id));
      list = list.filter(n => !n.parent_id || !ids.has(n.parent_id));
    } else if (args.parent_id) {
      list = args.recursive ? descendants(nodes, args.parent_id) : list.filter(n => n.parent_id === args.parent_id);
    }
    if (args.roles?.length) {
      const r = new Set(args.roles.map(x => ROLE_BY_NAME[x]));
      list = list.filter(n => r.has(n.role as 0));
    }
    if (args.tag) {
      const t = args.tag.toLowerCase();
      list = list.filter(n => parseTags(n.tags).some(x => x.toLowerCase() === t));
    }
    if (args.name_contains) {
      const q = args.name_contains.toLowerCase();
      list = list.filter(n => n.name.toLowerCase().includes(q));
    }
    if (args.visibility) list = list.filter(n => n.accessibility === ACCESSIBILITY_BY_NAME[args.visibility!]);
    if (args.pinned !== undefined) list = list.filter(n => (n.order === ORDER_PINNED) === args.pinned);

    const sorters: Record<string, (a: AlexandrieNode, b: AlexandrieNode) => number> = {
      updated_desc: (a, b) => b.updated_timestamp - a.updated_timestamp,
      updated_asc: (a, b) => a.updated_timestamp - b.updated_timestamp,
      created_desc: (a, b) => b.created_timestamp - a.created_timestamp,
      name: (a, b) => a.name.localeCompare(b.name),
    };
    list = [...list].sort(sorters[args.sort]);
    const page = list.slice(args.offset, args.offset + args.limit);
    return ok({
      total: list.length,
      offset: args.offset,
      count: page.length,
      has_more: args.offset + page.length < list.length,
      next_offset: args.offset + page.length < list.length ? args.offset + page.length : null,
      nodes: page.map(n => summarize(n, { sharedIds })),
    });
  },
});

export const getNode = defineTool({
  name: 'alexandrie_get_node',
  title: 'Read a document / node',
  description:
    'Reads one node including its Markdown content, metadata, outline (headings), your permissions and links. Long documents are returned in chunks: use offset/next_offset. Keep updated_timestamp to make safe edits afterwards.',
  toolset: 'nodes',
  kind: 'read',
  input: {
    id: idSchema,
    include_content: z.boolean().default(true),
    format: z.enum(['markdown', 'html']).default('markdown').describe('markdown = source as edited by humans; html = rendered'),
    offset: z.number().int().min(0).default(0).describe('Character offset for reading long documents in chunks'),
    max_chars: z.number().int().min(100).optional().describe('Maximum characters of content to return (defaults to server limit)'),
    include_outline: z.boolean().default(true),
  },
  handler: async (args, ctx, { signal }) => {
    const { node, permissions } = await ctx.nodes.get(args.id, signal);
    const data: Record<string, unknown> = describeNode(node, ctx);
    data.permissions = (permissions ?? []).map(p => ({
      id: p.id,
      user_id: p.user_id,
      level: PERMISSION_NAMES[p.permission] ?? p.permission,
    }));
    if (node.role === 1 || node.role === 2 || node.role === 0) {
      const kanban = (node.metadata as { kanban?: unknown } | null)?.kanban;
      data.has_kanban_board = !!kanban;
    }
    if (args.include_content) {
      const full = (args.format === 'html' ? node.content_compiled : node.content) ?? '';
      const max = Math.min(args.max_chars ?? ctx.config.safety.maxContentChars, ctx.config.safety.maxContentChars);
      const chunk = full.slice(args.offset, args.offset + max);
      const end = args.offset + chunk.length;
      data.content_length = full.length;
      data.content_offset = args.offset;
      data.truncated = end < full.length;
      data.next_offset = end < full.length ? end : null;
      if (args.include_outline && node.content) data.outline = outline(node.content).slice(0, 200);
      data.content = chunk;
    }
    return ok(data);
  },
});

export const getBreadcrumbs = defineTool({
  name: 'alexandrie_get_breadcrumbs',
  title: 'Get path of a node',
  description:
    'Returns the path from the top-level ancestor down to the node (e.g. Team › Workspace › Category › Document) plus its direct children.',
  toolset: 'nodes',
  kind: 'read',
  input: { id: idSchema },
  handler: async (args, ctx, { signal }) => {
    const { nodes, sharedIds } = await ctx.nodes.listAll(signal);
    const path = ancestry(nodes, args.id);
    if (!path.length) throw new ToolInputError(`node ${args.id} not found`);
    const children = nodes.filter(n => n.parent_id === args.id);
    return ok({
      path: path.map(n => ({ id: n.id, name: n.name, role: ROLE_NAMES[n.role] })),
      path_text: path.map(n => n.name).join(' › '),
      children: children.map(n => summarize(n, { sharedIds })),
    });
  },
});

export const listTags = defineTool({
  name: 'alexandrie_list_tags',
  title: 'List tags',
  description:
    'Lists all tags used in the knowledge base with usage counts. Use existing tags when tagging new documents to keep the taxonomy consistent.',
  toolset: 'nodes',
  kind: 'read',
  input: {},
  handler: async (_args, ctx, { signal }) => {
    const { nodes } = await ctx.nodes.listAll(signal);
    const counts = new Map<string, number>();
    for (const n of nodes) for (const t of parseTags(n.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
    const tags = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, count]) => ({ tag, count }));
    return ok({ total: tags.length, tags });
  },
});

export const readSubtree = defineTool({
  name: 'alexandrie_read_subtree',
  title: 'Read all documents below a node',
  description:
    'Reads the Markdown content of all documents inside a workspace/category/document (recursively) in one call. Ideal for summarizing, answering questions over a whole area, or reviewing. Bounded by max_documents and character limits.',
  toolset: 'nodes',
  kind: 'read',
  input: {
    root_id: idSchema,
    max_documents: z.number().int().min(1).max(100).default(25),
    max_chars_per_document: z.number().int().min(200).max(200_000).default(15_000),
  },
  handler: async (args, ctx, { signal }) => {
    const { nodes } = await ctx.nodes.listAll(signal);
    const root = nodes.find(n => n.id === args.root_id);
    const docs = [...(root?.role === 3 ? [root] : []), ...descendants(nodes, args.root_id).filter(n => n.role === 3)];
    if (!root && !docs.length) throw new ToolInputError(`node ${args.root_id} not found`);
    const selected = docs.slice(0, args.max_documents);
    let budget = ctx.config.safety.maxContentChars;
    const full = await mapLimit(selected, 5, n => ctx.nodes.get(n.id, signal).then(r => r.node));
    const byId = new Map(nodes.map(n => [n.id, n]));
    const documents = full.map(n => {
      const text = n.content ?? '';
      const take = Math.max(0, Math.min(text.length, args.max_chars_per_document, budget));
      budget -= take;
      const path = ancestry([...byId.values()], n.id)
        .map(a => a.name)
        .join(' › ');
      return {
        id: n.id,
        name: n.name,
        path,
        tags: parseTags(n.tags),
        updated_at: iso(n.updated_timestamp),
        content_length: text.length,
        truncated: take < text.length,
        content: text.slice(0, take),
      };
    });
    return ok({
      root: root ? { id: root.id, name: root.name, role: ROLE_NAMES[root.role] } : { id: args.root_id },
      total_documents: docs.length,
      returned: documents.length,
      has_more: docs.length > documents.length,
      documents,
    });
  },
});

export const search = defineTool({
  name: 'alexandrie_search',
  title: 'Full-text search',
  description:
    'Full-text search over names, descriptions, tags and (optionally) document content, ranked by relevance, with content snippets. Use scope_id to search only inside a workspace/category. Search is the fastest way to check whether information already exists before creating a new document.',
  toolset: 'search',
  kind: 'read',
  input: {
    query: z.string().trim().min(2).max(200),
    include_content: z.boolean().default(true).describe('Also search inside document bodies'),
    scope_id: idSchema.optional().describe('Restrict results to descendants of this node'),
    roles: z.array(roleEnum).optional(),
    limit: z.number().int().min(1).max(100).default(20),
  },
  handler: async (args, ctx, { signal }) => {
    const fetchLimit = args.scope_id || args.roles?.length ? 100 : args.limit;
    let results = await ctx.nodes.search(args.query, args.include_content, fetchLimit, signal);
    if (args.scope_id) {
      const { nodes } = await ctx.nodes.listAll(signal);
      const allowed = new Set(descendants(nodes, args.scope_id).map(n => n.id));
      allowed.add(args.scope_id);
      results = results.filter(r => allowed.has(r.id));
    }
    if (args.roles?.length) {
      const r = new Set(args.roles.map(x => ROLE_BY_NAME[x]));
      results = results.filter(n => r.has(n.role as 0));
    }
    results = results.slice(0, args.limit);
    return ok({
      query: args.query,
      count: results.length,
      results: results.map(r => ({
        id: r.id,
        name: r.name,
        role: ROLE_NAMES[r.role] ?? r.role,
        parent_id: r.parent_id ?? null,
        description: r.description ?? null,
        tags: parseTags(r.tags),
        relevance: Math.round(r.relevance * 1000) / 1000,
        snippet: r.content_snippet ?? null,
        updated_at: iso(r.updated_timestamp),
        ...nodeLinks(r, ctx.config.alexandrie.frontendUrl),
      })),
    });
  },
});

export const discoveryTools = [whoami, getTree, listNodes, getNode, getBreadcrumbs, listTags, readSubtree, search];
