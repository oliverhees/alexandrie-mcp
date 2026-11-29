import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { isLoopbackHost, type Config } from '../config.js';
import type { Logger } from '../logger.js';
import { trimEndChar } from '../util/strings.js';
import { NAME, VERSION } from '../version.js';

export interface HttpServerOptions {
  config: Config;
  logger: Logger;
  /** Factory creating a fresh MCP server per session. */
  createMcpServer: () => McpServer;
  /** Optional readiness probe (e.g. Alexandrie login). */
  readiness?: () => Promise<void>;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastSeen: number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function sha256(v: string): Buffer {
  return createHash('sha256').update(v).digest();
}

/** Constant-time bearer token comparison. */
export function tokenMatches(header: string | undefined, expected: string): boolean {
  if (!header || header.length > 4096) return false;
  if (header.slice(0, 7).toLowerCase() !== 'bearer ') return false;
  const token = header.slice(7).trim();
  if (!token) return false;
  return timingSafeEqual(sha256(token), sha256(expected));
}

/** Simple fixed-window rate limiter per client key. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; windowStart: number }>();
  constructor(
    private readonly limitPerMinute: number,
    private readonly now: () => number = Date.now,
  ) {}
  allow(key: string): boolean {
    if (this.limitPerMinute <= 0) return true;
    const t = this.now();
    const entry = this.hits.get(key);
    if (!entry || t - entry.windowStart >= 60_000) {
      this.hits.set(key, { count: 1, windowStart: t });
      if (this.hits.size > 10_000) this.prune(t);
      return true;
    }
    entry.count++;
    return entry.count <= this.limitPerMinute;
  }
  private prune(t: number) {
    for (const [k, v] of this.hits) if (t - v.windowStart >= 60_000) this.hits.delete(k);
  }
}

function hostAllowed(hostHeader: string | undefined, config: Config['transport']): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.toLowerCase();
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]!;
  if (config.allowedHosts.length) {
    return config.allowedHosts.includes(host) || config.allowedHosts.includes(hostname);
  }
  // Without an explicit list only protect loopback binds (DNS rebinding defence).
  if (isLoopbackHost(config.host)) return isLoopbackHost(hostname);
  return true;
}

function originAllowed(origin: string | undefined, config: Config['transport']): boolean {
  if (!origin) return true; // non-browser clients (MetaMCP, SDKs) do not send Origin
  if (origin.length > 2048) return false;
  const o = trimEndChar(origin, '/').toLowerCase();
  if (config.allowedOrigins.includes('*')) return true;
  if (config.allowedOrigins.includes(o)) return true;
  // Browsers on a loopback bind may come from loopback origins only.
  try {
    return config.allowedOrigins.length === 0 && isLoopbackHost(config.host) && isLoopbackHost(new URL(o).hostname);
  } catch {
    return false;
  }
}

function clientKey(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > limit) throw new HttpError(413, 'Request body too large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk as Buffer);
  }
  if (!size) return undefined;
  const ct = String(req.headers['content-type'] ?? '');
  if (!ct.includes('application/json')) throw new HttpError(415, 'Content-Type must be application/json');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
  res.end(JSON.stringify(body));
}

function jsonRpcError(res: ServerResponse, status: number, message: string, extraHeaders: Record<string, string> = {}): void {
  sendJson(res, status, { jsonrpc: '2.0', error: { code: status === 404 ? -32001 : -32000, message }, id: null }, extraHeaders);
}

export interface RunningHttpServer {
  server: Server;
  url: string;
  close(): Promise<void>;
  sessionCount(): number;
}

/**
 * Streamable HTTP transport (MCP spec 2025-03-26+) hardened for remote use:
 * bearer-token auth, Host/Origin validation, rate limiting, body limits,
 * bounded session store with idle expiry.
 */
export async function startHttpServer(opts: HttpServerOptions): Promise<RunningHttpServer> {
  const { config, logger } = opts;
  const t = config.transport;
  const sessions = new Map<string, Session>();
  const limiter = new RateLimiter(t.rateLimitPerMinute);

  const closeSession = async (id: string) => {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    await s.transport.close().catch(() => undefined);
    await s.server.close().catch(() => undefined);
  };

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (now - s.lastSeen > t.sessionTtlMs) {
        logger.debug('expiring idle MCP session', { session: id });
        void closeSession(id);
      }
    }
  }, 60_000);
  sweeper.unref();

  const handleMcp = async (req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? 'GET';
    if (!['POST', 'GET', 'DELETE'].includes(method)) {
      throw new HttpError(405, 'Method not allowed');
    }
    const body = method === 'POST' ? await readJsonBody(req, t.maxBodyBytes) : undefined;
    const sessionHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;
    logger.debug('MCP request', {
      http: method,
      rpc: Array.isArray(body) ? body.map(m => (m as { method?: string })?.method) : (body as { method?: string } | undefined)?.method,
      session: sessionId ?? null,
    });

    if (t.stateless) {
      if (method !== 'POST') throw new HttpError(405, 'Only POST is supported in stateless mode');
      const server = opts.createMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    if (sessionId) {
      const s = sessions.get(sessionId);
      if (!s) {
        jsonRpcError(res, 404, 'Session not found or expired – re-initialize');
        return;
      }
      s.lastSeen = Date.now();
      await s.transport.handleRequest(req, res, body);
      if (method === 'DELETE') await closeSession(sessionId);
      return;
    }

    if (method !== 'POST' || !isInitializeRequest(body)) {
      throw new HttpError(400, 'Bad Request: missing Mcp-Session-Id header (send an initialize request first)');
    }
    if (sessions.size >= t.maxSessions) {
      // Evict the least recently used session to make room.
      const oldest = [...sessions.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
      if (oldest) await closeSession(oldest[0]);
    }

    const server = opts.createMcpServer();
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: id => {
        sessions.set(id, { transport, server, lastSeen: Date.now() });
        logger.info('MCP session started', { session: id, active: sessions.size });
      },
    });
    transport.onclose = () => {
      const id = transport.sessionId;
      if (id && sessions.has(id)) {
        sessions.delete(id);
        logger.info('MCP session closed', { session: id, active: sessions.size });
      }
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  };

  /** Rejected requests are logged (without secrets) so misconfigured clients are easy to diagnose. */
  const logRejection = (req: IncomingMessage, path: string, status: number, reason: string) => {
    logger.warn('HTTP request rejected', {
      status,
      reason,
      method: req.method,
      path: path.slice(0, 200),
      host: String(req.headers.host ?? '').slice(0, 200),
      ...(req.headers.origin ? { origin: String(req.headers.origin).slice(0, 200) } : {}),
      ...(status === 403 && reason.includes('Host') ? { hint: 'add this host to MCP_ALLOWED_HOSTS' } : {}),
    });
  };

  const httpServer = createHttpServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      // Liveness probe: no secrets, exempt from Host validation so container health checks work.
      if (url.pathname === '/healthz' && req.method === 'GET') {
        sendJson(res, 200, { status: 'ok', name: NAME, version: VERSION });
        return;
      }
      if (!hostAllowed(req.headers.host, t)) throw new HttpError(403, 'Forbidden: Host header not allowed');

      if (url.pathname === '/readyz' && req.method === 'GET') {
        try {
          await opts.readiness?.();
          sendJson(res, 200, { status: 'ready' });
        } catch {
          sendJson(res, 503, { status: 'not ready' });
        }
        return;
      }
      if (url.pathname !== t.path) throw new HttpError(404, 'Not found');

      if (!originAllowed(req.headers.origin, t)) throw new HttpError(403, 'Forbidden: Origin not allowed');
      if (!limiter.allow(clientKey(req, t.trustProxy))) {
        logRejection(req, url.pathname, 429, 'rate limit exceeded');
        jsonRpcError(res, 429, 'Too many requests', { 'Retry-After': '60' });
        return;
      }
      if (t.authToken && !tokenMatches(req.headers.authorization, t.authToken)) {
        logRejection(req, url.pathname, 401, req.headers.authorization ? 'wrong bearer token' : 'missing Authorization header');
        jsonRpcError(res, 401, 'Unauthorized', { 'WWW-Authenticate': 'Bearer realm="alexandrie-mcp"' });
        return;
      }
      await handleMcp(req, res);
    } catch (err) {
      if (err instanceof HttpError) {
        logRejection(req, url.pathname, err.status, err.message);
        jsonRpcError(res, err.status, err.message);
      } else {
        logger.error('HTTP handler error', { error: (err as Error).message });
        jsonRpcError(res, 500, 'Internal server error');
      }
    }
  });
  httpServer.requestTimeout = 0; // SSE streams are long-lived
  httpServer.headersTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(t.port, t.host, () => resolve());
  });
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : t.port;
  const url = `http://${t.host.includes(':') ? `[${t.host}]` : t.host}:${port}${t.path}`;
  logger.info('MCP Streamable HTTP server listening', { url, stateless: t.stateless, auth: !!t.authToken });
  if (!t.authToken) logger.warn('HTTP transport running WITHOUT authentication (MCP_ALLOW_UNAUTHENTICATED=true)');
  if (!isLoopbackHost(t.host) && !t.allowedHosts.length) {
    logger.warn('Bound to a non-loopback address without MCP_ALLOWED_HOSTS – consider restricting the Host header');
  }

  return {
    server: httpServer,
    url,
    sessionCount: () => sessions.size,
    close: async () => {
      clearInterval(sweeper);
      await Promise.all([...sessions.keys()].map(closeSession));
      await new Promise<void>(resolve => httpServer.close(() => resolve()));
      httpServer.closeAllConnections?.();
    },
  };
}
