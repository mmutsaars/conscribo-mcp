import { describe, expect, it } from 'vitest';
import { ConscriboError } from '../src/client/errors.js';
import { pathParam } from '../src/client/http.js';
import { encodeQuery } from '../src/client/http.js';
import { JSON_HEADERS, PREFIX, SESSION_ID, createMock, errorBody, makeHttp } from './helpers.js';

describe('http client', () => {
  it('sends headers, joins array query values and skips undefined', async () => {
    const { pool, fetchImpl } = createMock();
    let seen: { headers: Record<string, string>; path: string } | undefined;
    pool
      .intercept({ path: (p) => p.startsWith(`${PREFIX}financial/transactions/`), method: 'GET' })
      .reply((opts) => {
        seen = { headers: opts.headers as Record<string, string>, path: opts.path };
        return {
          statusCode: 200,
          data: JSON.stringify({ ok: true }),
          responseOptions: JSON_HEADERS,
        };
      });
    const http = makeHttp(fetchImpl);
    const res = await http.request({
      method: 'GET',
      path: 'financial/transactions/',
      query: { ids: [1, 2, 3], skip: undefined, flag: true, q: 'a b' },
      sessionId: SESSION_ID,
    });
    expect(res.body).toEqual({ ok: true });
    expect(seen?.path).toContain('ids=1,2,3'); // spec: style form, explode false
    expect(seen?.path).not.toContain('skip');
    expect(seen?.path).toContain('flag=true');
    const h = Object.fromEntries(
      Object.entries(seen!.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    expect(h['x-conscribo-api-version']).toBe('1.20260414');
    expect(h['x-conscribo-sessionid']).toBe(SESSION_ID);
    expect(h['accept']).toBe('application/json');
    expect(h['content-type']).toBeUndefined();
  });

  it('sets content-type and JSON body on POST, no session header without sessionId', async () => {
    const { pool, fetchImpl } = createMock();
    let seen: { headers: Record<string, string>; body: unknown } | undefined;
    pool.intercept({ path: `${PREFIX}x/`, method: 'POST' }).reply((opts) => {
      seen = { headers: opts.headers as Record<string, string>, body: opts.body };
      return { statusCode: 200, data: '{}', responseOptions: JSON_HEADERS };
    });
    await makeHttp(fetchImpl).request({ method: 'POST', path: 'x/', body: { a: 1 } });
    const h = Object.fromEntries(
      Object.entries(seen!.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    expect(h['content-type']).toBe('application/json');
    expect(h['x-conscribo-sessionid']).toBeUndefined();
    expect(JSON.parse(String(seen!.body))).toEqual({ a: 1 });
  });

  it.each([
    '/etc/passwd',
    '//evil.com/x',
    'https://evil.com/',
    'a/../b',
    '../b',
    'a/%2e%2e/b',
    'a\\b',
    'a//b',
    '',
    'a?x=1',
    'a#b',
    'javascript:alert(1)',
  ])('rejects path %j', async (path) => {
    const { fetchImpl } = createMock();
    await expect(makeHttp(fetchImpl).request({ method: 'GET', path })).rejects.toThrow(
      /Invalid request path/,
    );
  });

  it('pathParam encodes and rejects dot segments', () => {
    expect(pathParam('a/b c')).toBe('a%2Fb%20c');
    expect(pathParam(42)).toBe('42');
    expect(() => pathParam('')).toThrow();
    expect(() => pathParam('.')).toThrow();
    expect(() => pathParam('..')).toThrow();
  });

  it('does not follow redirects', async () => {
    const { pool, fetchImpl } = createMock();
    pool
      .intercept({ path: `${PREFIX}r/`, method: 'GET' })
      .reply(302, '', { headers: { location: 'https://evil.example/' } });
    const err = await makeHttp(fetchImpl)
      .request({ method: 'GET', path: 'r/' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConscriboError);
    // No second request was mocked and net connect is disabled; a followed redirect would fail differently.
    expect((err as ConscriboError).code).toBe('HTTP/NETWORK_ERROR');
  });

  it('non-JSON response gives HTTP/INVALID_RESPONSE without body text', async () => {
    const { pool, fetchImpl } = createMock();
    pool.intercept({ path: `${PREFIX}n/`, method: 'GET' }).reply(200, '<html>SECRET-HTML</html>');
    const err = (await makeHttp(fetchImpl)
      .request({ method: 'GET', path: 'n/' })
      .catch((e: unknown) => e)) as ConscriboError;
    expect(err.code).toBe('HTTP/INVALID_RESPONSE');
    expect(err.message).not.toContain('SECRET-HTML');
  });

  it('error body gives ConscriboError with code, hint and messages', async () => {
    const { pool, fetchImpl } = createMock();
    pool
      .intercept({ path: `${PREFIX}e/`, method: 'GET' })
      .reply(400, errorBody('API/INVALID_ARGUMENTS', 'Bad', 'Fix it'), JSON_HEADERS);
    const err = (await makeHttp(fetchImpl)
      .request({ method: 'GET', path: 'e/' })
      .catch((e: unknown) => e)) as ConscriboError;
    expect(err).toBeInstanceOf(ConscriboError);
    expect(err.code).toBe('API/INVALID_ARGUMENTS');
    expect(err.hint).toBe('Fix it');
    expect(err.httpStatus).toBe(400);
    expect(err.messages).toHaveLength(1);
  });

  it('treats errors in a 200 body as errors', async () => {
    const { pool, fetchImpl } = createMock();
    pool
      .intercept({ path: `${PREFIX}e/`, method: 'GET' })
      .reply(200, errorBody('AUTH/FORBIDDEN'), JSON_HEADERS);
    await expect(makeHttp(fetchImpl).request({ method: 'GET', path: 'e/' })).rejects.toMatchObject({
      code: 'AUTH/FORBIDDEN',
    });
  });

  it('times out', async () => {
    const { pool, fetchImpl } = createMock();
    pool
      .intercept({ path: `${PREFIX}slow/`, method: 'GET' })
      .reply(200, '{}', JSON_HEADERS)
      .delay(500);
    const err = (await makeHttp(fetchImpl, { timeoutMs: 30 })
      .request({ method: 'GET', path: 'slow/' })
      .catch((e: unknown) => e)) as ConscriboError;
    expect(err.code).toBe('HTTP/TIMEOUT');
  });
});

describe('encodeQuery', () => {
  it('keeps list commas literal but encodes commas inside values', () => {
    expect(encodeQuery({ ids: [1, 2, 3], refs: ['a,b', 'c d'], x: undefined, ok: true })).toBe(
      'ids=1,2,3&refs=a%2Cb,c%20d&ok=true',
    );
  });
});
