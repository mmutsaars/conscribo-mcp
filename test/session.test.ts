import { describe, expect, it } from 'vitest';
import { SessionHaltedError } from '../src/client/errors.js';
import { createConscriboClient } from '../src/client/session.js';
import { Secret } from '../src/secrets.js';
import {
  PASSWORD,
  SESSION_ID,
  apiError,
  loginOk,
  makeHttp,
  scriptedServer,
  silentLogger,
  type Recorded,
} from './helpers.js';

function setup(script: Parameters<typeof scriptedServer>[0], clock = { t: 1_000_000 }) {
  const srv = scriptedServer(script);
  let passwordReads = 0;
  const client = createConscriboClient({
    config: { username: 'api' },
    logger: silentLogger,
    getPassword: () => {
      passwordReads++;
      return Promise.resolve(new Secret(PASSWORD));
    },
    http: makeHttp(srv.fetchImpl),
    now: () => clock.t,
  });
  return { ...srv, client, clock, passwordReads: () => passwordReads };
}

const isLogin = (r: Recorded) => r.method === 'POST' && r.path === 'sessions/';
const dataOk = { status: 200, body: { status: 200, value: 1 } };

describe('session client', () => {
  it('logs in lazily with the right body and then uses the session header', async () => {
    const { client, requests } = setup((r) => (isLogin(r) ? loginOk() : dataOk));
    expect(requests).toHaveLength(0);
    await client.call({ method: 'GET', path: 'financial/accounts/' });
    await client.call({ method: 'GET', path: 'financial/accounts/' });
    expect(requests).toHaveLength(3);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: 'sessions/',
      sessionId: undefined,
      body: { userName: 'api', passPhrase: PASSWORD },
    });
    expect(requests[1]?.sessionId).toBe(SESSION_ID);
    expect(requests[2]?.sessionId).toBe(SESSION_ID);
  });

  it('shares one login between concurrent calls', async () => {
    const { client, requests } = setup((r) => (isLogin(r) ? loginOk() : dataOk));
    await Promise.all([1, 2, 3, 4].map(() => client.call({ method: 'GET', path: 'x/' })));
    expect(requests.filter(isLogin)).toHaveLength(1);
    expect(requests).toHaveLength(5);
  });

  it('re-logs in once and retries once on NOT_AUTHENTICATED', async () => {
    let logins = 0;
    const { client, requests } = setup((r) => {
      if (isLogin(r)) return loginOk(`sess-FAKE-${++logins}`);
      return r.sessionId === 'sess-FAKE-1' ? apiError('API/NOT_AUTHENTICATED') : dataOk;
    });
    await expect(client.call({ method: 'GET', path: 'x/' })).resolves.toEqual(dataOk.body);
    expect(requests.map((r) => `${r.method} ${r.path} ${r.sessionId ?? '-'}`)).toEqual([
      'POST sessions/ -',
      'GET x/ sess-FAKE-1',
      'POST sessions/ -',
      'GET x/ sess-FAKE-2',
    ]);
  });

  it('throws when the retry is also NOT_AUTHENTICATED (no loop)', async () => {
    const { client, requests } = setup((r) =>
      isLogin(r) ? loginOk() : apiError('API/NOT_AUTHENTICATED'),
    );
    await expect(client.call({ method: 'GET', path: 'x/' })).rejects.toMatchObject({
      code: 'API/NOT_AUTHENTICATED',
    });
    expect(requests).toHaveLength(4); // login, call, login, call
  });

  it.each(['AUTH/INVALID_USER_PASS', 'AUTH/LOCKOUT_TOO_MANY_ATTEMPTS', 'AUTH/LOCKOUT_BUSY'])(
    'halts permanently after %s',
    async (code) => {
      const { client, requests } = setup(() => apiError(code));
      await expect(client.call({ method: 'GET', path: 'x/' })).rejects.toBeInstanceOf(
        SessionHaltedError,
      );
      expect(requests).toHaveLength(1);
      await expect(client.call({ method: 'GET', path: 'x/' })).rejects.toThrow(SessionHaltedError);
      await expect(client.sessionInfo()).rejects.toThrow(SessionHaltedError);
      expect(requests).toHaveLength(1);
    },
  );

  it('halted error message is friendly and carries the code', async () => {
    const { client } = setup(() => apiError('AUTH/INVALID_USER_PASS'));
    const err = (await client
      .call({ method: 'GET', path: 'x/' })
      .catch((e: unknown) => e)) as SessionHaltedError;
    expect(err.code).toBe('AUTH/INVALID_USER_PASS');
    expect(err.message).toContain('wachtwoord onjuist');
  });

  it('re-logs in proactively after more than 29 minutes idle', async () => {
    let logins = 0;
    const { client, requests, clock } = setup((r) =>
      isLogin(r) ? loginOk(`sess-FAKE-${++logins}`) : dataOk,
    );
    await client.call({ method: 'GET', path: 'x/' });
    clock.t += 28 * 60_000;
    await client.call({ method: 'GET', path: 'x/' });
    expect(requests.filter(isLogin)).toHaveLength(1);
    clock.t += 29 * 60_000 + 1;
    await client.call({ method: 'GET', path: 'x/' });
    expect(requests.filter(isLogin)).toHaveLength(2);
    expect(requests.at(-1)?.sessionId).toBe('sess-FAKE-2');
  });

  it('enforces 5 s between failed (non-auth) login attempts', async () => {
    let fail = true;
    const { client, requests, clock } = setup((r) =>
      isLogin(r) && fail ? { status: 500, body: { status: 500 } } : isLogin(r) ? loginOk() : dataOk,
    );
    await expect(client.call({ method: 'GET', path: 'x/' })).rejects.toMatchObject({
      httpStatus: 500,
    });
    expect(requests).toHaveLength(1);
    await expect(client.call({ method: 'GET', path: 'x/' })).rejects.toThrow(/5 seconden/);
    expect(requests).toHaveLength(1);
    clock.t += 5_000;
    fail = false;
    await expect(client.call({ method: 'GET', path: 'x/' })).resolves.toBeDefined();
    expect(requests.filter(isLogin)).toHaveLength(2);
  });

  it('sessionInfo calls GET sessions/ and close() forgets the session', async () => {
    const { client, requests } = setup((r) =>
      isLogin(r)
        ? loginOk()
        : { status: 200, body: { userDisplayName: 'The user', secsToLogout: 1800 } },
    );
    await expect(client.sessionInfo()).resolves.toEqual({
      userDisplayName: 'The user',
      secsToLogout: 1800,
    });
    expect(requests[1]).toMatchObject({ method: 'GET', path: 'sessions/', sessionId: SESSION_ID });
    client.close();
    await client.sessionInfo();
    expect(requests.filter(isLogin)).toHaveLength(2);
  });

  it('does not expose the session id on the client object', () => {
    const { client } = setup(() => loginOk());
    expect(JSON.stringify(client)).not.toContain('sess-');
    expect(Object.keys(client).sort()).toEqual(['call', 'close', 'sessionInfo']);
  });
});
