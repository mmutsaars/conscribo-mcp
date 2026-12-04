import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { MAX_FETCH_ALL, fetchAllPages, isoDate } from '../../src/tools/common.js';
import { EVENT_READ_TOOLS } from '../../src/tools/events.js';
import { FINANCIAL_READ_TOOLS } from '../../src/tools/financial.js';
import { executeTool } from '../../src/tools/registry.js';
import { SESSION_TOOLS } from '../../src/tools/session.js';
import type { ToolContext, ToolDefinition } from '../../src/tools/types.js';
import {
  PASSWORD,
  SESSION_ID,
  apiError,
  loginOk,
  scriptedServer,
  silentLogger,
  type Recorded,
} from '../helpers.js';

let passwordFile: string;
beforeEach(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'conscribo-read-'));
  passwordFile = path.join(dir, 'password');
  await writeFile(passwordFile, `${PASSWORD}\n`, { mode: 0o600 });
});

const tool = (list: readonly ToolDefinition[], name: string): ToolDefinition => {
  const t = list.find((x) => x.name === name);
  if (!t) throw new Error(name);
  return t;
};
const ALL = [...SESSION_TOOLS, ...FINANCIAL_READ_TOOLS, ...EVENT_READ_TOOLS];

type Handler = (r: Recorded, apiCalls: Recorded[]) => { status: number; body: unknown };

function setup(handler: Handler) {
  const srv = scriptedServer((r, all) =>
    r.path === 'sessions/' && r.method === 'POST'
      ? loginOk()
      : handler(
          r,
          all.filter((x) => !(x.path === 'sessions/' && x.method === 'POST')),
        ),
  );
  const app = createApp({
    env: {
      CONSCRIBO_ACCOUNT: 'testvereniging',
      CONSCRIBO_USERNAME: 'api',
      CONSCRIBO_PASSWORD_FILE: passwordFile,
    },
    fetchImpl: srv.fetchImpl,
    logger: silentLogger,
  });
  const ctx: ToolContext = {
    client: app.client,
    config: app.config,
    logger: silentLogger,
    today: () => '2026-12-04',
  };
  const api = () => srv.requests.filter((r) => !(r.path === 'sessions/' && r.method === 'POST'));
  const run = async (name: string, args: unknown) => {
    const t = tool(ALL, name);
    const parsed = t.inputSchema.parse(args);
    return executeTool(t, parsed, ctx);
  };
  return { srv, api, run };
}

const ok = (body: Record<string, unknown>) => ({ status: 200, body: { ...body, status: 200 } });
const textOf = (res: { content: { type: string; text?: string }[] }, i = 0) =>
  res.content[i]?.text ?? '';
const json = (res: { content: { type: string; text?: string }[] }) =>
  JSON.parse(textOf(res)) as Record<string, unknown> & {
    messages: { warning: unknown[] };
    invoices: Record<string, unknown>[];
  };

describe('tools without a mock of their own', () => {
  it('session_info: GET sessions/ with session header', async () => {
    const { api, run } = setup(() => ok({ userDisplayName: 'Jan Testpersoon', secsToLogout: 900 }));
    const res = await run('conscribo_session_info', {});
    expect(res.isError).toBeUndefined();
    expect(api()).toHaveLength(1);
    expect(api()[0]).toMatchObject({ method: 'GET', path: 'sessions/', sessionId: SESSION_ID });
    expect(json(res).secsToLogout).toBe(900);
  });

  it('list_events: GET events/ with query as in the spec', async () => {
    const { api, run } = setup(() => ok({ activities: [{ shortcode: 'a1b2c3' }] }));
    const res = await run('conscribo_list_events', {
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      reservationOpen: 1,
    });
    expect(api()[0]).toMatchObject({
      method: 'GET',
      path: 'events/?startDate=2026-01-01&endDate=2026-12-31&reservationOpen=1',
      sessionId: SESSION_ID,
    });
    expect(json(res).activities).toEqual([{ shortcode: 'a1b2c3' }]);
  });

  it('list_events: no query without arguments; rejects bad input', async () => {
    const { api, run } = setup(() => ok({ activities: [] }));
    await run('conscribo_list_events', {});
    expect(api()[0]?.path).toBe('events/');
    const schema = tool(ALL, 'conscribo_list_events').inputSchema;
    expect(schema.safeParse({ reservationOpen: 2 }).success).toBe(false);
    expect(schema.safeParse({ startDate: '2026-13-01' }).success).toBe(false);
  });
});

