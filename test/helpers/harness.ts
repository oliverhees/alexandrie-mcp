import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig, type Config } from '../../src/config.js';
import { silentLogger } from '../../src/logger.js';
import { createAlexandrieClient, createServer } from '../../src/server.js';

export const BASE_ENV = {
  ALEXANDRIE_API_URL: 'http://localhost:8201',
  ALEXANDRIE_USERNAME: 'bot',
  ALEXANDRIE_PASSWORD: 'pw',
  ALEXANDRIE_FRONTEND_URL: 'https://notes.example.com',
  ALEXANDRIE_CDN_URL: 'https://cdn.example.com',
};

export interface Harness {
  client: Client;
  config: Config;
  call: (name: string, args?: Record<string, unknown>) => Promise<{ isError: boolean; text: string; data: Record<string, unknown> }>;
  close: () => Promise<void>;
}

/** Connect a real MCP client to the server in-process, backed by the given fetch. */
export async function connect(fetchImpl: typeof fetch, env: Record<string, string> = {}): Promise<Harness> {
  const config = loadConfig({ ...BASE_ENV, ...env } as NodeJS.ProcessEnv);
  const alexandrie = createAlexandrieClient(config, silentLogger, fetchImpl);
  const { server } = createServer({ config, logger: silentLogger, client: alexandrie });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    client,
    config,
    call: async (name, args = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { type: string; text: string }[];
        structuredContent?: Record<string, unknown>;
      };
      return { isError: !!r.isError, text: r.content[0]?.text ?? '', data: r.structuredContent ?? {} };
    },
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
