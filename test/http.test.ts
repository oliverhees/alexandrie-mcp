import { request } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogger, silentLogger } from '../src/logger.js';
import { createAlexandrieClient, createServer } from '../src/server.js';
import { RateLimiter, startHttpServer, tokenMatches, type RunningHttpServer } from '../src/transports/http.js';
import { createFakeAlexandrie } from './helpers/fake-alexandrie.js';
import { BASE_ENV } from './helpers/harness.js';

const TOKEN = 't'.repeat(48);
let running: RunningHttpServer;
let base: string;

function raw(path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; body: string }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request({ host: u.hostname, port: u.port, path, method: body ? 'POST' : 'GET', headers }, res => {
      let data = '';
      res.on('data', c => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

beforeAll(async () => {
  const config = loadConfig({
    ...BASE_ENV,
    MCP_TRANSPORT: 'http',
    MCP_AUTH_TOKEN: TOKEN,
    MCP_HTTP_PORT: '1',
    MCP_RATE_LIMIT_PER_MINUTE: '1000',
    MCP_MAX_BODY_BYTES: '2048',
  } as NodeJS.ProcessEnv);
  config.transport.port = 0; // random free port
  const client = createAlexandrieClient(config, silentLogger, createFakeAlexandrie().fetch);
  running = await startHttpServer({
    config,
    logger: silentLogger,
    createMcpServer: () => createServer({ config, logger: silentLogger, client }).server,
  });
  base = running.url.replace('/mcp', '');
});
afterAll(async () => running?.close());

describe('HTTP transport security', () => {
  it('serves health without auth', async () => {
    const r = await raw('/healthz', { host: 'localhost' });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).status).toBe('ok');
  });

  it('requires the bearer token', async () => {
    expect((await raw('/mcp', { host: 'localhost', 'content-type': 'application/json' }, '{}')).status).toBe(401);
    expect((await raw('/mcp', { host: 'localhost', authorization: 'Bearer wrong', 'content-type': 'application/json' }, '{}')).status).toBe(401);
  });

  it('rejects foreign Host headers on loopback binds (DNS rebinding)', async () => {
    expect((await raw('/healthz', { host: 'attacker.example' })).status).toBe(200);
    const r = await raw('/mcp', { host: 'attacker.example', authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, '{}');
    expect(r.status).toBe(403);
  });

  it('rejects foreign browser origins', async () => {
    const r = await raw(
      '/mcp',
      { host: 'localhost', origin: 'https://evil.example', authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      '{}',
    );
    expect(r.status).toBe(403);
  });

  it('enforces the body size limit', async () => {
    const r = await raw(
      '/mcp',
      { host: 'localhost', authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      JSON.stringify({ x: 'y'.repeat(5000) }),
    );
    expect(r.status).toBe(413);
  });

  it('returns 404 for unknown sessions and paths', async () => {
    expect(
      (await raw('/mcp', { host: 'localhost', authorization: `Bearer ${TOKEN}`, 'mcp-session-id': 'nope', 'content-type': 'application/json' }, '{}'))
        .status,
    ).toBe(404);
    expect((await raw('/other', { host: 'localhost' })).status).toBe(404);
  });

  it('works end-to-end with the official client and session lifecycle', async () => {
    const transport = new StreamableHTTPClientTransport(new URL(running.url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } });
    const client = new Client({ name: 'http-test', version: '1' });
    await client.connect(transport);
    expect(running.sessionCount()).toBe(1);
    const tools = await client.listTools();
    expect(tools.tools.length).toBeGreaterThan(20);
    const r = (await client.callTool({ name: 'alexandrie_whoami', arguments: {} })) as { isError?: boolean };
    expect(r.isError).toBeFalsy();
    await transport.terminateSession();
    await client.close();
    expect(running.sessionCount()).toBe(0);
  });
});

describe('helpers', () => {
  it('compares tokens', () => {
    expect(tokenMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(tokenMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(tokenMatches(TOKEN, TOKEN)).toBe(false);
    expect(tokenMatches(undefined, TOKEN)).toBe(false);
  });

  it('rate limits per key and window', () => {
    let now = 0;
    const rl = new RateLimiter(2, () => now);
    expect([rl.allow('a'), rl.allow('a'), rl.allow('a'), rl.allow('b')]).toEqual([true, true, false, true]);
    now = 60_000;
    expect(rl.allow('a')).toBe(true);
    expect(new RateLimiter(0).allow('x')).toBe(true);
  });
});

describe('rejection logging', () => {
  it('logs rejected requests with a hint but without secrets', async () => {
    const lines: string[] = [];
    const logger = createLogger('warn', l => lines.push(l));
    const config = loadConfig({ ...BASE_ENV, MCP_TRANSPORT: 'http', MCP_AUTH_TOKEN: TOKEN } as NodeJS.ProcessEnv);
    config.transport.port = 0;
    const client = createAlexandrieClient(config, logger, createFakeAlexandrie().fetch);
    const srv = await startHttpServer({ config, logger, createMcpServer: () => createServer({ config, logger, client }).server });
    const u = new URL(srv.url);
    const send = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          { host: u.hostname, port: u.port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
          res => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end('{}');
      });
    expect(await send({ host: 'metamcp-container:3000', authorization: `Bearer ${TOKEN}` })).toBe(403);
    expect(await send({ host: 'localhost', authorization: 'Bearer super-secret-wrong-token' })).toBe(401);
    await srv.close();
    const entries = lines.map(l => JSON.parse(l)).filter(e => e.msg === 'HTTP request rejected');
    expect(entries[0]).toMatchObject({ status: 403, host: 'metamcp-container:3000', hint: 'add this host to MCP_ALLOWED_HOSTS' });
    expect(entries[1]).toMatchObject({ status: 401, reason: 'wrong bearer token' });
    expect(lines.join('\n')).not.toContain('super-secret-wrong-token');
    expect(lines.join('\n')).not.toContain(TOKEN);
  });
});
