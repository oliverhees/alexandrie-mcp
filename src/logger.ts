import type { LogLevel } from './config.js';

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

/** Keys whose values are always redacted from log output. */
const SENSITIVE_KEY = /pass(word)?|secret|token|cookie|authorization|totp|^code$|invitation_code|content_base64|refresh/i;
/** Values that look like JWTs or long hex tokens are redacted even under innocent keys. */
const SENSITIVE_VALUE = /^(eyJ[\w-]+\.[\w-]+\.[\w-]+|[a-f0-9]{48,})$/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth]';
  if (typeof value === 'string') return SENSITIVE_VALUE.test(value) ? '[redacted]' : value;
  if (Array.isArray(value)) return value.map(v => redact(v, depth + 1));
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

/**
 * Structured JSON logger that writes exclusively to **stderr**.
 * stdout is reserved for the MCP stdio protocol and must never be written to.
 */
export function createLogger(level: LogLevel, sink: (line: string) => void = line => process.stderr.write(line + '\n')): Logger {
  const min = ORDER[level];
  const log = (lvl: Exclude<LogLevel, 'silent'>, msg: string, meta?: Record<string, unknown>) => {
    if (ORDER[lvl] < min) return;
    const entry = { ts: new Date().toISOString(), level: lvl, msg, ...(meta ? (redact(meta) as Record<string, unknown>) : {}) };
    sink(JSON.stringify(entry));
  };
  return {
    debug: (m, meta) => log('debug', m, meta),
    info: (m, meta) => log('info', m, meta),
    warn: (m, meta) => log('warn', m, meta),
    error: (m, meta) => log('error', m, meta),
  };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
