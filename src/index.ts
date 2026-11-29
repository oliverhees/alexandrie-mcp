#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ConfigError, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createAlexandrieClient, createServer } from './server.js';
import { startHttpServer } from './transports/http.js';
import { NAME, VERSION } from './version.js';

const HELP = `${NAME} ${VERSION} – MCP server for the Alexandrie knowledge base

Usage: alexandrie-mcp [--transport stdio|http] [--port <n>] [--host <addr>]

Configuration is read from environment variables (see README / .env.example):
  ALEXANDRIE_API_URL       Backend URL, e.g. https://api.notes.example.com   (required)
  ALEXANDRIE_USERNAME      Service account username                          (required)
  ALEXANDRIE_PASSWORD      Service account password (or ALEXANDRIE_PASSWORD_FILE)
  ALEXANDRIE_READ_ONLY     true = only read tools
  ALEXANDRIE_TOOLSETS      nodes,search,kanban,sharing,resources,backup,admin | all
  MCP_TRANSPORT            stdio (default) | http
  MCP_AUTH_TOKEN           Bearer token required for the HTTP transport
`;

function parseArgs(argv: string[]): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (!v) throw new ConfigError(`missing value for ${a}`);
      return v;
    };
    if (a === '--help' || a === '-h') {
      process.stdout.write(HELP);
      process.exit(0);
    } else if (a === '--version' || a === '-v') {
      process.stdout.write(`${VERSION}\n`);
      process.exit(0);
    } else if (a === '--transport') overrides.MCP_TRANSPORT = next();
    else if (a === '--port') overrides.MCP_HTTP_PORT = next();
    else if (a === '--host') overrides.MCP_HTTP_HOST = next();
    else if (a === '--read-only') overrides.ALEXANDRIE_READ_ONLY = 'true';
    else throw new ConfigError(`unknown argument: ${a}\n\n${HELP}`);
  }
  return overrides;
}

async function main(): Promise<void> {
  const config = loadConfig(process.env, parseArgs(process.argv.slice(2)));
  const logger = createLogger(config.logLevel);
  const client = createAlexandrieClient(config, logger);

  logger.info(`${NAME} ${VERSION} starting`, {
    transport: config.transport.type,
    api: config.alexandrie.apiUrl,
    readOnly: config.safety.readOnly,
    destructive: config.safety.allowDestructive,
    toolsets: [...config.safety.toolsets],
  });

  // Fail fast on bad credentials, but keep running on transient network issues.
  client.currentUser().then(
    u => logger.info('Alexandrie connection verified', { user: u.username }),
    err => logger.error('Could not connect to Alexandrie yet – tools will retry on demand', { error: (err as Error).message }),
  );

  let shutdown: () => Promise<void>;
  if (config.transport.type === 'http') {
    const http = await startHttpServer({
      config,
      logger,
      createMcpServer: () => createServer({ config, logger, client }).server,
      readiness: async () => {
        await client.currentUser();
      },
    });
    shutdown = http.close;
  } else {
    const { server, tools } = createServer({ config, logger, client });
    logger.info('Registered tools', { count: tools.length });
    const transport = new StdioServerTransport();
    await server.connect(transport);
    shutdown = () => server.close();
    process.stdin.on('close', () => void stop('stdin closed'));
  }

  let stopping = false;
  const stop = async (reason: string) => {
    if (stopping) return;
    stopping = true;
    logger.info('Shutting down', { reason });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await shutdown();
      await client.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
}

main().catch(err => {
  const msg = err instanceof ConfigError ? err.message : `Fatal: ${(err as Error)?.stack ?? String(err)}`;
  process.stderr.write(`${msg}\n`);
  process.exit(1);
});