describe('accounts and vat codes', () => {
  it.each([
    ['conscribo_list_accounts', 'financial/accounts/', 'accounts'],
    ['conscribo_list_vat_codes', 'financial/vatcodes/', 'vatCodes'],
  ])('%s defaults date to today and passes an explicit date', async (name, p, key) => {
    const { api, run } = setup(() => ok({ [key]: [{ x: 1 }] }));
    const res = await run(name, {});
    await run(name, { date: '2026-06-30' });
    expect(api()[0]).toMatchObject({
      method: 'GET',
      path: `${p}?date=2026-12-04`,
      sessionId: SESSION_ID,
    });
    expect(api()[1]?.path).toBe(`${p}?date=2026-06-30`);
    expect(json(res)[key]).toEqual([{ x: 1 }]);
  });

  it('rejects invalid dates', () => {
    for (const name of ['conscribo_list_accounts', 'conscribo_list_vat_codes']) {
      const schema = tool(ALL, name).inputSchema;
      expect(schema.safeParse({ date: '2026-02-30' }).success).toBe(false);
      expect(schema.safeParse({ date: '04-12-2026' }).success).toBe(false);
      expect(schema.safeParse({ date: '2026-02-28' }).success).toBe(true);
    }
    expect(isoDate.safeParse('2024-02-29').success).toBe(true);
    expect(isoDate.safeParse('2026-02-29').success).toBe(false);
  });
});

describe('get_transactions', () => {
  it('sends ids comma-separated', async () => {
    const { api, run } = setup(() =>
      ok({ nrTransactions: 2, transactions: [{ transactionId: 1 }] }),
    );
    const res = await run('conscribo_get_transactions', { ids: [1, 2, 3] });
    expect(api()[0]).toMatchObject({ method: 'GET', sessionId: SESSION_ID });
    expect(decodeURIComponent(api()[0]?.path ?? '')).toBe('financial/transactions/?ids=1,2,3');
    expect(json(res).transactions).toHaveLength(1);
  });

  it('turns a transactions object keyed by id into an array', async () => {
    const { run } = setup(() =>
      ok({ transactions: { '7': { transactionId: 7 }, '9': { transactionId: 9 } } }),
    );
    const out = json(await run('conscribo_get_transactions', { ids: [7, 9] }));
    expect(out.transactions).toEqual([{ transactionId: 7 }, { transactionId: 9 }]);
  });

  it('validates ids', () => {
    const schema = tool(ALL, 'conscribo_get_transactions').inputSchema;
    expect(schema.safeParse({ ids: [] }).success).toBe(false);
    expect(schema.safeParse({ ids: [0] }).success).toBe(false);
    expect(schema.safeParse({ ids: [1.5] }).success).toBe(false);
    expect(schema.safeParse({ ids: Array.from({ length: 101 }, (_, i) => i + 1) }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ids: Array.from({ length: 100 }, (_, i) => i + 1) }).success).toBe(
      true,
    );
  });
});

const fakeTx = (n: number) => ({ transactionId: n, transactionNr: `T${String(n)}` });
const txPage = (total: number) => (r: Recorded) => {
  const b = r.body as { limit: number; offset: number };
  const count = Math.max(0, Math.min(b.limit, total - b.offset));
  return ok({
    nrTransactions: total,
    transactions: Array.from({ length: count }, (_, i) => fakeTx(b.offset + i)),
  });
};

