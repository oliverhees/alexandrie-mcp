import type { Logger } from '../logger.js';
import { AlexandrieApiError, AlexandrieAuthError } from './errors.js';
import { generateTotp } from './totp.js';
import type { ApiEnvelope, User } from './types.js';

export interface ClientOptions {
  apiUrl: string;
  username: string;
  password: string;
  totpSecret?: string | undefined;
  timeoutMs: number;
  userAgent: string;
  logger: Logger;
  /** Injected for tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

export type QueryValue = string | number | boolean | undefined | null;

export interface RequestOptions {
  query?: Record<string, QueryValue>;
  /** JSON body. */
  json?: unknown;
  /** Multipart body (file uploads). */
  form?: FormData;
  /** Abort signal from the MCP request (client-side cancellation). */
  signal?: AbortSignal | undefined;
  /** Set to false for public endpoints. Default true. */
  auth?: boolean;
}

interface SessionState {
  accessToken: string;
  /** Epoch ms at which the access token should be considered expired. */
  accessExpiresAt: number;
  refreshToken: string | undefined;
}

/** Refresh the access token this long before it actually expires. */
const REFRESH_SKEW_MS = 60_000;
/** Minimum delay between two failed login attempts (avoid hammering / account lockout). */
const LOGIN_BACKOFF_MS = 5_000;
const MAX_GET_RETRIES = 2;
/** Upper bound for response bodies we are willing to buffer. */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

const IDEMPOTENT = new Set(['GET', 'HEAD']);

/**
 * Minimal, dependency-free client for the Alexandrie REST API.
 *
 * Alexandrie authenticates with HttpOnly cookies (`Authorization` JWT and
 * `RefreshToken`). There are no API keys, so this client logs in with a
 * dedicated service account, keeps the cookies in memory only and transparently
 * refreshes or re-establishes the session. Concurrent callers share a single
 * in-flight login/refresh ("single flight").
 */
