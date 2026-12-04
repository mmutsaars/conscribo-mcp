import { afterEach, describe, expect, it, vi } from 'vitest';
import { friendlyMessage, parseErrorBody } from '../src/client/errors.js';
import { createConscriboClient } from '../src/client/session.js';
import { createLogger, redact } from '../src/logger.js';
import { Secret } from '../src/secrets.js';
import { PASSWORD, SESSION_ID, makeHttp, scriptedServer, type Recorded } from './helpers.js';

const MARKER = 'BODY-MARKER-xyz';
const isLogin = (r: Recorded) => r.method === 'POST' && r.path === 'sessions/';

afterEach(() => vi.restoreAllMocks());

function build(script: Parameters<typeof scriptedServer>[0]) {
  const srv = scriptedServer(script);
  const logger = createLogger('debug');
  const client = createConscriboClient({
    config: { username: 'api' },
    logger,
    getPassword: () => Promise.resolve(new Secret(PASSWORD)),
    http: makeHttp(srv.fetchImpl, { logger }),
  });
  return client;
}

describe('logging', () => {
  it('never logs password, session id or response bodies', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let logins = 0;
    const client = build((r) => {
      if (isLogin(r)) {
        logins++;
        return {
          status: 200,
          body: { sessionId: SESSION_ID, userDisplayName: MARKER, status: 200 },
        };
      }
      if (r.path === 'expire/' && logins === 1) {
        return {
          status: 400,
          body: {
            status: 400,
            responseMessages: {
              error: [{ message: MARKER, code: 'API/NOT_AUTHENTICATED', hint: MARKER }],
            },
          },
        };
      }
      return { status: 200, body: { status: 200, data: MARKER } };
    });
    await client.call({ method: 'GET', path: 'plain/' });
    await client.call({ method: 'GET', path: 'expire/', query: { secret: MARKER } });

    const bad = build(() => ({
      status: 400,
      body: {
        status: 400,
        responseMessages: {
          error: [{ message: MARKER, code: 'AUTH/INVALID_USER_PASS', hint: MARKER }],
        },
      },
    }));
    await bad.call({ method: 'GET', path: 'plain/' }).catch(() => {});

    const out = spy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(out.length).toBeGreaterThan(0);
    expect(out).toContain('[conscribo-mcp]');
    for (const forbidden of [PASSWORD, SESSION_ID, MARKER]) expect(out).not.toContain(forbidden);
  });

  it('respects the level threshold and formats lines', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = createLogger('warn');
    log.info('hidden');
    log.warn('shown', { a: 1 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('[conscribo-mcp] WARN shown {"a":1}');
  });

  it('redacts sensitive keys recursively', () => {
    const out = JSON.stringify(
      redact({
        passPhrase: 'x',
        nested: { sessionId: 'y', list: [{ Password: 'z' }], Authorization: 'a', twoFaCode: 1 },
        ok: 'fine',
      }),
    );
    expect(out).not.toMatch(/"[xyza]"|"z"/);
    expect(out).toContain('fine');
    expect(out.match(/\[REDACTED\]/g)).toHaveLength(5);
  });

  it('logger redacts meta', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    createLogger('info').info('x', { password: PASSWORD });
    expect(String(spy.mock.calls[0]?.[0])).not.toContain(PASSWORD);
  });
});

describe('errors', () => {
  it('parseErrorBody is tolerant and friendlyMessage maps codes', () => {
    expect(parseErrorBody(500, null).code).toBeUndefined();
    expect(parseErrorBody(400, { responseMessages: { error: 'oops' } }).messages).toEqual([]);
    expect(parseErrorBody(404, { status: 404 }).httpStatus).toBe(404);
    const e = parseErrorBody(400, {
      status: 400,
      responseMessages: { error: [{ message: 'm', code: 'AUTH/TWOFA_REQUIRED' }] },
    });
    expect(friendlyMessage(e)).toContain('2FA');
    const u = parseErrorBody(400, {
      status: 400,
      responseMessages: { error: [{ message: 'Raw msg', code: 'X/UNKNOWN' }] },
    });
    expect(friendlyMessage(u)).toBe('Raw msg');
  });
});
