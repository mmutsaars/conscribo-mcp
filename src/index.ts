import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createApp, type App } from './app.js';
import { ConfigError } from './config.js';
import { runSmoke } from './smoke.js';

// stdout is the MCP channel: everything human-readable goes to stderr.

const SERVER_INFO = { name: 'conscribo-mcp', version: '0.1.0' };

function startServer(app: App): void {
  const handle = serveStdio(() => {
    const server = new McpServer(SERVER_INFO, { capabilities: { tools: {} } });
    // Tools are registered per flag in phase 1b/1c (src/tools/registry.ts).
    return server;
  });
  const shutdown = (): void => {
    app.client.close();
    void handle.close();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  app.logger.info('MCP server listening on stdio');
}

async function main(): Promise<number | undefined> {
  const app = createApp();
  if (process.argv[2] === 'smoke') return runSmoke(app);
  startServer(app);
  return undefined;
}

main().then(
  (code) => {
    if (code !== undefined) process.exitCode = code;
  },
  (err: unknown) => {
    if (err instanceof ConfigError) {
      console.error(`[conscribo-mcp] configuratiefout: ${err.message}`);
      process.exitCode = 2;
      return;
    }
    console.error(`[conscribo-mcp] startfout: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
