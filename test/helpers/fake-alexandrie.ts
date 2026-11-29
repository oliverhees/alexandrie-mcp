/**
 * In-memory fake of the Alexandrie REST API, implemented as a `fetch` function.
 * Covers the endpoints used by the MCP server so tools can be tested in CI
 * without a running backend. Behaviour mirrors the Go backend where it matters
 * (cookie auth, envelopes, PUT = full replace, null for empty lists).
 */
import type { AlexandrieNode, Permission } from '../../src/alexandrie/types.js';

export interface FakeOptions {
  username?: string;
  password?: string;
  accessMaxAge?: number;
}

export interface FakeState {
  nodes: Map<string, AlexandrieNode>;
  permissions: Permission[];
  calls: { method: string; path: string; body?: unknown }[];
  logins: number;
  refreshes: number;
  validAccess: Set<string>;
  validRefresh: Set<string>;
  /** Force the next N authenticated requests to return 401. */
  expireNext: number;
}

const USER = { id: '100000000000000001', username: 'bot', role: 1, type: 0, totp_enabled: false, created_timestamp: 1, updated_timestamp: 1 };
const OTHER = { id: '100000000000000002', username: 'alice', created_timestamp: 1, updated_timestamp: 1 };

let idCounter = 200000000000000000n;
const nextId = () => String(++idCounter);

function envelope(status: number, result: unknown, headers: Record<string, string | string[]> = {}): Response {
  const h = new Headers({ 'content-type': 'application/json' });
  for (const [k, v] of Object.entries(headers)) for (const val of Array.isArray(v) ? v : [v]) h.append(k, val);
  const body =
    status >= 400 ? { status: 'error', timestamp: Date.now(), message: String(result) } : { status: 'success', timestamp: Date.now(), result };
  return new Response(JSON.stringify(body), { status, headers: h });
}

