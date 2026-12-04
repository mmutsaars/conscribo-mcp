import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { annotationsFor, executeTool } from '../../src/tools/registry.js';
import type { ToolContext, ToolDefinition } from '../../src/tools/types.js';
import { FINANCIAL_WRITE_TOOLS, RELATION_WRITE_TOOLS } from '../../src/tools/writes.js';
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
  const dir = await mkdtemp(path.join(tmpdir(), 'conscribo-write-'));
  passwordFile = path.join(dir, 'password');
  await writeFile(passwordFile, `${PASSWORD}\n`, { mode: 0o600 });
});

const ALL = [...FINANCIAL_WRITE_TOOLS, ...RELATION_WRITE_TOOLS];
const tool = (name: string): ToolDefinition => {
  const t = ALL.find((x) => x.name === name);
  if (!t) throw new Error(name);
  return t;
};

function setup(reply: () => { status: number; body: unknown } = () => ok({})) {
  const srv = scriptedServer((r) =>
    r.path === 'sessions/' && r.method === 'POST' ? loginOk() : reply(),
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
  const api = (): Recorded[] =>
    srv.requests.filter((r) => !(r.path === 'sessions/' && r.method === 'POST'));
  const run = (name: string, args: unknown) => {
    const t = tool(name);
    return executeTool(t, t.inputSchema.parse(args), ctx);
  };
  return { api, run };
}

const ok = (body: Record<string, unknown>) => ({ status: 200, body: { ...body, status: 200 } });
const valid = (name: string, args: unknown) => tool(name).inputSchema.safeParse(args).success;

const ROWS = [
  { accountNr: '4000', amount: 8.26, side: 'debet', vatCode: 'H', vatAmount: 1.74 },
  { accountNr: '1200', amount: 10, side: 'credit', reference: 'REF-1' },
];

describe('financial write tools', () => {
  it('create_transaction: POST with exact body', async () => {
    const { api, run } = setup(() => ok({ transactionId: 1234, transactionNr: '2026-1' }));
    const res = await run('conscribo_create_transaction', {
      date: '2026-12-04',
      transactionNr: '2026-1',
      transactionRows: ROWS,
    });
    expect(res.isError).toBeUndefined();
    expect(api()).toHaveLength(1);
    expect(api()[0]).toEqual({
      method: 'POST',
      path: 'financial/transactions/',
      sessionId: SESSION_ID,
      body: { date: '2026-12-04', transactionNr: '2026-1', transactionRows: ROWS },
    });
  });

  it('create_transaction: validation', () => {
    const n = 'conscribo_create_transaction';
    const base = { date: '2026-12-04', transactionRows: ROWS };
    expect(valid(n, base)).toBe(true);
    expect(valid(n, { transactionRows: ROWS })).toBe(false);
    expect(valid(n, { date: '2026-12-04' })).toBe(false);
    expect(valid(n, { ...base, date: '2026-02-30' })).toBe(false);
    expect(valid(n, { ...base, transactionRows: [ROWS[0]] })).toBe(false);
    expect(valid(n, { ...base, transactionRows: [ROWS[0], { ...ROWS[1], side: 'debit' }] })).toBe(
      false,
    );
    expect(valid(n, { ...base, transactionRows: [ROWS[0], { ...ROWS[1], extra: 1 }] })).toBe(false);
    expect(valid(n, { ...base, passPhrase: 'x' })).toBe(false);
    expect(valid(n, { ...base, transactionNr: 'x'.repeat(31) })).toBe(false);
  });

  it('update_transaction: PATCH with id in the path and full body', async () => {
    const { api, run } = setup(() => ok({ transactionId: 1234 }));
    await run('conscribo_update_transaction', {
      transactionId: 1234,
      date: '2026-12-04',
      transactionRows: ROWS,
    });
    expect(api()[0]).toEqual({
      method: 'PATCH',
      path: 'financial/transactions/1234',
      sessionId: SESSION_ID,
      body: { date: '2026-12-04', transactionRows: ROWS },
    });
    const t = tool('conscribo_update_transaction');
    expect(t.description).toContain('DESTRUCTIEF');
    expect(t.description).toContain('VERWIJDERD');
  });

  it('update_transaction: validation', () => {
    const n = 'conscribo_update_transaction';
    const base = { date: '2026-12-04', transactionRows: ROWS };
    expect(valid(n, { ...base, transactionId: 1 })).toBe(true);
    expect(valid(n, base)).toBe(false);
    expect(valid(n, { ...base, transactionId: '../x' })).toBe(false);
    expect(valid(n, { ...base, transactionId: 0 })).toBe(false);
    expect(valid(n, { ...base, transactionId: 1.5 })).toBe(false);
  });

  it('create_invoice: POST with product and free rows', async () => {
    const { api, run } = setup(() => ok({ invoiceId: 1, invoiceNr: 'F-1' }));
    const rows = [
      { productCode: 'contributie', quantity: 1 },
      { accountNr: '8000', quantity: 2, description: 'Papier', amountExclVat: 5, vatCode: 'H' },
    ];
    await run('conscribo_create_invoice', {
      invoiceDate: '2026-12-04',
      relationNr: 'R-100',
      invoiceExpiryDate: '2026-12-31',
      createPaymentPage: false,
      invoiceRows: rows,
    });
    expect(api()[0]).toEqual({
      method: 'POST',
      path: 'financial/invoices/',
      sessionId: SESSION_ID,
      body: {
        invoiceDate: '2026-12-04',
        relationNr: 'R-100',
        invoiceExpiryDate: '2026-12-31',
        createPaymentPage: false,
        invoiceRows: rows,
      },
    });
  });

  it('create_invoice: validation', () => {
    const n = 'conscribo_create_invoice';
    const row = { productCode: 'contributie', quantity: 1 };
    const base = { invoiceDate: '2026-12-04', invoiceRows: [row] };
    expect(valid(n, base)).toBe(true);
    expect(valid(n, { invoiceRows: [row] })).toBe(false);
    expect(valid(n, { invoiceDate: '2026-12-04', invoiceRows: [] })).toBe(false);
    expect(valid(n, { ...base, invoiceRows: [{ quantity: 1 }] })).toBe(false);
    // free row without description / amountExclVat
    expect(valid(n, { ...base, invoiceRows: [{ accountNr: '8000', quantity: 1 }] })).toBe(false);
    expect(valid(n, { ...base, invoiceExpiryDate: '2026-12-03' })).toBe(false);
    expect(valid(n, { ...base, relationNr: '../x' })).toBe(false);
    expect(valid(n, { ...base, userName: 'api' })).toBe(false);
  });

  const DECL = {
    attachment: { contents: 'SGVsbG8=', fileName: 'bon.pdf' },
    amount: 1250,
    remarks: 'Papier',
    accountNr: '4000',
    relationCode: 'R-100',
    bankAccount: { iban: 'NL00TEST0000000000', name: 'Jan Testpersoon' },
  };

  it('post_declaration: POST with cents, base64 and iban', async () => {
    const { api, run } = setup(() => ok({}));
    const res = await run('conscribo_post_declaration', DECL);
    expect(res.isError).toBeUndefined();
    expect(api()[0]).toEqual({
      method: 'POST',
      path: 'financial/declarationmessage/',
      sessionId: SESSION_ID,
      body: DECL,
    });
    expect(tool('conscribo_post_declaration').description).toContain('CENTEN');
  });

  it('post_declaration: validation', () => {
    const n = 'conscribo_post_declaration';
    expect(valid(n, DECL)).toBe(true);
    expect(valid(n, { attachment: DECL.attachment })).toBe(true);
    expect(valid(n, { ...DECL, amount: -5 })).toBe(false);
    expect(valid(n, { ...DECL, amount: 0 })).toBe(false);
    expect(valid(n, { ...DECL, amount: 12.5 })).toBe(false);
    expect(valid(n, { amount: 100 })).toBe(false);
    expect(valid(n, { attachment: { contents: 'not base64!', fileName: 'a.pdf' } })).toBe(false);
    expect(valid(n, { attachment: { contents: 'SGVsbG8=', fileName: '../a.pdf' } })).toBe(false);
    expect(valid(n, { attachment: { contents: 'SGVsbG8=' } })).toBe(false);
    expect(valid(n, { ...DECL, bankAccount: { iban: 'nl 00' } })).toBe(false);
    expect(
      valid(n, { ...DECL, bankAccount: { iban: 'NL00TEST0000000000', name: 'x'.repeat(33) } }),
    ).toBe(false);
    expect(valid(n, { ...DECL, passPhrase: 'x' })).toBe(false);
  });

  it('surfaces a Conscribo error as a tool error', async () => {
    const { run } = setup(() => apiError('ACCOUNTING_PERIOD/READONLY', 'closed'));
    const res = await run('conscribo_create_transaction', {
      date: '2020-01-01',
      transactionRows: ROWS,
    });
    expect(res.isError).toBe(true);
  });
});

describe('relation write tools', () => {
  const FIELDS = {
    code: 'R-100',
    naam: 'Testpersoon',
    email_x: 'jan@example.invalid',
    leeftijd: 42,
  };

  it('create_relation: POST /relations/', async () => {
    const { api, run } = setup(() => ok({ code: 'R-100' }));
    await run('conscribo_create_relation', { entityType: 'persoon', fields: FIELDS });
    expect(api()[0]).toEqual({
      method: 'POST',
      path: 'relations/',
      sessionId: SESSION_ID,
      body: { entityType: 'persoon', fields: FIELDS },
    });
  });

  it('create_relation: validation', () => {
    const n = 'conscribo_create_relation';
    expect(valid(n, { entityType: 'persoon', fields: FIELDS })).toBe(true);
    expect(valid(n, { entityType: 'persoon', fields: { code: 'R-1' } })).toBe(false);
    expect(valid(n, { entityType: 'persoon', fields: { naam: 'x' } })).toBe(false);
    expect(valid(n, { fields: FIELDS })).toBe(false);
    expect(valid(n, { entityType: '../x', fields: FIELDS })).toBe(false);
    for (const key of ['userName', 'passPhrase', 'twoFaCode', 'bad key', 'a-b']) {
      expect(valid(n, { entityType: 'persoon', fields: { ...FIELDS, [key]: 'x' } })).toBe(false);
    }
    // zod silently drops an own `__proto__` key; it must never reach the body.
    const parsed = tool(n).inputSchema.parse({
      entityType: 'persoon',
      fields: { ...FIELDS, ['__proto__']: 'x' },
    }) as { fields: object };
    expect(Object.keys(parsed.fields)).not.toContain('__proto__');
    expect(valid(n, { entityType: 'persoon', fields: { ...FIELDS, nested: { a: 1 } } })).toBe(
      false,
    );
    expect(valid(n, { entityType: 'persoon', fields: FIELDS, passPhrase: 'x' })).toBe(false);
  });

  it('update_relation: PATCH with relationNr in the path', async () => {
    const { api, run } = setup(() => ok({ code: 'R-100' }));
    await run('conscribo_update_relation', {
      relationNr: 'R-100',
      fields: { code: 'R-100', naam: 'Nieuwe Naam' },
    });
    expect(api()[0]).toEqual({
      method: 'PATCH',
      path: 'relations/R-100',
      sessionId: SESSION_ID,
      body: { fields: { code: 'R-100', naam: 'Nieuwe Naam' } },
    });
    await run('conscribo_update_relation', {
      relationNr: 'R-100',
      keyFieldName: 'email_x',
      fields: { email_x: 'jan@example.invalid', naam: 'X' },
    });
    expect(api()[1]?.body).toEqual({
      keyFieldName: 'email_x',
      fields: { email_x: 'jan@example.invalid', naam: 'X' },
    });
  });

  it('update_relation: validation', () => {
    const n = 'conscribo_update_relation';
    expect(valid(n, { relationNr: 'R-1', fields: { code: 'R-1' } })).toBe(true);
    expect(valid(n, { relationNr: 'R-1', fields: { naam: 'x' } })).toBe(false);
    expect(valid(n, { relationNr: 'R-1', keyFieldName: 'email_x', fields: { code: 'R-1' } })).toBe(
      false,
    );
    expect(valid(n, { relationNr: '../x', fields: { code: 'R-1' } })).toBe(false);
    expect(valid(n, { relationNr: 'a/b', fields: { code: 'R-1' } })).toBe(false);
    expect(valid(n, { relationNr: 'R-1', fields: { code: 'R-1', passPhrase: 'x' } })).toBe(false);
  });

  it('delete_relation: DELETE with no body', async () => {
    const { api, run } = setup(() => ok({}));
    await run('conscribo_delete_relation', { relationNr: 'R-100' });
    expect(api()[0]).toEqual({
      method: 'DELETE',
      path: 'relations/R-100',
      sessionId: SESSION_ID,
      body: undefined,
    });
    expect(valid('conscribo_delete_relation', { relationNr: '..' })).toBe(false);
    expect(valid('conscribo_delete_relation', { relationNr: '../x' })).toBe(false);
    expect(valid('conscribo_delete_relation', { relationNr: '' })).toBe(false);
  });

  it('archive_relations: POST /relations/archive/', async () => {
    const { api, run } = setup(() => ok({ numSuccess: 1, failed: {}, numClearedInformation: 1 }));
    await run('conscribo_archive_relations', {
      archiveGroupId: 7,
      relationIds: ['R-100', 'R-101'],
    });
    expect(api()[0]).toEqual({
      method: 'POST',
      path: 'relations/archive/',
      sessionId: SESSION_ID,
      body: { archiveGroupId: 7, relationIds: ['R-100', 'R-101'] },
    });
    const n = 'conscribo_archive_relations';
    expect(valid(n, { archiveGroupId: 7, relationIds: [] })).toBe(false);
    expect(valid(n, { relationIds: ['R-1'] })).toBe(false);
    expect(valid(n, { archiveGroupId: -1, relationIds: ['R-1'] })).toBe(false);
    expect(valid(n, { archiveGroupId: 7, relationIds: ['../x'] })).toBe(false);
    expect(tool(n).description).toContain('DESTRUCTIEF');
  });

  it('add_group_members: POST /relations/groups/{id}/members/', async () => {
    const { api, run } = setup(() => ok({ numSuccess: 2, failed: {} }));
    await run('conscribo_add_group_members', { groupId: 12, relationIds: ['R-100', 'R-101'] });
    expect(api()[0]).toEqual({
      method: 'POST',
      path: 'relations/groups/12/members/',
      sessionId: SESSION_ID,
      body: { relationIds: ['R-100', 'R-101'] },
    });
    const n = 'conscribo_add_group_members';
    expect(valid(n, { groupId: '../x', relationIds: ['R-1'] })).toBe(false);
    expect(valid(n, { groupId: 1.5, relationIds: ['R-1'] })).toBe(false);
    expect(valid(n, { groupId: 1, relationIds: ['a,b'] })).toBe(false);
    expect(valid(n, { groupId: 1, relationIds: [] })).toBe(false);
  });

  it('remove_group_members: DELETE with relationNrs in the query', async () => {
    const { api, run } = setup(() => ok({ numSuccess: 2, failed: {} }));
    await run('conscribo_remove_group_members', { groupId: 12, relationNrs: ['R-100', 'R-101'] });
    expect(api()[0]).toMatchObject({
      method: 'DELETE',
      path: 'relations/groups/12/members/?relationNrs=R-100,R-101',
      sessionId: SESSION_ID,
    });
    const n = 'conscribo_remove_group_members';
    expect(valid(n, { groupId: 12, relationNrs: ['R-1&x=1'] })).toBe(false);
    expect(valid(n, { groupId: 12 })).toBe(false);
  });
});

describe('write tool annotations and groups', () => {
  const DESTRUCTIVE = new Set([
    'conscribo_update_transaction',
    'conscribo_update_relation',
    'conscribo_delete_relation',
    'conscribo_archive_relations',
    'conscribo_remove_group_members',
  ]);
  const config = { enableWrites: true, enablePersonalData: true };

  it('has all ten tools in the right groups', () => {
    expect(FINANCIAL_WRITE_TOOLS.map((t) => t.group)).toEqual(Array(4).fill('write'));
    expect(RELATION_WRITE_TOOLS.map((t) => t.group)).toEqual(Array(6).fill('personal-write'));
    expect(new Set(ALL.map((t) => t.name)).size).toBe(10);
  });

  it.each(ALL.map((t) => [t.name, t] as const))('%s annotations', (name, t) => {
    const a = annotationsFor(t, config);
    expect(a.readOnlyHint).toBe(false);
    expect(a.idempotentHint).toBe(false);
    expect(a.destructiveHint).toBe(DESTRUCTIVE.has(name));
  });
});
