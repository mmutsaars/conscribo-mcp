import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createApp, type App } from './app.js';
import { ConfigError } from './config.js';
import { createServer } from './server.js';
import { runSmoke } from './smoke.js';

// stdout is the MCP channel: everything human-readable goes to stderr.

function startServer(app: App): void {
  const handle = serveStdio(() => createServer(app));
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
