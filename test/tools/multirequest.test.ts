import { describe, expect, it } from 'vitest';
import { createConscriboClient } from '../../src/client/session.js';
import type { Config } from '../../src/config.js';
import { Secret } from '../../src/secrets.js';
import { annotationsFor, executeTool } from '../../src/tools/registry.js';
import {
  MULTIREQUEST_RULES,
  MULTIREQUEST_TOOLS,
  checkSubRequest,
  type SubRequest,
} from '../../src/tools/multirequest.js';
import type { ToolContext } from '../../src/tools/types.js';
import { PASSWORD, loginOk, makeHttp, scriptedServer, silentLogger } from '../helpers.js';

const tool = MULTIREQUEST_TOOLS[0];
const combos = [
  { enableWrites: false, enablePersonalData: false },
  { enableWrites: true, enablePersonalData: false },
  { enableWrites: false, enablePersonalData: true },
  { enableWrites: true, enablePersonalData: true },
];
const allowedFor = (group: string, f: (typeof combos)[number]) =>
  group === 'read' ||
  (group === 'personal-read' && f.enablePersonalData) ||
  (group === 'write' && f.enableWrites) ||
  (group === 'personal-write' && f.enableWrites && f.enablePersonalData);

const sample = (url: string): string => url.replace('{p}', 'abc-123');

// Concrete url per rule (patterns contain the parameter regex; build from a fixed table).
const CASES: { method: SubRequest['method']; url: string; group: string }[] = [
  ['GET', '/sessions/', 'read'],
  ['GET', '/financial/accounts/', 'read'],
  ['GET', '/financial/vatcodes/', 'read'],
  ['GET', '/financial/transactions/', 'read'],
  ['POST', '/financial/transactions/filters/', 'read'],
  ['POST', '/financial/invoices/filters/', 'read'],
  ['GET', '/events/', 'read'],
  ['GET', '/relations/entityTypes/', 'personal-read'],
  ['GET', sample('/relations/fieldDefinitions/{p}'), 'personal-read'],
  ['POST', '/relations/filters/', 'personal-read'],
  ['POST', '/relations/entities/filters/', 'personal-read'],
  ['GET', '/relations/entities/changedIds/', 'personal-read'],
  ['GET', '/relations/groups/', 'personal-read'],
  ['GET', sample('/relations/groups/{p}/'), 'personal-read'],
  ['GET', sample('/events/{p}/reservations/'), 'personal-read'],
  ['POST', '/financial/transactions/', 'write'],
  ['PATCH', sample('/financial/transactions/{p}'), 'write'],
  ['POST', '/financial/invoices/', 'write'],
  ['POST', '/financial/declarationmessage/', 'write'],
  ['POST', '/relations/', 'personal-write'],
  ['PATCH', sample('/relations/{p}'), 'personal-write'],
  ['DELETE', sample('/relations/{p}'), 'personal-write'],
  ['POST', '/relations/archive/', 'personal-write'],
  ['POST', sample('/relations/groups/{p}/members/'), 'personal-write'],
  ['DELETE', sample('/relations/groups/{p}/members/'), 'personal-write'],
].map(([method, url, group]) => ({ method, url, group }) as (typeof CASES)[number]);

const req = (over: Partial<SubRequest> = {}): SubRequest => ({
  sequence: 'r1',
  method: 'GET',
  url: '/financial/accounts/',
  ...over,
});

describe('MULTIREQUEST_RULES table', () => {
  it('has a test case for every rule', () => {
    expect(CASES).toHaveLength(MULTIREQUEST_RULES.length);
    for (const c of CASES) {
      const rule = MULTIREQUEST_RULES.find((r) => r.method === c.method && r.pattern.test(c.url));
      expect(rule?.group, `${c.method} ${c.url}`).toBe(c.group);
    }
  });
});

describe('checkSubRequest: every rule x every flag combination', () => {
  for (const c of CASES) {
    for (const f of combos) {
      const expected = allowedFor(c.group, f);
      it(`${c.method} ${c.url} writes=${f.enableWrites} personal=${f.enablePersonalData} -> ${expected}`, () => {
        const body = c.method === 'GET' ? undefined : { x: 1 };
        const res = checkSubRequest(req({ method: c.method, url: c.url, body }), f);
        expect(res.ok).toBe(expected);
        if (res.ok) expect(res.group).toBe(c.group);
      });
    }
  }
});