export class AlexandrieClient {
  private session: SessionState | undefined;
  private authInFlight: Promise<void> | undefined;
  private lastLoginFailureAt = 0;
  private lastLoginError: Error | undefined;
  private me: User | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: ClientOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
  }

  get baseUrl(): string {
    return this.opts.apiUrl;
  }

  /** The service account the server is acting as. Cached after first call. */
  async currentUser(signal?: AbortSignal): Promise<User> {
    if (!this.me) {
      this.me = await this.request<User>('GET', '/users/@me', { signal });
    }
    return this.me;
  }

  async get<T>(path: string, opts: Omit<RequestOptions, 'json' | 'form'> = {}): Promise<T> {
    return this.request<T>('GET', path, opts);
  }
  async post<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    return this.request<T>('POST', path, opts);
  }
  async put<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    return this.request<T>('PUT', path, opts);
  }
  async patch<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    return this.request<T>('PATCH', path, opts);
  }
  async delete<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    return this.request<T>('DELETE', path, opts);
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const needsAuth = opts.auth !== false;
    if (needsAuth) await this.ensureSession(opts.signal);

    let attempt = 0;
    let reauthenticated = false;
    for (;;) {
      let res: Response;
      try {
        res = await this.send(method, path, opts, needsAuth);
      } catch (err) {
        // Retry transient network errors for idempotent requests only.
        if (IDEMPOTENT.has(method) && attempt < MAX_GET_RETRIES && !opts.signal?.aborted && isTransientNetworkError(err)) {
          attempt++;
          await sleep(250 * 2 ** attempt, opts.signal);
          continue;
        }
        throw err;
      }

      if (res.status === 401 && needsAuth && !reauthenticated) {
        reauthenticated = true;
        await res.body?.cancel().catch(() => undefined);
        this.logger.debug('Access token rejected, re-authenticating');
        this.session = this.session ? { ...this.session, accessExpiresAt: 0 } : undefined;
        await this.ensureSession(opts.signal, true);
        continue;
      }

      if (res.status >= 500 && IDEMPOTENT.has(method) && attempt < MAX_GET_RETRIES) {
        attempt++;
        await res.body?.cancel().catch(() => undefined);
        await sleep(250 * 2 ** attempt, opts.signal);
        continue;
      }

      return this.parse<T>(res, method, path);
    }
  }

  /** Drop the in-memory session (e.g. on shutdown) and log out server-side. */
  async close(): Promise<void> {
    if (!this.session) return;
    try {
      const res = await this.send('POST', '/auth/logout', {}, true);
      await res.body?.cancel().catch(() => undefined);
    } catch {
      // best effort
    } finally {
      this.session = undefined;
    }
  }

  // ---------------------------------------------------------------------------

  private get logger(): Logger {
    return this.opts.logger;
  }

  private buildUrl(path: string, query?: Record<string, QueryValue>): URL {
    if (!path.startsWith('/') || path.includes('..') || /[\s#?]/.test(path.split('?')[0]!)) {
      throw new Error(`Refusing to request suspicious path: ${path}`);
    }
    const url = new URL(`${this.opts.apiUrl}/api${path}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    return url;
  }

  private async send(method: string, path: string, opts: RequestOptions, withCookies: boolean): Promise<Response> {
    const url = this.buildUrl(path, opts.query);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.opts.userAgent,
    };
    let body: BodyInit | undefined;
    if (opts.form) {
      body = opts.form; // fetch sets the multipart boundary itself
    } else if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    if (withCookies && this.session) {
      const cookies = [`Authorization=${this.session.accessToken}`];
      if (this.session.refreshToken) cookies.push(`RefreshToken=${this.session.refreshToken}`);
      headers.Cookie = cookies.join('; ');
    }

    const timeout = AbortSignal.timeout(this.opts.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

    const started = Date.now();
    const res = await this.fetchImpl(url, { method, headers, body, signal, redirect: 'manual' });
    this.logger.debug('alexandrie request', { method, path: url.pathname, status: res.status, ms: Date.now() - started });
    return res;
  }

  private async parse<T>(res: Response, method: string, path: string): Promise<T> {
    const len = Number(res.headers.get('content-length') ?? '0');
    if (len > MAX_RESPONSE_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      throw new AlexandrieApiError(res.status, `response too large (${len} bytes)`, method, path);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new AlexandrieApiError(res.status, 'unexpected redirect – check ALEXANDRIE_API_URL points to the backend API', method, path);
    }
    const text = await res.text();
    let envelope: ApiEnvelope<T> | undefined;
    try {
      envelope = text ? (JSON.parse(text) as ApiEnvelope<T>) : undefined;
    } catch {
      envelope = undefined;
    }

    if (!res.ok || envelope?.status === 'error') {
      const message =
        envelope?.message ??
        (typeof envelope?.result === 'string' ? envelope.result : undefined) ??
        (text.slice(0, 300) || res.statusText || 'request failed');
      throw new AlexandrieApiError(res.status, String(message), method, path);
    }
    if (!envelope) {
      throw new AlexandrieApiError(res.status, 'response was not valid JSON – check ALEXANDRIE_API_URL points to the backend API', method, path);
    }
    return envelope.result as T;
  }

  // --- Authentication -------------------------------------------------------

  private async ensureSession(signal?: AbortSignal, force = false): Promise<void> {
    if (!force && this.session && Date.now() < this.session.accessExpiresAt - REFRESH_SKEW_MS) return;
    if (!this.authInFlight) {
      this.authInFlight = this.authenticate().finally(() => {
        this.authInFlight = undefined;
      });
    }
    // Callers may be cancelled individually without cancelling the shared login.
    await (signal ? raceWithSignal(this.authInFlight, signal) : this.authInFlight);
  }

  private async authenticate(): Promise<void> {
    // Prefer the cheap refresh-token flow; fall back to a full login.
    if (this.session?.refreshToken) {
      try {
        await this.refresh();
        return;
      } catch (err) {
        this.logger.debug('Session refresh failed, logging in again', { error: (err as Error).message });
        this.session = undefined;
      }
    }
    await this.login();
  }

  private async refresh(): Promise<void> {
    const res = await this.send('POST', '/auth/refresh', {}, true);
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new AlexandrieAuthError(`refresh failed with HTTP ${res.status}`);
    }
    this.applyCookies(res);
    await res.body?.cancel().catch(() => undefined);
    this.logger.debug('Alexandrie session refreshed');
  }

  private async login(): Promise<void> {
    const since = Date.now() - this.lastLoginFailureAt;
    if (this.lastLoginError && since < LOGIN_BACKOFF_MS) {
      throw new AlexandrieAuthError(`${this.lastLoginError.message} (retrying in ${Math.ceil((LOGIN_BACKOFF_MS - since) / 1000)} s)`);
    }
    try {
      await this.doLogin();
      this.lastLoginError = undefined;
      this.logger.info('Logged in to Alexandrie', { username: this.opts.username });
    } catch (err) {
      this.lastLoginFailureAt = Date.now();
      this.lastLoginError = err as Error;
      throw err;
    }
  }

  private async doLogin(): Promise<void> {
    const res = await this.send('POST', '/auth', { json: { username: this.opts.username, password: this.opts.password } }, false);
    const text = await res.text();
    let body: ApiEnvelope<User & { message?: string; pre_auth_token?: string }> | undefined;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }

    if (res.status === 200) {
      this.applyCookies(res);
      if (body?.result && typeof body.result === 'object') this.me = body.result as User;
      return;
    }
    if (res.status === 202 && body?.result?.message === '2FA_REQUIRED') {
      if (!this.opts.totpSecret) {
        throw new AlexandrieAuthError('the service account has 2FA enabled; set ALEXANDRIE_TOTP_SECRET (base32) or use an account without 2FA');
      }
      const preAuth = body.result.pre_auth_token;
      const verify = await this.send(
        'POST',
        '/auth/2fa/verify',
        { json: { pre_auth_token: preAuth, code: generateTotp(this.opts.totpSecret) } },
        false,
      );
      const vtext = await verify.text();
      if (verify.status !== 200) {
        throw new AlexandrieAuthError(`2FA verification failed (HTTP ${verify.status}): ${safeMessage(vtext)}`);
      }
      this.applyCookies(verify);
      try {
        const vbody = JSON.parse(vtext) as ApiEnvelope<User>;
        if (vbody.result) this.me = vbody.result;
      } catch {
        /* ignore */
      }
      return;
    }
    if (res.status === 202 && body?.result?.message === '2FA_TO_ENABLE') {
      throw new AlexandrieAuthError(
        'the service account is forced to enable 2FA first; log in once in the web UI, enable 2FA and set ALEXANDRIE_TOTP_SECRET',
      );
    }
    if (res.status === 403) {
      throw new AlexandrieAuthError('native (username/password) login is disabled on this Alexandrie instance (CONFIG_DISABLE_NATIVE_LOGIN)');
    }
    throw new AlexandrieAuthError(`login failed (HTTP ${res.status}): ${safeMessage(text)}`);
  }

  private applyCookies(res: Response): void {
    const setCookies = res.headers.getSetCookie();
    let access: string | undefined;
    let accessMaxAge: number | undefined;
    let refresh: string | undefined;
    for (const raw of setCookies) {
      const parsed = parseSetCookie(raw);
      if (!parsed) continue;
      if (parsed.name === 'Authorization' && parsed.value) {
        access = parsed.value;
        accessMaxAge = parsed.maxAge;
      } else if (parsed.name === 'RefreshToken' && parsed.value) {
        refresh = parsed.value;
      }
    }
    if (!access) throw new AlexandrieAuthError('backend did not return an Authorization cookie');
    const ttlMs = (accessMaxAge ?? jwtTtlSeconds(access) ?? 1800) * 1000;
    this.session = {
      accessToken: access,
      accessExpiresAt: Date.now() + ttlMs,
      refreshToken: refresh ?? this.session?.refreshToken,
    };
  }
}

// --- helpers ----------------------------------------------------------------

export function parseSetCookie(header: string): { name: string; value: string; maxAge?: number } | undefined {
  const [pair, ...attrs] = header.split(';');
  if (!pair) return undefined;
  const eq = pair.indexOf('=');
  if (eq <= 0) return undefined;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  let maxAge: number | undefined;
  for (const a of attrs) {
    const [k, v] = a.split('=');
    if (k?.trim().toLowerCase() === 'max-age' && v) {
      const n = Number(v.trim());
      if (Number.isFinite(n)) maxAge = n;
    }
  }
  return maxAge === undefined ? { name, value } : { name, value, maxAge };
}

function jwtTtlSeconds(jwt: string): number | undefined {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: number };
    if (typeof payload.exp === 'number') return Math.max(0, payload.exp - Math.floor(Date.now() / 1000));
  } catch {
    /* ignore */
  }
  return undefined;
}

function safeMessage(text: string): string {
  try {
    const j = JSON.parse(text) as { message?: string };
    if (j.message) return j.message;
  } catch {
    /* ignore */
  }
  return text.slice(0, 200);
}

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return false;
  return err.name === 'TypeError' || /ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket|fetch failed/i.test(err.message);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function raceWithSignal<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      v => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      e => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}
