import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, normalizeApiUrl } from '../src/config.js';

const base = { ALEXANDRIE_API_URL: 'https://api.example.com', ALEXANDRIE_USERNAME: 'bot', ALEXANDRIE_PASSWORD: 'pw' };

describe('loadConfig', () => {
  it('applies safe defaults', () => {
    const c = loadConfig(base);
    expect(c.transport.type).toBe('stdio');
    expect(c.transport.host).toBe('127.0.0.1');
    expect(c.safety.readOnly).toBe(false);
    expect([...c.safety.toolsets]).not.toContain('admin');
    expect(c.alexandrie.cdnEndpoint).toBe('/alexandrie/');
  });

  it('requires credentials', () => {
    expect(() => loadConfig({ ALEXANDRIE_API_URL: 'https://x.example' })).toThrow(ConfigError);
  });

  it('rejects plain http for remote hosts unless explicitly allowed', () => {
    expect(() => loadConfig({ ...base, ALEXANDRIE_API_URL: 'http://api.example.com' })).toThrow(/unencrypted/);
    expect(loadConfig({ ...base, ALEXANDRIE_API_URL: 'http://api.example.com', ALEXANDRIE_ALLOW_INSECURE_HTTP: 'true' }).alexandrie.apiUrl).toBe(
      'http://api.example.com',
    );
    expect(loadConfig({ ...base, ALEXANDRIE_API_URL: 'http://localhost:8201/api/' }).alexandrie.apiUrl).toBe('http://localhost:8201');
  });

  it('requires a strong token for the HTTP transport', () => {
    expect(() => loadConfig({ ...base, MCP_TRANSPORT: 'http' })).toThrow(/MCP_AUTH_TOKEN/);
    expect(() => loadConfig({ ...base, MCP_TRANSPORT: 'http', MCP_AUTH_TOKEN: 'short' })).toThrow(/32 characters/);
    expect(loadConfig({ ...base, MCP_TRANSPORT: 'http', MCP_AUTH_TOKEN: 'x'.repeat(32) }).transport.authToken).toHaveLength(32);
    expect(loadConfig({ ...base, MCP_TRANSPORT: 'http', MCP_ALLOW_UNAUTHENTICATED: 'true' }).transport.authToken).toBeUndefined();
  });

  it('parses toolsets', () => {
    expect([...loadConfig({ ...base, ALEXANDRIE_TOOLSETS: 'all' }).safety.toolsets]).toContain('admin');
    expect([...loadConfig({ ...base, ALEXANDRIE_TOOLSETS: 'nodes, Search' }).safety.toolsets]).toEqual(['nodes', 'search']);
    expect(() => loadConfig({ ...base, ALEXANDRIE_TOOLSETS: 'nodes,bogus' })).toThrow(/bogus/);
  });

  it('read-only implies no destructive actions', () => {
    const c = loadConfig({ ...base, ALEXANDRIE_READ_ONLY: 'yes' });
    expect(c.safety.readOnly).toBe(true);
    expect(c.safety.allowDestructive).toBe(false);
  });

  it('rejects invalid booleans and numbers', () => {
    expect(() => loadConfig({ ...base, ALEXANDRIE_READ_ONLY: 'maybe' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, MCP_HTTP_PORT: '99999' })).toThrow(ConfigError);
  });

  it('reads secrets from *_FILE variables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'amcp-'));
    const f = join(dir, 'pw');
    writeFileSync(f, 's3cret\n');
    const c = loadConfig({ ALEXANDRIE_API_URL: 'https://a.example', ALEXANDRIE_USERNAME: 'bot', ALEXANDRIE_PASSWORD_FILE: f });
    expect(c.alexandrie.password).toBe('s3cret');
    expect(() => loadConfig({ ...base, ALEXANDRIE_PASSWORD: '', ALEXANDRIE_PASSWORD_FILE: join(dir, 'missing') })).toThrow(/PASSWORD_FILE/);
  });

  it('normalizes API urls', () => {
    expect(normalizeApiUrl('https://x.example/api')).toBe('https://x.example');
    expect(normalizeApiUrl('https://x.example/sub/api/')).toBe('https://x.example/sub');
  });
});