describe('filter_transactions', () => {
  it('single page: body has filters plus limit/offset outside; only given fields', async () => {
    const { api, run } = setup(txPage(5));
    const res = await run('conscribo_filter_transactions', {
      dateStart: '2026-11-01',
      dateEnd: '2026-11-30',
      accounts: ['1000'],
      settled: 1,
      offset: 2,
      limit: 3,
    });
    expect(api()).toHaveLength(1);
    expect(api()[0]).toMatchObject({
      method: 'POST',
      path: 'financial/transactions/filters/',
      sessionId: SESSION_ID,
      body: {
        filters: { dateStart: '2026-11-01', dateEnd: '2026-11-30', accounts: ['1000'], settled: 1 },
        limit: 3,
        offset: 2,
      },
    });
    const out = json(res);
    expect(out).toMatchObject({ nrTransactions: 5, returned: 3, offset: 2, limit: 3 });
    expect(out.transactions).toHaveLength(3);
    expect(out).not.toHaveProperty('status');
    expect(out).not.toHaveProperty('messages');
  });

  it('accepts the live API format: string total and an object keyed by id', async () => {
    const { run } = setup(() =>
      ok({
        nrTransactions: '2',
        transactions: {
          '9601': { transactionId: 9601, transactionRows: { a: {}, b: {} } },
          '9602': { transactionId: 9602, transactionRows: { a: {}, b: {} } },
        },
      }),
    );
    const out = json(await run('conscribo_filter_transactions', { fetchAll: true }));
    expect(out).toMatchObject({ nrTransactions: 2, returned: 2, truncated: false });
    expect(out.transactions).toHaveLength(2);
    const page = json(await run('conscribo_filter_transactions', {}));
    expect(page).toMatchObject({ nrTransactions: 2, returned: 2 });
  });

  it('fetchAll pages through object-keyed results with a string total', async () => {
    const { api, run } = setup((r) => {
      const b = r.body as { limit: number; offset: number };
      const count = Math.max(0, Math.min(b.limit, 150 - b.offset));
      const entries = Array.from({ length: count }, (_, i) => {
        const id = 1000 + b.offset + i;
        return [String(id), fakeTx(id)];
      });
      return ok({ nrTransactions: '150', transactions: Object.fromEntries(entries) });
    });
    const out = json(await run('conscribo_filter_transactions', { fetchAll: true }));
    expect(api()).toHaveLength(2);
    expect(out).toMatchObject({ nrTransactions: 150, returned: 150, truncated: false });
  });

  it('defaults: limit 100, offset 0, empty filters, settled omitted', async () => {
    const { api, run } = setup(txPage(0));
    await run('conscribo_filter_transactions', {});
    expect(api()[0]?.body).toEqual({ filters: {}, limit: 100, offset: 0 });
  });

  it('includes messages only when Conscribo sent warnings or info', async () => {
    const { run } = setup(() => ({
      status: 200,
      body: {
        nrTransactions: 0,
        transactions: [],
        status: 200,
        responseMessages: { error: [], warning: [{ message: 'let op', code: 'W/X' }], info: [] },
      },
    }));
    const out = json(await run('conscribo_filter_transactions', {}));
    expect(out.messages.warning).toHaveLength(1);
  });

  it('fetchAll with 250 results makes 3 requests', async () => {
    const { api, run } = setup(txPage(250));
    const out = json(
      await run('conscribo_filter_transactions', { fetchAll: true, limit: 5, offset: 40 }),
    );
    expect(api().map((r) => (r.body as { offset: number }).offset)).toEqual([0, 100, 200]);
    expect(api().every((r) => (r.body as { limit: number }).limit === 100)).toBe(true);
    expect(out).toMatchObject({ nrTransactions: 250, returned: 250, offset: 0, truncated: false });
    expect(out.transactions).toHaveLength(250);
  });

  it('fetchAll with 5000 results stops at 1000 after exactly 10 requests', async () => {
    const { api, run } = setup(txPage(5000));
    const out = json(await run('conscribo_filter_transactions', { fetchAll: true }));
    expect(api()).toHaveLength(10);
    expect(out).toMatchObject({ nrTransactions: 5000, returned: MAX_FETCH_ALL, truncated: true });
  });

  it('fetchAll stops on an empty page even if total claims more', async () => {
    const { api, run } = setup((r) => {
      const offset = (r.body as { offset: number }).offset;
      return ok({
        nrTransactions: 500,
        transactions: offset === 0 ? Array.from({ length: 100 }, (_, i) => fakeTx(i)) : [],
      });
    });
    const out = json(await run('conscribo_filter_transactions', { fetchAll: true }));
    expect(api()).toHaveLength(2);
    expect(out).toMatchObject({ returned: 100, truncated: true });
  });

  it('fetchAll stops on a short page', async () => {
    const { api, run } = setup(txPage(130));
    const out = json(await run('conscribo_filter_transactions', { fetchAll: true }));
    expect(api()).toHaveLength(2);
    expect(out).toMatchObject({ returned: 130, truncated: false });
  });

  it('rejects dateStart after dateEnd and invalid values', () => {
    const schema = tool(ALL, 'conscribo_filter_transactions').inputSchema;
    expect(schema.safeParse({ dateStart: '2026-12-01', dateEnd: '2026-11-01' }).success).toBe(
      false,
    );
    expect(schema.safeParse({ dateStart: '2026-11-01', dateEnd: '2026-11-01' }).success).toBe(true);
    expect(schema.safeParse({ dateStart: '2026-02-30' }).success).toBe(false);
    expect(schema.safeParse({ limit: 101 }).success).toBe(false);
    expect(schema.safeParse({ limit: 0 }).success).toBe(false);
    expect(schema.safeParse({ offset: -1 }).success).toBe(false);
    expect(schema.safeParse({ settled: 2 }).success).toBe(false);
  });
});