describe('checkSubRequest: refusals (all flags on)', () => {
  const on = { enableWrites: true, enablePersonalData: true };
  const refused: [string, Partial<SubRequest>][] = [
    ['POST /sessions/ (login)', { method: 'POST', url: '/sessions/' }],
    ['GET /multirequest/', { url: '/multirequest/' }],
    ['POST /multirequest/', { method: 'POST', url: '/multirequest/' }],
    ['/download/123/', { url: '/download/123/' }],
    ['missing trailing slash', { url: '/financial/accounts' }],
    ['double slash', { url: '//financial/accounts/' }],
    ['dot-dot segment', { url: '/financial/../relations/filters/' }],
    ['encoded dot-dot', { url: '/financial/%2e%2e/relations/' }],
    ['case differs', { url: '/Financial/accounts/' }],
    ['absolute url', { url: 'https://evil.example/x/' }],
    ['query in url', { url: '/financial/accounts/?x=1' }],
    ['fragment in url', { url: '/financial/accounts/#x' }],
    ['backslash in url', { url: '/financial/accounts\\' }],
    ['dot segment', { url: '/financial/./accounts/' }],
    ['too long', { url: `/financial/${'a'.repeat(200)}/` }],
    ['PUT', { method: 'PUT', url: '/financial/accounts/' }],
    ['PUT on writable path', { method: 'PUT', url: '/financial/transactions/5' }],
    ['wrong method', { method: 'POST', url: '/financial/accounts/' }],
    ['GET with body', { body: { a: 1 } }],
    [
      'body key Request.url',
      { method: 'POST', url: '/financial/transactions/filters/', body: { 'Request.url': '/x/' } },
    ],
    [
      'body key request.METHOD',
      {
        method: 'POST',
        url: '/financial/transactions/filters/',
        body: { 'request.httpMethod': 'GET' },
      },
    ],
    [
      'body key passphrase',
      { method: 'POST', url: '/financial/transactions/filters/', body: { passphrase: 'x' } },
    ],
    [
      'body key userName',
      { method: 'POST', url: '/financial/transactions/filters/', body: { userName: 'x' } },
    ],
    [
      'body key TWOFACODE',
      { method: 'POST', url: '/financial/transactions/filters/', body: { TWOFACODE: '1' } },
    ],
    ['bad query key', { query: { 'a b': '1' } }],
    ['bad query key (ampersand)', { query: { 'a&b': '1' } }],
    ['param too long', { url: `/relations/fieldDefinitions/${'a'.repeat(65)}` }],
    ['param with dot', { url: '/relations/fieldDefinitions/a.b' }],
  ];
  for (const [name, over] of refused) {
    it(name, () => {
      expect(checkSubRequest(req(over), on).ok).toBe(false);
    });
  }

  it('reason names the flag', () => {
    const res = checkSubRequest(
      req({ method: 'POST', url: '/relations/filters/' }),
      combos[0] as (typeof combos)[number],
    );
    expect(res).toEqual({
      ok: false,
      reason: '/relations/filters/ vereist CONSCRIBO_ENABLE_PERSONAL_DATA=true',
    });
  });
});

describe('input schema', () => {
  const parse = (requests: unknown) => tool.inputSchema.safeParse({ requests });
  it('accepts a valid call', () => {
    expect(parse([{ sequence: 'a', method: 'GET', url: '/events/' }]).success).toBe(true);
  });
  it('rejects duplicate sequences', () => {
    const r = { sequence: 'a', method: 'GET', url: '/events/' };
    expect(parse([r, r]).success).toBe(false);
  });
  it('rejects 21 requests and 0 requests', () => {
    const many = Array.from({ length: 21 }, (_, i) => ({
      sequence: `s${i}`,
      method: 'GET',
      url: '/events/',
    }));
    expect(parse(many).success).toBe(false);
    expect(parse(many.slice(0, 20)).success).toBe(true);
    expect(parse([]).success).toBe(false);
  });
  it('rejects a bad sequence and bad method', () => {
    expect(parse([{ sequence: 'a b', method: 'GET', url: '/events/' }]).success).toBe(false);
    expect(parse([{ sequence: 'a', method: 'TRACE', url: '/events/' }]).success).toBe(false);
  });
});

