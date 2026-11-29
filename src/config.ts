import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** Toolsets that can be enabled/disabled individually via `ALEXANDRIE_TOOLSETS`. */
export const TOOLSETS = ['nodes', 'search', 'kanban', 'sharing', 'resources', 'backup', 'admin'] as const;
export type Toolset = (typeof TOOLSETS)[number];

/** Toolsets enabled when `ALEXANDRIE_TOOLSETS` is not set. `admin` is opt-in. */
export const DEFAULT_TOOLSETS: readonly Toolset[] = ['nodes', 'search', 'kanban', 'sharing', 'resources', 'backup'];

const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const booleanString = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v, ctx) => {
    if (['1', 'true', 'yes', 'on'].includes(v)) return true;
    if (['0', 'false', 'no', 'off', ''].includes(v)) return false;
    ctx.addIssue({ code: 'custom', message: `expected a boolean, got "${v}"` });
    return z.NEVER;
  });

const optionalUrl = z
  .string()
  .trim()
  .optional()
  .transform(v => (v ? v : undefined))
  .pipe(z.url({ protocol: /^https?$/ }).optional());

const csv = z
  .string()
  .optional()
  .transform(v =>
    (v ?? '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
  );

const intFromString = (def: number, min: number, max: number) =>
  z
    .string()
    .trim()
    .optional()
    .transform(v => (v ? Number(v) : def))
    .pipe(z.number().int().min(min).max(max));

const envSchema = z.object({
  // --- Alexandrie connection -------------------------------------------------
  ALEXANDRIE_API_URL: z.url({ protocol: /^https?$/, error: 'ALEXANDRIE_API_URL must be an http(s) URL of the Alexandrie backend' }),
  ALEXANDRIE_USERNAME: z.string().min(1, 'ALEXANDRIE_USERNAME is required'),
  ALEXANDRIE_PASSWORD: z.string().min(1, 'ALEXANDRIE_PASSWORD is required'),
  ALEXANDRIE_TOTP_SECRET: z.string().optional(),
  ALEXANDRIE_FRONTEND_URL: optionalUrl,
  ALEXANDRIE_CDN_URL: optionalUrl,
  ALEXANDRIE_CDN_ENDPOINT: z.string().optional().default('/alexandrie/'),
  ALEXANDRIE_ALLOW_INSECURE_HTTP: booleanString.optional().default(false),
  ALEXANDRIE_TIMEOUT_MS: intFromString(30_000, 1_000, 300_000),

  // --- Safety ---------------------------------------------------------------
  ALEXANDRIE_READ_ONLY: booleanString.optional().default(false),
  ALEXANDRIE_ALLOW_DESTRUCTIVE: booleanString.optional().default(true),
  ALEXANDRIE_TOOLSETS: csv,
  ALEXANDRIE_MAX_CONTENT_CHARS: intFromString(100_000, 1_000, 5_000_000),
  ALEXANDRIE_MAX_UPLOAD_BYTES: intFromString(20 * 1024 * 1024, 1024, 1024 * 1024 * 1024),

  // --- MCP transport --------------------------------------------------------
  MCP_TRANSPORT: z.enum(['stdio', 'http']).optional().default('stdio'),
  MCP_HTTP_HOST: z.string().optional().default('127.0.0.1'),
  MCP_HTTP_PORT: intFromString(3000, 1, 65_535),
  MCP_HTTP_PATH: z
    .string()
    .optional()
    .default('/mcp')
    .refine(p => p.startsWith('/'), 'MCP_HTTP_PATH must start with "/"'),
  MCP_AUTH_TOKEN: z.string().optional(),
  MCP_ALLOW_UNAUTHENTICATED: booleanString.optional().default(false),
  MCP_ALLOWED_HOSTS: csv,
  MCP_ALLOWED_ORIGINS: csv,
  MCP_STATELESS: booleanString.optional().default(false),
  MCP_SESSION_TTL_SECONDS: intFromString(1800, 60, 86_400),
  MCP_MAX_SESSIONS: intFromString(100, 1, 10_000),
  MCP_RATE_LIMIT_PER_MINUTE: intFromString(300, 0, 100_000),
  MCP_MAX_BODY_BYTES: intFromString(4 * 1024 * 1024, 1024, 1024 * 1024 * 1024),
  MCP_TRUST_PROXY: booleanString.optional().default(false),

  LOG_LEVEL: z.enum(LOG_LEVELS).optional().default('info'),
});

export interface Config {
  alexandrie: {
    apiUrl: string;
    username: string;
    password: string;
    totpSecret: string | undefined;
    frontendUrl: string | undefined;
    cdnUrl: string | undefined;
    cdnEndpoint: string;
    timeoutMs: number;
  };
  safety: {
    readOnly: boolean;
    allowDestructive: boolean;
    toolsets: ReadonlySet<Toolset>;
    maxContentChars: number;
    maxUploadBytes: number;
  };
  transport: {
    type: 'stdio' | 'http';
    host: string;
    port: number;
    path: string;
    authToken: string | undefined;
    allowUnauthenticated: boolean;
    allowedHosts: string[];
    allowedOrigins: string[];
    stateless: boolean;
    sessionTtlMs: number;
    maxSessions: number;
    rateLimitPerMinute: number;
    maxBodyBytes: number;
    trustProxy: boolean;
  };
  logLevel: LogLevel;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/**
 * Resolve `<NAME>_FILE` indirections (Docker / Kubernetes secrets) so that
 * credentials never have to be put in plain environment variables.
 */
function resolveFileSecrets(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  for (const key of ['ALEXANDRIE_USERNAME', 'ALEXANDRIE_PASSWORD', 'ALEXANDRIE_TOTP_SECRET', 'MCP_AUTH_TOKEN']) {
    const fileVar = env[`${key}_FILE`];
    if (fileVar && !env[key]) {
      try {
        out[key] = readFileSync(fileVar, 'utf8').trim();
      } catch (err) {
        throw new ConfigError(`Could not read ${key}_FILE (${fileVar}): ${(err as Error).message}`);
      }
    }
  }
  return out;
}

function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || h.startsWith('127.');
}

/** Strip trailing slashes and a trailing `/api` so we can always append `/api/...`. */
export function normalizeApiUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, '');
  if (url.endsWith('/api')) url = url.slice(0, -4);
  return url;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Record<string, string>> = {}): Config {
  const parsed = envSchema.safeParse({ ...resolveFileSecrets(env), ...overrides });
  if (!parsed.success) {
    const details = parsed.error.issues.map(i => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new ConfigError(`Invalid configuration:\n${details}`);
  }
  const e = parsed.data;

  const apiUrl = normalizeApiUrl(e.ALEXANDRIE_API_URL);
  const apiHost = new URL(apiUrl).hostname;
  if (apiUrl.startsWith('http://') && !e.ALEXANDRIE_ALLOW_INSECURE_HTTP && !isLoopbackHost(apiHost)) {
    throw new ConfigError(
      'ALEXANDRIE_API_URL uses plain http:// for a non-local host. Credentials and session cookies would be sent unencrypted. ' +
        'Use https:// or set ALEXANDRIE_ALLOW_INSECURE_HTTP=true if the connection runs over a trusted private network.',
    );
  }

  let toolsets: Toolset[];
  if (e.ALEXANDRIE_TOOLSETS.length === 0) {
    toolsets = [...DEFAULT_TOOLSETS];
  } else if (e.ALEXANDRIE_TOOLSETS.map(t => t.toLowerCase()).includes('all')) {
    toolsets = [...TOOLSETS];
  } else {
    const unknown = e.ALEXANDRIE_TOOLSETS.filter(t => !(TOOLSETS as readonly string[]).includes(t.toLowerCase()));
    if (unknown.length) {
      throw new ConfigError(`Unknown toolset(s) in ALEXANDRIE_TOOLSETS: ${unknown.join(', ')}. Valid: ${TOOLSETS.join(', ')}, all`);
    }
    toolsets = e.ALEXANDRIE_TOOLSETS.map(t => t.toLowerCase() as Toolset);
  }

  const authToken = e.MCP_AUTH_TOKEN?.trim() || undefined;
  if (e.MCP_TRANSPORT === 'http') {
    if (!authToken && !e.MCP_ALLOW_UNAUTHENTICATED) {
      throw new ConfigError(
        'MCP_TRANSPORT=http requires MCP_AUTH_TOKEN (a long random secret clients send as "Authorization: Bearer <token>"). ' +
          'Only if the endpoint is protected by another layer (e.g. MetaMCP on a private network) you may set MCP_ALLOW_UNAUTHENTICATED=true.',
      );
    }
    if (authToken && authToken.length < 32) {
      throw new ConfigError('MCP_AUTH_TOKEN must be at least 32 characters long. Generate one with: openssl rand -hex 32');
    }
  }

  return {
    alexandrie: {
      apiUrl,
      username: e.ALEXANDRIE_USERNAME,
      password: e.ALEXANDRIE_PASSWORD,
      totpSecret: e.ALEXANDRIE_TOTP_SECRET?.trim() || undefined,
      frontendUrl: e.ALEXANDRIE_FRONTEND_URL?.replace(/\/+$/, ''),
      cdnUrl: e.ALEXANDRIE_CDN_URL?.replace(/\/+$/, ''),
      cdnEndpoint: normalizeCdnEndpoint(e.ALEXANDRIE_CDN_ENDPOINT),
      timeoutMs: e.ALEXANDRIE_TIMEOUT_MS,
    },
    safety: {
      readOnly: e.ALEXANDRIE_READ_ONLY,
      allowDestructive: e.ALEXANDRIE_ALLOW_DESTRUCTIVE && !e.ALEXANDRIE_READ_ONLY,
      toolsets: new Set(toolsets),
      maxContentChars: e.ALEXANDRIE_MAX_CONTENT_CHARS,
      maxUploadBytes: e.ALEXANDRIE_MAX_UPLOAD_BYTES,
    },
    transport: {
      type: e.MCP_TRANSPORT,
      host: e.MCP_HTTP_HOST,
      port: e.MCP_HTTP_PORT,
      path: e.MCP_HTTP_PATH,
      authToken,
      allowUnauthenticated: e.MCP_ALLOW_UNAUTHENTICATED,
      allowedHosts: e.MCP_ALLOWED_HOSTS.map(h => h.toLowerCase()),
      allowedOrigins: e.MCP_ALLOWED_ORIGINS.map(o => o.replace(/\/+$/, '').toLowerCase()),
      stateless: e.MCP_STATELESS,
      sessionTtlMs: e.MCP_SESSION_TTL_SECONDS * 1000,
      maxSessions: e.MCP_MAX_SESSIONS,
      rateLimitPerMinute: e.MCP_RATE_LIMIT_PER_MINUTE,
      maxBodyBytes: e.MCP_MAX_BODY_BYTES,
      trustProxy: e.MCP_TRUST_PROXY,
    },
    logLevel: e.LOG_LEVEL,
  };
}

function normalizeCdnEndpoint(endpoint: string): string {
  let ep = endpoint.trim();
  if (!ep.startsWith('/')) ep = `/${ep}`;
  if (!ep.endsWith('/')) ep = `${ep}/`;
  return ep;
}

export { isLoopbackHost };