describe('filter_invoices', () => {
  const invoice = (n: number) => ({
    invoiceId: n,
    invoiceNr: `F${String(n)}`,
    relationNr: '12',
    paymentUrl: 'https://pay.example.invalid/abc',
  });

  it('omits settled when not given; privacy filter removes paymentUrl and adds a note', async () => {
    const { api, run } = setup(() => ok({ nrInvoices: 1, invoices: [invoice(1)] }));
    const res = await run('conscribo_filter_invoices', {
      dateStart: '2026-01-01',
      relations: ['12'],
    });
    expect(api()[0]).toMatchObject({
      method: 'POST',
      path: 'financial/invoices/filters/',
      sessionId: SESSION_ID,
      body: { filters: { dateStart: '2026-01-01', relations: ['12'] }, limit: 100, offset: 0 },
    });
    expect(api()[0]?.body).not.toHaveProperty('filters.settled');
    const out = json(res);
    expect(out).toMatchObject({ nrInvoices: 1, returned: 1, offset: 0, limit: 100 });
    expect(textOf(res)).not.toContain('example.invalid');
    expect(out.invoices[0]).not.toHaveProperty('paymentUrl');
    expect(textOf(res, 1)).toContain('paymentUrl');
    expect(textOf(res, 1)).toContain('Privacyfilter');
  });

  it('passes settled 1 and invoiceIds/invoiceNrs', async () => {
    const { api, run } = setup(() => ok({ nrInvoices: 0, invoices: [] }));
    await run('conscribo_filter_invoices', { settled: 1, invoiceNrs: ['F1'], invoiceIds: [4] });
    expect(api()[0]?.body).toEqual({
      filters: { settled: 1, invoiceNrs: ['F1'], invoiceIds: [4] },
      limit: 100,
      offset: 0,
    });
  });

  it('fetchAll pages with nrInvoices/invoices', async () => {
    const { api, run } = setup((r) => {
      const b = r.body as { limit: number; offset: number };
      const count = Math.max(0, Math.min(b.limit, 150 - b.offset));
      return ok({
        nrInvoices: 150,
        invoices: Array.from({ length: count }, (_, i) => invoice(b.offset + i)),
      });
    });
    const out = json(await run('conscribo_filter_invoices', { fetchAll: true }));
    expect(api()).toHaveLength(2);
    expect(out).toMatchObject({ nrInvoices: 150, returned: 150, truncated: false });
    expect(out.invoices).toHaveLength(150);
  });

  it('mentions the privacy filter and the settled default in its description', () => {
    const t = tool(ALL, 'conscribo_filter_invoices');
    expect(t.description).toContain('privacyfilter');
    expect(t.description).toContain('ALLEEN openstaande');
  });

  it('rejects dateStart after dateEnd', () => {
    const schema = tool(ALL, 'conscribo_filter_invoices').inputSchema;
    expect(schema.safeParse({ dateStart: '2026-12-01', dateEnd: '2026-11-01' }).success).toBe(
      false,
    );
  });
});

describe('errors', () => {
  it.each(['FIN_ACCOUNT/NOT_FOUND', 'API/INVALID_ARGUMENTS', 'AUTH/FORBIDDEN'])(
    'maps %s to isError with the code in the text',
    async (code) => {
      const { run } = setup(() => apiError(code));
      for (const [name, args] of [
        ['conscribo_list_accounts', {}],
        ['conscribo_filter_transactions', {}],
        ['conscribo_filter_invoices', {}],
        ['conscribo_list_events', {}],
      ] as const) {
        const res = await run(name, args);
        expect(res.isError).toBe(true);
        expect(textOf(res)).toContain(code);
      }
    },
  );
});

describe('fetchAllPages', () => {
  it('respects a custom max and pageSize', async () => {
    const calls: [number, number][] = [];
    const r = await fetchAllPages({
      max: 25,
      pageSize: 10,
      fetchPage: (offset, limit) => {
        calls.push([offset, limit]);
        return Promise.resolve({ total: 100, items: Array.from({ length: limit }, () => 0) });
      },
    });
    expect(calls).toEqual([
      [0, 10],
      [10, 10],
      [20, 10],
    ]);
    expect(r).toMatchObject({ total: 100, truncated: true });
    expect(r.items).toHaveLength(25);
  });
});
