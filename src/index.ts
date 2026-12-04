import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

// stdout is the MCP channel: log to stderr only.
if (process.argv[2] === 'smoke') {
  console.error('smoke not implemented yet');
  process.exit(1);
}

serveStdio(() => {
  const server = new McpServer(
    { name: 'conscribo-mcp', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );
  return server;
});
