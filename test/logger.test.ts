import { describe, expect, it } from 'vitest';
import { createLogger, redact } from '../src/logger.js';

describe('logger', () => {
  it('redacts secrets by key and by value shape', () => {
    const out = redact({
      password: 'x',
      nested: { refresh_token: 'y', ok: 'visible', statusCode: 200 },
      jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc',
      list: [{ authorization: 'Bearer z' }],
    }) as Record<string, any>;
    expect(out.password).toBe('[redacted]');
    expect(out.nested.refresh_token).toBe('[redacted]');
    expect(out.nested.ok).toBe('visible');
    expect(out.nested.statusCode).toBe(200);
    expect(out.jwt).toBe('[redacted]');
    expect(out.list[0].authorization).toBe('[redacted]');
  });

  it('respects the level and writes JSON lines', () => {
    const lines: string[] = [];
    const log = createLogger('warn', l => lines.push(l));
    log.info('hidden');
    log.warn('shown', { token: 'secret' });
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!);
    expect(entry).toMatchObject({ level: 'warn', msg: 'shown', token: '[redacted]' });
  });
});