export function createFakeAlexandrie(opts: FakeOptions = {}) {
  const username = opts.username ?? 'bot';
  const password = opts.password ?? 'pw';
  const state: FakeState = {
    nodes: new Map(),
    permissions: [],
    calls: [],
    logins: 0,
    refreshes: 0,
    validAccess: new Set(),
    validRefresh: new Set(),
    expireNext: 0,
  };

  const issueCookies = () => {
    const access = `acc-${Math.random().toString(36).slice(2)}`;
    const refresh = `ref-${Math.random().toString(36).slice(2)}`;
    state.validAccess.add(access);
    state.validRefresh.add(refresh);
    return [
      `Authorization=${access}; Path=/; Max-Age=${opts.accessMaxAge ?? 1800}; HttpOnly`,
      `RefreshToken=${refresh}; Path=/; Max-Age=604800; HttpOnly`,
    ];
  };

  const cookie = (req: Request, name: string) =>
    req.headers
      .get('cookie')
      ?.split(';')
      .map(s => s.trim().split('='))
      .find(([k]) => k === name)?.[1];

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method;
    let body: unknown;
    const ct = req.headers.get('content-type') ?? '';
    if (ct.includes('application/json')) body = await req.json();
    else if (ct.includes('multipart/form-data')) body = await req.formData();
    state.calls.push({ method, path, body });

    // --- auth ---
    if (method === 'POST' && path === '/auth') {
      const b = body as { username: string; password: string };
      if (b.username !== username || b.password !== password) return envelope(401, 'Invalid credentials');
      state.logins++;
      return envelope(200, USER, { 'set-cookie': issueCookies() });
    }
    if (method === 'POST' && path === '/auth/refresh') {
      const r = cookie(req, 'RefreshToken');
      if (!r || !state.validRefresh.has(r)) return envelope(401, 'no refresh token provided');
      state.validRefresh.delete(r);
      state.refreshes++;
      return envelope(200, 'Session refreshed successfully.', { 'set-cookie': issueCookies() });
    }
    if (method === 'POST' && path === '/auth/logout') return envelope(200, 'ok');

    if (path.startsWith('/nodes/public/')) {
      const n = state.nodes.get(path.split('/')[3]!);
      return n && n.accessibility === 3 ? envelope(200, { node: n, children: [] }) : envelope(200, null);
    }

    // everything else requires auth
    const access = cookie(req, 'Authorization');
    if (!access || !state.validAccess.has(access)) return envelope(401, 'Bad access token.');
    if (state.expireNext > 0) {
      state.expireNext--;
      state.validAccess.delete(access);
      return envelope(401, 'Bad access token.');
    }

    if (method === 'GET' && path === '/users/@me') return envelope(200, USER);
    if (method === 'GET' && path.startsWith('/users/public/')) {
      const q = decodeURIComponent(path.split('/')[3]!);
      const list = [OTHER, { ...USER }].filter(u => u.username.includes(q));
      return list.length ? envelope(200, list) : envelope(404, 'user not found');
    }

    if (method === 'GET' && path === '/nodes/user/@me') {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- list endpoint omits content like the real backend
      const list = [...state.nodes.values()].map(({ content, content_compiled, ...rest }) => rest);
      return envelope(200, list.length ? list : null);
    }
    if (method === 'GET' && path === '/nodes/shared/@me') return envelope(200, null);
    if (method === 'GET' && path === '/nodes/search') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const res = [...state.nodes.values()]
        .filter(n => n.name.toLowerCase().includes(q) || (n.content ?? '').toLowerCase().includes(q))
        .map(n => ({ ...n, relevance: 1, content_snippet: n.content?.slice(0, 50) }));
      return envelope(200, res.length ? res : null);
    }
    if (method === 'POST' && path === '/nodes') {
      const b = body as Partial<AlexandrieNode>;
      if (b.accessibility == null) return envelope(500, "Failed to create node: Column 'accessibility' cannot be null");
      if (!b.name) return envelope(400, 'Name is required');
      const parentOk = !b.parent_id || state.nodes.has(b.parent_id);
      const node: AlexandrieNode = {
        ...(b as AlexandrieNode),
        id: nextId(),
        user_id: USER.id,
        parent_id: parentOk ? (b.parent_id ?? null) : null,
        created_timestamp: Date.now(),
        updated_timestamp: Date.now(),
      };
      state.nodes.set(node.id, node);
      return envelope(200, node);
    }
    const m = path.match(/^\/nodes\/(\d+)(\/permissions(?:\/(\d+))?)?$/);
    if (m) {
      const id = m[1]!;
      const node = state.nodes.get(id);
      if (!node) return envelope(404, 'Not found');
      if (m[2]) {
        if (method === 'GET') {
          const list = state.permissions.filter(p => p.node_id === id);
          return envelope(200, list.length ? list : null);
        }
        if (method === 'POST') {
          const b = body as Permission;
          const p = { id: nextId(), node_id: id, user_id: b.user_id, permission: b.permission, created_timestamp: Date.now() };
          state.permissions.push(p);
          return envelope(200, p);
        }
        if (method === 'DELETE') {
          state.permissions = state.permissions.filter(p => p.id !== m[3]);
          return envelope(200, 'ok');
        }
      }
      if (method === 'GET') return envelope(200, { node, permissions: null });
      if (method === 'PUT') {
        const b = body as AlexandrieNode;
        if (!b.name) return envelope(400, 'Name is required');
        // full replace, like the real backend
        const updated = { ...b, id, updated_timestamp: Date.now() + 1 } as AlexandrieNode;
        state.nodes.set(id, { ...updated, created_timestamp: node.created_timestamp });
        return envelope(200, updated);
      }
      if (method === 'DELETE') {
        const del = (nid: string) => {
          state.nodes.delete(nid);
          for (const c of [...state.nodes.values()].filter(n => n.parent_id === nid)) del(c.id);
        };
        del(id);
        return envelope(200, 'OK');
      }
    }
    return envelope(404, `fake: no route for ${method} ${path}`);
  };

  return { fetch: fetchImpl as typeof fetch, state, user: USER, other: OTHER };
}
