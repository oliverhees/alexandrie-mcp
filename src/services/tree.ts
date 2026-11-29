import { ACCESSIBILITY_NAMES, ORDER_PINNED, ROLE_NAMES, type AlexandrieNode } from '../alexandrie/types.js';

export interface TreeNode {
  id: string;
  name: string;
  role: string;
  children: TreeNode[];
}

/** Compact, token-efficient summary of a node for list outputs. */
export interface NodeSummary {
  id: string;
  name: string;
  role: string;
  parent_id: string | null;
  description?: string;
  tags?: string[];
  visibility?: string;
  pinned?: boolean;
  shared?: boolean;
  owner_id: string;
  size?: number;
  updated_at: string;
  created_at: string;
}

export function parseTags(tags: string | null | undefined): string[] {
  if (!tags) return [];
  return tags
    .split(',')
    .map(t => t.trim())
    .filter(Boolean);
}

export function formatTags(tags: string[]): string {
  return [...new Set(tags.map(t => t.trim()).filter(Boolean))].join(',');
}

export function iso(ms: number | null | undefined): string {
  return ms ? new Date(ms).toISOString() : '';
}

export function summarize(node: AlexandrieNode, opts: { sharedIds?: ReadonlySet<string> } = {}): NodeSummary {
  const s: NodeSummary = {
    id: node.id,
    name: node.name,
    role: ROLE_NAMES[node.role] ?? `role_${node.role}`,
    parent_id: node.parent_id ?? null,
    owner_id: node.user_id,
    updated_at: iso(node.updated_timestamp),
    created_at: iso(node.created_timestamp),
  };
  if (node.description) s.description = node.description;
  const tags = parseTags(node.tags);
  if (tags.length) s.tags = tags;
  if (node.accessibility != null) s.visibility = ACCESSIBILITY_NAMES[node.accessibility] ?? String(node.accessibility);
  if (node.order === ORDER_PINNED) s.pinned = true;
  if (opts.sharedIds?.has(node.id)) s.shared = true;
  if (node.role === 4 && node.size != null) s.size = node.size;
  return s;
}

/** Build a forest from a flat node list. Orphans (parent not visible) become roots. */
export function buildForest(nodes: AlexandrieNode[]): { roots: AlexandrieNode[]; children: Map<string, AlexandrieNode[]> } {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const children = new Map<string, AlexandrieNode[]>();
  const roots: AlexandrieNode[] = [];
  for (const n of nodes) {
    const pid = n.parent_id ?? undefined;
    if (pid && byId.has(pid) && pid !== n.id) {
      const list = children.get(pid) ?? [];
      list.push(n);
      children.set(pid, list);
    } else {
      roots.push(n);
    }
  }
  const sort = (a: AlexandrieNode, b: AlexandrieNode) => a.role - b.role || (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name);
  roots.sort(sort);
  for (const list of children.values()) list.sort(sort);
  return { roots, children };
}

export interface RenderTreeOptions {
  rootId?: string | undefined;
  maxDepth: number;
  includeRoles: ReadonlySet<number>;
  maxLines: number;
}

/**
 * Render the hierarchy as an indented outline – the most token-efficient way
 * for an agent to understand the structure of the knowledge base.
 */
export function renderTree(nodes: AlexandrieNode[], opts: RenderTreeOptions): { text: string; lines: number; truncated: boolean } {
  const { roots, children } = buildForest(nodes);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const start = opts.rootId ? [byId.get(opts.rootId)].filter((n): n is AlexandrieNode => !!n) : roots;
  const out: string[] = [];
  let truncated = false;
  const seen = new Set<string>();

  const walk = (n: AlexandrieNode, depth: number) => {
    if (seen.has(n.id)) return; // defensive: cycles
    seen.add(n.id);
    if (out.length >= opts.maxLines) {
      truncated = true;
      return;
    }
    if (opts.includeRoles.has(n.role)) {
      const kids = children.get(n.id) ?? [];
      const tags = parseTags(n.tags);
      const flags = [n.order === ORDER_PINNED ? 'pinned' : '', n.accessibility === 3 ? 'published' : n.accessibility === 2 ? 'draft' : '']
        .filter(Boolean)
        .join(',');
      out.push(
        `${'  '.repeat(depth)}- [${ROLE_NAMES[n.role] ?? n.role}] ${n.name} (id:${n.id})` +
          (tags.length ? ` #${tags.join(' #')}` : '') +
          (flags ? ` {${flags}}` : '') +
          (depth >= opts.maxDepth && kids.length ? ` …${kids.length} children` : ''),
      );
    }
    if (depth >= opts.maxDepth) return;
    for (const c of children.get(n.id) ?? []) walk(c, depth + 1);
  };
  for (const r of start) walk(r, 0);
  return { text: out.join('\n'), lines: out.length, truncated };
}

/** Return all descendant ids of `rootId` (breadth first, excluding the root). */
export function descendants(nodes: AlexandrieNode[], rootId: string): AlexandrieNode[] {
  const { children } = buildForest(nodes);
  const out: AlexandrieNode[] = [];
  const queue = [...(children.get(rootId) ?? [])];
  const seen = new Set<string>([rootId]);
  while (queue.length) {
    const n = queue.shift()!;
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
    queue.push(...(children.get(n.id) ?? []));
  }
  return out;
}

/** Path from the top-level ancestor down to the node itself. */
export function ancestry(nodes: AlexandrieNode[], id: string): AlexandrieNode[] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const path: AlexandrieNode[] = [];
  const seen = new Set<string>();
  let cur = byId.get(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return path;
}
