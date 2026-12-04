import { McpServer } from '@modelcontextprotocol/server';
import type { App } from './app.js';
import { registerTools } from './tools/registry.js';
import { ALL_TOOLS } from './tools/index.js';
import type { ToolContext, ToolDefinition } from './tools/types.js';

export const SERVER_INFO = { name: 'conscribo-mcp', version: '0.1.0' };

export const todayIso = (): string => new Date().toISOString().slice(0, 10);

/** Builds an McpServer with only the tools the config flags allow. */
export function createServer(
  app: App,
  opts: { tools?: readonly ToolDefinition[]; today?: () => string } = {},
): McpServer {
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: {} } });
  const ctx: ToolContext = {
    client: app.client,
    config: app.config,
    logger: app.logger,
    today: opts.today ?? todayIso,
  };
  const names = registerTools(server, opts.tools ?? ALL_TOOLS, ctx);
  app.logger.info('tools registered', { count: names.length });
  return server;
}
