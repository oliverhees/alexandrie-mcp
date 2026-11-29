import { describe, expect, it, vi } from 'vitest';
import { AlexandrieClient, parseSetCookie } from '../src/alexandrie/client.js';
import { AlexandrieApiError, AlexandrieAuthError } from '../src/alexandrie/errors.js';
import { silentLogger } from '../src/logger.js';
import { createFakeAlexandrie } from './helpers/fake-alexandrie.js';

function makeClient(fetchImpl: typeof fetch, extra: Partial<ConstructorParameters<typeof AlexandrieClient>[0]> = {}) {
  return new AlexandrieClient({
    apiUrl: 'http://alexandrie.test',
    username: 'bot',
    password: 'pw',
    timeoutMs: 5000,
    userAgent: 'test',
    logger: silentLogger,
    fetch: fetchImpl,
    ...extra,
  });
}

describe('AlexandrieClient', () => {
  it('logs in lazily and sends the session cookie', async () => {
    const fake = createFakeAlexandrie();
    const c = makeClient(fake.fetch);
    const me = await c.get<{ username: string }>('/users/@me');
    expect(me.username).toBe('bot');
    expect(fake.state.logins).toBe(1);
  });

  it('shares one login between concurrent requests (single flight)', async () => {
    const fake = createFakeAlexandrie();
    const c = makeClient(fake.fetch);
    await Promise.all(Array.from({ length: 10 }, () => c.get('/nodes/user/@me')));
    expect(fake.state.logins).toBe(1);
  });

  it('refreshes the session on 401 and retries once', async () => {
    const fake = createFakeAlexandrie();
    const c = makeClient(fake.fetch);
    await c.get('/users/@me');
    fake.state.expireNext = 1;
    await c.get('/users/@me');
    expect(fake.state.refreshes).toBe(1);
    expect(fake.state.logins).toBe(1);
  });

  it('falls back to a full login when the refresh token is invalid', async () => {
    const fake = createFakeAlexandrie();
    const c = makeClient(fake.fetch);
    await c.get('/users/@me');
    fake.state.validRefresh.clear();
    fake.state.expireNext = 1;
    await c.get('/users/@me');
    expect(fake.state.logins).toBe(2);
  });

  it('refreshes proactively when the access token is about to expire', async () => {
    const fake = createFakeAlexandrie({ accessMaxAge: 30 }); // below the 60 s skew
    const c = makeClient(fake.fetch);
    await c.get('/users/@me');
    await c.get('/users/@me');
    expect(fake.state.refreshes).toBeGreaterThanOrEqual(1);
  });

  it('reports bad credentials and backs off', async () => {
    const fake = createFakeAlexandrie({ password: 'other' });
    const c = makeClient(fake.fetch);
    await expect(c.get('/users/@me')).rejects.toBeInstanceOf(AlexandrieAuthError);
    await expect(c.get('/users/@me')).rejects.toThrow(/retrying in/);
    expect(fake.state.calls.filter(x => x.path === '/auth')).toHaveLength(1);
  });

  it('maps error envelopes to AlexandrieApiError', async () => {
    const fake = createFakeAlexandrie();
    const c = makeClient(fake.fetch);
    const err = (await c.get('/nodes/123456789').catch((e: unknown) => e)) as AlexandrieApiError;
    expect(err).toBeInstanceOf(AlexandrieApiError);
    expect(err.status).toBe(404);
    expect(err.toAgentMessage()).toMatch(/does not exist/);
  });

  it('retries idempotent requests on 5xx but not writes', async () => {
    let n = 0;
    const flaky = vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/api/auth')) {
        return new Response(JSON.stringify({ status: 'success', result: {} }), {
          status: 200,
          headers: { 'set-cookie': 'Authorization=a; Max-Age=1800' },
        });
      }
      n++;
      return new Response(JSON.stringify({ status: 'error', message: 'boom' }), { status: 502 });
    }) as unknown as typeof fetch;
    const c = makeClient(flaky);
    await expect(c.get('/x')).rejects.toThrow(/boom/);
    expect(n).toBe(3);
    n = 0;
    await expect(c.post('/x', { json: {} })).rejects.toThrow(/boom/);
    expect(n).toBe(1);
  });

  it('handles 2FA with a TOTP secret', async () => {
    const calls: string[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      if (url.pathname === '/api/auth') {
        return new Response(JSON.stringify({ status: 'success', result: { message: '2FA_REQUIRED', pre_auth_token: 'p' } }), { status: 202 });
      }
      if (url.pathname === '/api/auth/2fa/verify') {
        const body = JSON.parse(String(init?.body));
        expect(body.pre_auth_token).toBe('p');
        expect(body.code).toMatch(/^\d{6}$/);
        return new Response(JSON.stringify({ status: 'success', result: { id: '1', username: 'bot' } }), {
          status: 200,
          headers: { 'set-cookie': 'Authorization=tok; Max-Age=1800' },
        });
      }
      return new Response(JSON.stringify({ status: 'success', result: { ok: true } }), { status: 200 });
    }) as typeof fetch;
    const c = makeClient(f, { totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' });
    expect(await c.get('/anything')).toEqual({ ok: true });
    expect(calls).toEqual(['/api/auth', '/api/auth/2fa/verify', '/api/anything']);
    await expect(makeClient(f).get('/anything')).rejects.toThrow(/ALEXANDRIE_TOTP_SECRET/);
  });

  it('refuses suspicious paths', async () => {
    const c = makeClient(createFakeAlexandrie().fetch);
    await expect(c.get('/nodes/../users')).rejects.toThrow(/suspicious/);
    await expect(c.get('nodes')).rejects.toThrow(/suspicious/);
  });

  it('parses Set-Cookie headers', () => {
    expect(parseSetCookie('Authorization=abc; Path=/; Max-Age=1800; HttpOnly')).toEqual({ name: 'Authorization', value: 'abc', maxAge: 1800 });
    expect(parseSetCookie('broken')).toBeUndefined();
  });
});