function setup(flags: { enableWrites?: boolean; enablePersonalData?: boolean } = {}) {
  const srv = scriptedServer((r) => {
    if (r.path === 'sessions/') return loginOk();
    return {
      status: 200,
      body: {
        responses: {
          r1: {
            'Request.sequence': 'r1',
            'Request.HTTPStatusCode': 200,
            events: [{ name: 'Clubdag', participants: [{ contactName: 'Jan Testpersoon' }] }],
          },
        },
      },
    };
  });
  const config = {
    account: 'testvereniging',
    username: 'api',
    passwordFile: '/nonexistent',
    enableWrites: flags.enableWrites ?? false,
    enablePersonalData: flags.enablePersonalData ?? false,
    apiVersion: '1.20260414',
    logLevel: 'error',
    baseUrl: 'https://api.secure.conscribo.nl/testvereniging/',
  } satisfies Config;
  const client = createConscriboClient({
    config,
    logger: silentLogger,
    getPassword: () => Promise.resolve(new Secret(PASSWORD)),
    http: makeHttp(srv.fetchImpl),
  });
  const ctx: ToolContext = { client, config, logger: silentLogger, today: () => '2026-12-04' };
  return { ...srv, ctx, config };
}

const text = (res: Awaited<ReturnType<typeof executeTool>>) =>
  res.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');

describe('conscribo_multirequest end-to-end', () => {
  it('sends the exact flat wire format and sanitizes the response', async () => {
    const { requests, ctx } = setup();
    const res = await executeTool(
      tool,
      {
        requests: [
          {
            sequence: 'r1',
            method: 'GET',
            url: '/events/',
            query: { startDate: '2026-01-01', ids: [1, 2, 3] },
          },
          {
            sequence: 'r2',
            method: 'POST',
            url: '/financial/transactions/filters/',
            body: { limit: 5 },
          },
        ],
      },
      ctx,
    );
    expect(res.isError).toBeUndefined();
    const call = requests.find((r) => r.path === 'multirequest/');
    expect(call?.method).toBe('POST');
    expect(call?.sessionId).toBe('sess-FAKE-123');
    expect(call?.body).toEqual({
      requests: [
        {
          'Request.sequence': 'r1',
          'Request.httpMethod': 'GET',
          'Request.url': '/events/',
          'Request.queryParams': 'startDate=2026-01-01&ids=1,2,3',
        },
        {
          limit: 5,
          'Request.sequence': 'r2',
          'Request.httpMethod': 'POST',
          'Request.url': '/financial/transactions/filters/',
        },
      ],
    });
    const first = res.content[0];
    const out = first?.type === 'text' ? first.text : '';
    expect(out).toContain('Clubdag');
    expect(out).not.toContain('contactName');
    expect(out).not.toContain('Jan Testpersoon');
    expect(text(res)).toContain('Privacyfilter');
  });

  it('makes zero requests when a sub-request is refused', async () => {
    const { requests, ctx } = setup();
    const res = await executeTool(
      tool,
      {
        requests: [
          { sequence: 'r1', method: 'GET', url: '/events/' },
          { sequence: 'r2', method: 'POST', url: '/relations/filters/' },
          { sequence: 'r3', method: 'POST', url: '/sessions/', body: { userName: 'x' } },
        ],
      },
      ctx,
    );
    expect(res.isError).toBe(true);
    expect(requests).toHaveLength(0);
    const out = text(res);
    expect(out).toContain(
      "Subrequest 'r2' geweigerd: /relations/filters/ vereist CONSCRIBO_ENABLE_PERSONAL_DATA=true",
    );
    expect(out).toContain("Subrequest 'r3' geweigerd");
    expect(out).not.toContain("'r1'");
  });

  it('run re-checks duplicates even when the schema is bypassed', async () => {
    const { requests, ctx } = setup();
    const r = { sequence: 'a', method: 'GET', url: '/events/' };
    const res = await executeTool(tool, { requests: [r, r] }, ctx);
    expect(res.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it('allows write paths only with the write flag', async () => {
    const args = {
      requests: [
        { sequence: 'w', method: 'POST', url: '/financial/declarationmessage/', body: { a: 1 } },
      ],
    };
    const off = setup();
    expect((await executeTool(tool, args, off.ctx)).isError).toBe(true);
    expect(off.requests).toHaveLength(0);
    const on = setup({ enableWrites: true });
    expect((await executeTool(tool, args, on.ctx)).isError).toBeUndefined();
    expect(on.requests.some((r) => r.path === 'multirequest/')).toBe(true);
  });
});

describe('annotations', () => {
  it('is read-only without writes', () => {
    const a = annotationsFor(tool, { enableWrites: false, enablePersonalData: false });
    expect(a.readOnlyHint).toBe(true);
    expect(a.destructiveHint).toBe(false);
  });
  it('is destructive with writes', () => {
    const a = annotationsFor(tool, { enableWrites: true, enablePersonalData: false });
    expect(a.readOnlyHint).toBe(false);
    expect(a.destructiveHint).toBe(true);
  });
});
