import type { AlexandrieClient } from '../alexandrie/client.js';
import { ConflictError, ToolInputError } from '../alexandrie/errors.js';
import type { AlexandrieNode, NodeSearchResult, NodeWithPermissions, Permission } from '../alexandrie/types.js';
import { compileMarkdown, INTERNAL_LINK_REGEX } from '../markdown/index.js';

/** Field limits enforced by the backend (`binding:"max=..."` in models/node.model.go). */
export const LIMITS = { name: 50, description: 250, tags: 250 } as const;

/** Fields an agent may change on a node. Everything else is preserved as-is. */
export type NodePatch = Partial<
  Pick<
    AlexandrieNode,
    | 'name'
    | 'description'
    | 'tags'
    | 'parent_id'
    | 'color'
    | 'icon'
    | 'theme'
    | 'accessibility'
    | 'access'
    | 'display'
    | 'order'
    | 'content'
    | 'metadata'
    | 'thumbnail'
  >
>;

export interface NodeLinks {
  app_url?: string;
  public_url?: string;
}

export function nodeLinks(node: Pick<AlexandrieNode, 'id' | 'role' | 'accessibility'>, frontendUrl: string | undefined): NodeLinks {
  if (!frontendUrl) return {};
  const section = node.role === 3 ? 'docs' : node.role === 4 ? 'cdn' : node.role === 0 ? 'teams' : 'categories';
  const links: NodeLinks = { app_url: `${frontendUrl}/dashboard/${section}/${node.id}` };
  if (node.accessibility === 3) links.public_url = `${frontendUrl}/doc/${node.id}`;
  return links;
}

function validatePatch(p: NodePatch): void {
  if (p.name !== undefined && (p.name.trim().length === 0 || p.name.length > LIMITS.name)) {
    throw new ToolInputError(`name must be 1-${LIMITS.name} characters (Alexandrie limit)`);
  }
  if (p.description && p.description.length > LIMITS.description) {
    throw new ToolInputError(`description must be at most ${LIMITS.description} characters (Alexandrie limit)`);
  }
  if (p.tags && p.tags.length > LIMITS.tags) {
    throw new ToolInputError(`tags (comma-joined) must be at most ${LIMITS.tags} characters (Alexandrie limit)`);
  }
}

/**
 * Domain operations on Alexandrie nodes (teams, workspaces, categories,
 * documents and resources all share the same "node" table).
 */
export class NodeService {
  constructor(private readonly client: AlexandrieClient) {}

  /** All nodes owned by the service account (without document content). */
  async listOwned(signal?: AbortSignal): Promise<AlexandrieNode[]> {
    return (await this.client.get<AlexandrieNode[] | null>('/nodes/user/@me', { signal })) ?? [];
  }

  /** Nodes other users shared with the service account. */
  async listShared(signal?: AbortSignal): Promise<AlexandrieNode[]> {
    return (await this.client.get<AlexandrieNode[] | null>('/nodes/shared/@me', { signal })) ?? [];
  }

  /** Owned + shared nodes, de-duplicated. */
  async listAll(signal?: AbortSignal, includeShared = true): Promise<{ nodes: AlexandrieNode[]; sharedIds: Set<string> }> {
    const [owned, shared] = await Promise.all([this.listOwned(signal), includeShared ? this.listShared(signal) : Promise.resolve([])]);
    const map = new Map<string, AlexandrieNode>();
    for (const n of owned) map.set(n.id, n);
    const sharedIds = new Set<string>();
    for (const n of shared) {
      if (!map.has(n.id)) {
        map.set(n.id, n);
        sharedIds.add(n.id);
      }
    }
    return { nodes: [...map.values()], sharedIds };
  }

  async get(id: string, signal?: AbortSignal): Promise<NodeWithPermissions> {
    return this.client.get<NodeWithPermissions>(`/nodes/${encodeURIComponent(id)}`, { signal });
  }

  async getPublic(id: string, signal?: AbortSignal): Promise<{ node: AlexandrieNode; children: AlexandrieNode[] | null } | null> {
    return this.client.get(`/nodes/public/${encodeURIComponent(id)}`, { signal, auth: false });
  }

