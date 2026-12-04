import { MockAgent, fetch as undiciFetch } from 'undici';
import type { Logger } from '../src/logger.js';
import { createHttpClient } from '../src/client/http.js';

export const BASE_URL = 'https://api.secure.conscribo.nl/testvereniging/';
export const ORIGIN = 'https://api.secure.conscribo.nl';
export const PREFIX = '/testvereniging/';
export const PASSWORD = 'correct-horse-test';
export const SESSION_ID = 'sess-FAKE-123';

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

export function createMock() {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const pool = agent.get(ORIGIN);
  const fetchImpl = ((input: string | URL, init?: RequestInit) =>
    undiciFetch(input, { ...init, dispatcher: agent })) as unknown as typeof fetch;
  return { agent, pool, fetchImpl };
}

export function makeHttp(
  fetchImpl: typeof fetch,
  extra: { timeoutMs?: number; logger?: Logger } = {},
) {
  return createHttpClient({
    baseUrl: BASE_URL,
    apiVersion: '1.20260414',
    logger: extra.logger ?? silentLogger,
    fetchImpl,
    ...(extra.timeoutMs !== undefined ? { timeoutMs: extra.timeoutMs } : {}),
  });
}

export const JSON_HEADERS = { headers: { 'content-type': 'application/json' } };

export function errorBody(code: string, message = 'msg', hint?: string) {
  return {
    status: 400,
    responseMessages: {
      error: [{ message, code, ...(hint ? { hint } : {}) }],
      warning: [],
      info: [],
    },
  };
}

export interface Recorded {
  method: string;
  path: string;
  sessionId: string | undefined;
  body: unknown;
}

type Reply = { status: number; body: unknown };

/** Catch-all mock that records every request and answers via `script`. */
export function scriptedServer(script: (req: Recorded, all: Recorded[]) => Reply) {
  const m = createMock();
  const requests: Recorded[] = [];
  m.pool
    .intercept({ path: /.*/, method: /.*/ })
    .reply((opts) => {
      const headers = Object.fromEntries(
        Object.entries(opts.headers as Record<string, string>).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      );
      const rec: Recorded = {
        method: String(opts.method),
        path: opts.path.replace(PREFIX, ''),
        sessionId: headers['x-conscribo-sessionid'],
        body: opts.body ? (JSON.parse(opts.body as string) as unknown) : undefined,
      };
      requests.push(rec);
      const r = script(rec, requests);
      return { statusCode: r.status, data: JSON.stringify(r.body), responseOptions: JSON_HEADERS };
    })
    .persist();
  return { ...m, requests };
}

export const loginOk = (id = SESSION_ID) => ({
  status: 200,
  body: { sessionId: id, userDisplayName: 'Test', status: 200 },
});
export const apiError = (code: string, message = 'msg') => ({
  status: 400,
  body: errorBody(code, message),
});
