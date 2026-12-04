import {
  InMemoryTransport,
  LATEST_PROTOCOL_VERSION,
  type CallToolResult,
  type JSONRPCMessage,
  type McpServer,
} from '@modelcontextprotocol/server';

export interface McpConnection {
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/**
 * Connects a real McpServer to an in-process client over InMemoryTransport and performs the
 * MCP handshake (initialize + notifications/initialized). `request()` speaks raw JSON-RPC and
 * resolves with the `result` of the matching response, or rejects with the JSON-RPC `error`.
 */
export async function connect(server: McpServer): Promise<McpConnection> {
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  const pending = new Map<number, Pending>();
  let nextId = 1;

  clientEnd.onmessage = (message: JSONRPCMessage) => {
    if (!('id' in message) || message.id === undefined) return;
    if (!('result' in message) && !('error' in message)) return;
    const waiter = pending.get(Number(message.id));
    if (waiter === undefined) return;
    pending.delete(Number(message.id));
    if ('error' in message) {
      const err = new Error(String(message.error.message));
      Object.assign(err, { code: message.error.code, data: message.error.data });
      waiter.reject(err);
    } else {
      waiter.resolve(message.result);
    }
  };

  await server.connect(serverEnd);
  await clientEnd.start();

  const send = async (message: JSONRPCMessage): Promise<void> => {
    await clientEnd.send(message);
  };

  const request = (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      send({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }).catch(
        (err: unknown) => {
          pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  };

  await request('initialize', {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'test-client', version: '0' },
  });
  await send({ jsonrpc: '2.0', method: 'notifications/initialized' });

  return {
    request,
    close: async () => {
      await clientEnd.close();
    },
  };
}

/** Sorted tool names as reported by `tools/list`. */
export async function listToolNames(server: McpServer): Promise<string[]> {
  const conn = await connect(server);
  try {
    const result = (await conn.request('tools/list')) as { tools: { name: string }[] };
    return result.tools.map((t) => t.name).sort();
  } finally {
    await conn.close();
  }
}

/** Calls a tool through `tools/call` on a fresh connection. */
export async function callTool(
  server: McpServer,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const conn = await connect(server);
  try {
    return (await conn.request('tools/call', { name, arguments: args })) as CallToolResult;
  } finally {
    await conn.close();
  }
}