  async search(query: string, includeContent: boolean, limit: number, signal?: AbortSignal): Promise<NodeSearchResult[]> {
    return (
      (await this.client.get<NodeSearchResult[] | null>('/nodes/search', {
        query: { q: query, content: includeContent, limit },
        signal,
      })) ?? []
    );
  }

  async create(input: NodePatch & { role: number; name: string }, signal?: AbortSignal): Promise<AlexandrieNode> {
    validatePatch(input);
    const body: Partial<AlexandrieNode> = {
      accessibility: 1,
      access: 0,
      ...stripUndefined(input),
    };
    if (!body.parent_id) delete body.parent_id;
    if (typeof body.content === 'string') {
      body.content_compiled = await this.compile(body.content, signal);
    }
    const created = await this.client.post<AlexandrieNode>('/nodes', { json: body, signal });
    if (input.parent_id && created.parent_id !== input.parent_id) {
      // The backend silently drops parent_id when the account may not write into the parent.
      throw new ToolInputError(
        `node was created (id:${created.id}) but NOT inside parent ${input.parent_id}: the parent does not exist or the service account has no write access to it`,
      );
    }
    return created;
  }

  /**
   * Partial update. Alexandrie's `PUT /nodes/:id` replaces the full record, so
   * we read the current node, merge the patch, recompile Markdown and write
   * everything back. Optionally guarded by optimistic concurrency.
   */
  async update(
    id: string,
    patch: NodePatch,
    opts: { expectedUpdatedTimestamp?: number | undefined; signal?: AbortSignal | undefined; current?: AlexandrieNode } = {},
  ): Promise<AlexandrieNode> {
    validatePatch(patch);
    const current = opts.current ?? (await this.get(id, opts.signal)).node;
    if (opts.expectedUpdatedTimestamp !== undefined && current.updated_timestamp !== opts.expectedUpdatedTimestamp) {
      throw new ConflictError(
        `node ${id} was modified since you read it (updated_timestamp is ${current.updated_timestamp}, expected ${opts.expectedUpdatedTimestamp}). Re-read the node and apply your change again.`,
      );
    }
    const merged: AlexandrieNode = { ...current, ...stripUndefined(patch) };
    delete merged.permissions;
    if (patch.parent_id === null) delete merged.parent_id;
    if (patch.content !== undefined || (merged.content && !merged.content_compiled)) {
      merged.content_compiled = await this.compile(merged.content ?? '', opts.signal);
    }
    if (patch.parent_id && patch.parent_id === id) throw new ToolInputError('a node cannot be its own parent');

    const updated = await this.client.put<AlexandrieNode>(`/nodes/${encodeURIComponent(id)}`, { json: merged, signal: opts.signal });
    if (patch.parent_id && updated.parent_id !== patch.parent_id) {
      throw new ToolInputError(`node was saved but could not be moved into ${patch.parent_id}: parent missing or no write access`);
    }
    return { ...merged, ...updated, created_timestamp: current.created_timestamp };
  }

  async delete(id: string, signal?: AbortSignal): Promise<void> {
    await this.client.delete(`/nodes/${encodeURIComponent(id)}`, { signal });
  }

  // --- Permissions & invitations -------------------------------------------

  async listPermissions(id: string, recursive: boolean, signal?: AbortSignal): Promise<Permission[]> {
    return (await this.client.get<Permission[] | null>(`/nodes/${encodeURIComponent(id)}/permissions`, { query: { recursive }, signal })) ?? [];
  }

  /**
   * Compile Markdown exactly like the Alexandrie editor. Internal links
   * (`#<snowflake>`) are resolved to document names when present.
   */
  async compile(content: string, signal?: AbortSignal): Promise<string> {
    let names: Map<string, string> | undefined;
    if (new RegExp(INTERNAL_LINK_REGEX.source).test(content)) {
      try {
        const { nodes } = await this.listAll(signal);
        names = new Map(nodes.map(n => [n.id, n.name]));
      } catch {
        names = undefined; // fall back to raw ids
      }
    }
    return compileMarkdown(content, names ? id => names!.get(id) : undefined);
  }
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
