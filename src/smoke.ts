import type { App } from './app.js';
import { ConscriboError, SessionHaltedError, friendlyMessage } from './client/errors.js';
import { todayIso } from './server.js';
import { ALL_TOOLS } from './tools/index.js';
import { executeTool } from './tools/registry.js';
import type { ToolContext, ToolDefinition } from './tools/types.js';

export interface SmokeCheck {
  readonly name: string;
  /** Returns a short, content-free summary (counts only). */
  readonly run: (app: App) => Promise<string>;
}

const ctxOf = (app: App): ToolContext => ({
  client: app.client,
  config: app.config,
  logger: app.logger,
  today: todayIso,
});

const findTool = (list: readonly ToolDefinition[], name: string): ToolDefinition => {
  const tool = list.find((t) => t.name === name);
  if (!tool) throw new Error(`smoke: tool ${name} ontbreekt`);
  return tool;
};

/** Runs a tool through the registry (so the sanitizer is exercised); returns the parsed JSON. */
async function callTool(
  app: App,
  list: readonly ToolDefinition[],
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await executeTool(findTool(list, name), args, ctxOf(app));
  const first = res.content[0];
  const text = first?.type === 'text' ? first.text : '';
  if (res.isError === true) throw new Error(text);
  return JSON.parse(text) as Record<string, unknown>;
}

const countOf = (data: Record<string, unknown>, key: string): number => {
  const v = data[key];
  return Array.isArray(v) ? v.length : 0;
};

/** The previous full calendar month relative to `today` (yyyy-mm-dd). */
export function previousMonth(today: string): { dateStart: string; dateEnd: string } {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const first = new Date(Date.UTC(y, m - 2, 1));
  const last = new Date(Date.UTC(y, m - 1, 0));
  return {
    dateStart: first.toISOString().slice(0, 10),
    dateEnd: last.toISOString().slice(0, 10),
  };
}

/** Transaction id found by the filter check, used by the get_transactions check. */
let firstTransactionId: number | undefined;

/**
 * Opt-in live test against the real Conscribo account. Prints only status and counts,
 * never response contents. Runs all 8 read tools through the registry (validation + sanitizer).
 */
export const SMOKE_CHECKS: readonly SmokeCheck[] = [
  {
    name: 'conscribo_session_info',
    run: async (app) => {
      const d = await callTool(app, ALL_TOOLS, 'conscribo_session_info', {});
      return `ingelogd, secsToLogout=${String(d.secsToLogout)}`;
    },
  },
  {
    name: 'conscribo_list_accounts',
    run: async (app) => {
      const d = await callTool(app, ALL_TOOLS, 'conscribo_list_accounts', {});
      return `rekeningen: ${String(countOf(d, 'accounts'))}`;
    },
  },
  {
    name: 'conscribo_list_vat_codes',
    run: async (app) => {
      const d = await callTool(app, ALL_TOOLS, 'conscribo_list_vat_codes', {});
      return `btw-codes: ${String(countOf(d, 'vatCodes'))}`;
    },
  },
  {
    name: 'conscribo_filter_transactions',
    run: async (app) => {
      firstTransactionId = undefined;
      const range = previousMonth(todayIso());
      const d = await callTool(app, ALL_TOOLS, 'conscribo_filter_transactions', {
        ...range,
        fetchAll: true,
      });
      const first = (d.transactions as { transactionId?: unknown }[] | undefined)?.[0];
      if (typeof first?.transactionId === 'number') firstTransactionId = first.transactionId;
      return `transacties ${range.dateStart.slice(0, 7)}: ${String(d.returned)} van ${String(d.nrTransactions)}`;
    },
  },
  {
    name: 'conscribo_get_transactions',
    run: async (app) => {
      if (firstTransactionId === undefined)
        return 'get_transactions: overgeslagen (geen transacties)';
      const d = await callTool(app, ALL_TOOLS, 'conscribo_get_transactions', {
        ids: [firstTransactionId],
      });
      return `get_transactions: ${String(countOf(d, 'transactions'))}`;
    },
  },
  {
    name: 'conscribo_filter_invoices',
    run: async (app) => {
      const d = await callTool(app, ALL_TOOLS, 'conscribo_filter_invoices', {
        fetchAll: true,
      });
      return `facturen (open): ${String(d.returned)} van ${String(d.nrInvoices)}`;
    },
  },
  {
    name: 'conscribo_list_events',
    run: async (app) => {
      const d = await callTool(app, ALL_TOOLS, 'conscribo_list_events', {});
      return `events: ${String(countOf(d, 'activities'))}`;
    },
  },
  {
    name: 'conscribo_multirequest',
    run: async (app) => {
      const d = await callTool(app, ALL_TOOLS, 'conscribo_multirequest', {
        requests: [
          {
            sequence: 'accounts',
            method: 'GET',
            url: '/financial/accounts/',
            query: { date: todayIso() },
          },
          { sequence: 'events', method: 'GET', url: '/events/' },
        ],
      });
      const responses = (d.responses ?? {}) as Record<string, Record<string, unknown>>;
      const codes = Object.values(responses).map((r) => String(r['Request.HTTPStatusCode']));
      return `multirequest: ${String(codes.length)} antwoorden (HTTP ${codes.join(', ')})`;
    },
  },
];

const describeError = (err: unknown): string => {
  if (err instanceof SessionHaltedError) return err.message;
  if (err instanceof ConscriboError) return `${err.code ?? 'onbekend'}: ${friendlyMessage(err)}`;
  return err instanceof Error ? err.message : String(err);
};

/** Runs all checks; stops at a halted session. Returns the process exit code. */
export async function runSmoke(
  app: App,
  checks: readonly SmokeCheck[] = SMOKE_CHECKS,
): Promise<number> {
  let failed = 0;
  for (const check of checks) {
    try {
      const summary = await check.run(app);
      console.error(`OK    ${check.name}: ${summary}`);
    } catch (err) {
      failed++;
      console.error(`FOUT  ${check.name}: ${describeError(err)}`);
      if (err instanceof SessionHaltedError) break;
    }
  }
  console.error(
    failed === 0
      ? `Smoke-test geslaagd (${String(checks.length)} checks).`
      : `Smoke-test mislukt: ${String(failed)} fout(en).`,
  );
  app.client.close();
  return failed === 0 ? 0 : 1;
}
