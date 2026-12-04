import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { runSmoke } from '../src/smoke.js';
import {
  PASSWORD,
  SESSION_ID,
  apiError,
  loginOk,
  scriptedServer,
  silentLogger,
} from './helpers.js';

let passwordFile: string;

beforeEach(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'conscribo-smoke-'));
  passwordFile = path.join(dir, 'password');
  await writeFile(passwordFile, `${PASSWORD}\n`, { mode: 0o600 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const env = () => ({
  CONSCRIBO_ACCOUNT: 'testvereniging',
  CONSCRIBO_USERNAME: 'api',
  CONSCRIBO_PASSWORD_FILE: passwordFile,
});

describe('smoke', () => {
  it('logs in, runs every read tool and prints only status and counts', async () => {
    const srv = scriptedServer((req) => {
      const r = { ...req, path: req.path.split('?')[0] ?? req.path };
      if (r.path === 'sessions/' && r.method === 'POST') return loginOk();
      const ok = (body: Record<string, unknown>) => ({
        status: 200,
        body: { ...body, status: 200 },
      });
      if (r.path === 'sessions/') {
        return ok({ userDisplayName: 'Jan Testpersoon', secsToLogout: 1800 });
      }
      if (r.path === 'financial/accounts/') {
        return ok({ accounts: [{ accountNr: '1000', accountName: 'Jan Testpersoon kas' }] });
      }
      if (r.path === 'financial/vatcodes/') return ok({ vatCodes: [{ code: 'H' }, { code: 'L' }] });
      if (r.path === 'financial/transactions/filters/') {
        return ok({
          nrTransactions: 1,
          transactions: [{ transactionId: 7, description: 'Betaling Jan Testpersoon' }],
        });
      }
      if (r.path === 'financial/transactions/') {
        return ok({ transactions: [{ transactionId: 7, description: 'Jan Testpersoon' }] });
      }
      if (r.path === 'financial/invoices/filters/') {
        return ok({
          nrInvoices: 1,
          invoices: [{ invoiceId: 3, paymentUrl: 'https://pay.example.invalid/x' }],
        });
      }
      if (r.path === 'events/') {
        return ok({
          activities: [{ shortcode: 'a1', baseConfiguration: { name: 'Jan Testpersoon' } }],
        });
      }
      if (r.path === 'multirequest/') {
        return ok({
          responses: {
            accounts: {
              'Request.sequence': 'accounts',
              'Response.HTTPStatusCode': 200,
              accounts: [],
            },
            events: {
              'Request.sequence': 'events',
              'Response.HTTPStatusCode': 200,
              activities: [{ baseConfiguration: { name: 'Jan Testpersoon' } }],
            },
          },
        });
      }
      return apiError('API/UNEXPECTED_ERROR');
    });
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });

    const app = createApp({ env: env(), fetchImpl: srv.fetchImpl, logger: silentLogger });
    const code = await runSmoke(app);

    expect(code).toBe(0);
    expect(srv.requests.map((r) => `${r.method} ${r.path.split('?')[0] ?? ''}`)).toEqual([
      'POST sessions/',
      'GET sessions/',
      'GET financial/accounts/',
      'GET financial/vatcodes/',
      'POST financial/transactions/filters/',
      'POST financial/transactions/filters/',
      'POST financial/transactions/filters/',
      'GET financial/transactions/',
      'POST financial/invoices/filters/',
      'GET events/',
      'POST multirequest/',
    ]);
    expect(srv.requests[0]?.body).toEqual({ userName: 'api', passPhrase: PASSWORD });
    const out = lines.join('\n');
    expect(out).toContain('secsToLogout=1800');
    expect(out).toContain('rekeningen: 1');
    expect(out).toContain('btw-codes: 2');
    expect(out).toContain('transacties');
    expect(out).toContain('1 van 1');
    expect(out).toContain(
      'vorm: {nrTransactions: number, transactions: array(1)[{transactionId: number, description: string}], status: number=200}',
    );
    expect(out).toContain(
      'vorm events: {Request.sequence: string, Response.HTTPStatusCode: number=200',
    );
    expect(out).toContain('get_transactions: 1');
    expect(out).toContain('facturen (open): 1');
    expect(out).toContain('events: 1');
    expect(out).toContain('multirequest: 2 antwoorden (HTTP 200, 200)');
    expect(out).toContain('Smoke-test geslaagd (8 checks).');
    expect(out).not.toContain('Jan Testpersoon');
    expect(out).not.toContain('example.invalid');
    expect(out).not.toContain(PASSWORD);
    expect(out).not.toContain(SESSION_ID);
  });

  it('treats VAT/NO_VAT_ADMIN as n.v.t. and forbidden invoices as a warning, not a failure', async () => {
    const srv = scriptedServer((req) => {
      const path = req.path.split('?')[0] ?? req.path;
      if (path === 'sessions/' && req.method === 'POST') return loginOk();
      if (path === 'financial/vatcodes/') return apiError('VAT/NO_VAT_ADMIN');
      if (path === 'financial/invoices/filters/') return apiError('AUTH/FORBIDDEN');
      if (path === 'financial/transactions/filters/') {
        return { status: 200, body: { nrTransactions: 0, transactions: [], status: 200 } };
      }
      if (path === 'multirequest/') {
        return {
          status: 200,
          body: { responses: { accounts: { status: 200 }, events: { status: 200 } }, status: 200 },
        };
      }
      return { status: 200, body: { status: 200 } };
    });
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    const app = createApp({ env: env(), fetchImpl: srv.fetchImpl, logger: silentLogger });
    expect(await runSmoke(app)).toBe(0);
    const out = lines.join('\n');
    expect(out).toContain('N.V.T. conscribo_list_vat_codes');
    expect(out).toContain('N.V.T. conscribo_get_transactions');
    expect(out).toContain('LET OP conscribo_filter_invoices: AUTH/FORBIDDEN');
    expect(out).toContain('multirequest: 2 antwoorden (HTTP 200, 200)');
    expect(out).toContain('Smoke-test geslaagd (8 checks, 1 let op, 2 n.v.t.).');
    expect(srv.requests.some((r) => r.path.startsWith('financial/transactions/?'))).toBe(false);
  });

  it('fails a check with the error text when a tool returns isError', async () => {
    const srv = scriptedServer((r) =>
      r.path === 'sessions/' && r.method === 'POST'
        ? loginOk()
        : r.path === 'sessions/'
          ? { status: 200, body: { secsToLogout: 10, status: 200 } }
          : apiError('AUTH/FORBIDDEN'),
    );
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    const app = createApp({ env: env(), fetchImpl: srv.fetchImpl, logger: silentLogger });
    expect(await runSmoke(app)).toBe(1);
    expect(lines.join('\n')).toContain('AUTH/FORBIDDEN');
  });

  it('stops after an AUTH error and returns exit code 1', async () => {
    const srv = scriptedServer(() => apiError('AUTH/INVALID_USER_PASS'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp({ env: env(), fetchImpl: srv.fetchImpl, logger: silentLogger });
    expect(await runSmoke(app)).toBe(1);
    expect(srv.requests).toHaveLength(1);
  });
});
