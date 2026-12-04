import type { App } from './app.js';
import { ConscriboError, SessionHaltedError, friendlyMessage } from './client/errors.js';
import { describeShape } from './diagnostics/shape.js';
import { todayIso } from './server.js';
import { ALL_TOOLS } from './tools/index.js';
import { executeTool } from './tools/registry.js';
import type { ToolContext, ToolDefinition } from './tools/types.js';

/** A content-free check result: counts, codes and structure only, never values. */
export interface SmokeOutcome {
  /** ok = passed, skip = not applicable for this account, warn = needs attention but not a failure. */
  readonly level: 'ok' | 'skip' | 'warn';
  readonly text: string;
  /** Extra diagnostic lines (structure of the raw response). */
  readonly details?: readonly string[];
}

export interface SmokeCheck {
  readonly name: string;
  /** Returns a short, content-free summary (counts only). */
  readonly run: (app: App) => Promise<string | SmokeOutcome>;
}

/** True when a tool error (thrown by callTool) carries this Conscribo error code. */
const hasCode = (err: unknown, code: string): boolean =>
  err instanceof Error && err.message.includes(`Conscribo-fout ${code}:`);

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

const firstIdOf = (d: Record<string, unknown>): number | undefined => {
  const first = (d.transactions as { transactionId?: unknown }[] | undefined)?.[0];
  return typeof first?.transactionId === 'number' ? first.transactionId : undefined;
};

/** Finds the HTTP status of a multirequest sub-response, whatever the key is called. */
const subStatusOf = (r: Record<string, unknown>): string => {
  const key =
    Object.keys(r).find((k) => /httpstatuscode/i.test(k)) ??
    Object.keys(r).find((k) => k.toLowerCase() === 'status');
  return key === undefined ? '?' : String(r[key]);
};

/**
 * Opt-in live test against the real Conscribo account. Prints only status, counts and the
 * structure (key names and types) of a few raw responses, never response contents. Runs all
 * 8 read tools through the registry (validation + sanitizer).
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
      try {
        const d = await callTool(app, ALL_TOOLS, 'conscribo_list_vat_codes', {});
        return `btw-codes: ${String(countOf(d, 'vatCodes'))}`;
      } catch (err) {
        if (!hasCode(err, 'VAT/NO_VAT_ADMIN')) throw err;
        return { level: 'skip', text: 'geen btw-administratie op dit account (VAT/NO_VAT_ADMIN)' };
      }
    },
  },
  {
    name: 'conscribo_filter_transactions',
    run: async (app) => {
      firstTransactionId = undefined;
      const today = todayIso();
      const month = previousMonth(today);
      const d = await callTool(app, ALL_TOOLS, 'conscribo_filter_transactions', {
        ...month,
        fetchAll: true,
      });
      firstTransactionId = firstIdOf(d);
      let text = `transacties ${month.dateStart.slice(0, 7)}: ${String(d.returned)} van ${String(d.nrTransactions)}`;

      // Wider window (from 1 January this year), so an empty month still tells us something.
      // Not further back: an API user may only have rights from a certain year on.
      const wide = { dateStart: `${today.slice(0, 4)}-01-01`, dateEnd: today };
      const w = await callTool(app, ALL_TOOLS, 'conscribo_filter_transactions', {
        ...wide,
        limit: 1,
      });
      firstTransactionId ??= firstIdOf(w);
      text += `; ${wide.dateStart} t/m ${wide.dateEnd}: ${String(w.nrTransactions)}`;

      // Raw response structure (no values), to compare with the spec.
      const raw = await app.client.call({
        method: 'POST',
        path: 'financial/transactions/filters/',
        body: { filters: wide, limit: 1, offset: 0 },
      });
      return { level: 'ok', text, details: [`vorm: ${describeShape(raw)}`] };
    },
  },
  {
    name: 'conscribo_get_transactions',
    run: async (app) => {
      if (firstTransactionId === undefined)
        return { level: 'skip', text: 'geen transacties gevonden om op te halen' };
      const d = await callTool(app, ALL_TOOLS, 'conscribo_get_transactions', {
        ids: [firstTransactionId],
      });
      return `get_transactions: ${String(countOf(d, 'transactions'))}`;
    },
  },
  {
    name: 'conscribo_filter_invoices',
    run: async (app) => {
      try {
        const d = await callTool(app, ALL_TOOLS, 'conscribo_filter_invoices', {
          fetchAll: true,
        });
        return `facturen (open): ${String(d.returned)} van ${String(d.nrInvoices)}`;
      } catch (err) {
        if (!hasCode(err, 'AUTH/FORBIDDEN')) throw err;
        return {
          level: 'warn',
          text:
            'AUTH/FORBIDDEN: de API-gebruiker heeft geen rechten op facturen. Geef de ' +
            'connector-gebruiker in Conscribo financiële (factuur)rechten, of negeer dit als ' +
            'je geen facturen gebruikt.',
        };
      }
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
      const entries = Object.entries(responses);
      const codes = entries.map(([, r]) => subStatusOf(r));
      return {
        level: 'ok',
        text: `multirequest: ${String(entries.length)} antwoorden (HTTP ${codes.join(', ')})`,
        details: [
          `vorm: ${describeShape(d, 1)}`,
          ...entries.map(([seq, r]) => `vorm ${seq}: ${describeShape(r, 2)}`),
        ],
      };
    },
  },
];

const describeError = (err: unknown): string => {
  if (err instanceof SessionHaltedError) return err.message;
  if (err instanceof ConscriboError) return `${err.code ?? 'onbekend'}: ${friendlyMessage(err)}`;
  return err instanceof Error ? err.message : String(err);
};

const LABEL: Record<SmokeOutcome['level'], string> = {
  ok: 'OK    ',
  skip: 'N.V.T.',
  warn: 'LET OP',
};

/** Runs all checks; stops at a halted session. Returns the process exit code. */
export async function runSmoke(
  app: App,
  checks: readonly SmokeCheck[] = SMOKE_CHECKS,
): Promise<number> {
  let failed = 0;
  let warned = 0;
  let skipped = 0;
  for (const check of checks) {
    try {
      const result = await check.run(app);
      const outcome: SmokeOutcome =
        typeof result === 'string' ? { level: 'ok', text: result } : result;
      if (outcome.level === 'warn') warned++;
      if (outcome.level === 'skip') skipped++;
      console.error(`${LABEL[outcome.level]} ${check.name}: ${outcome.text}`);
      for (const line of outcome.details ?? []) console.error(`        ${line}`);
    } catch (err) {
      failed++;
      console.error(`FOUT  ${check.name}: ${describeError(err)}`);
      if (err instanceof SessionHaltedError) break;
    }
  }
  const extra = [
    warned > 0 ? `${String(warned)} let op` : '',
    skipped > 0 ? `${String(skipped)} n.v.t.` : '',
  ].filter((x) => x !== '');
  const suffix = extra.length > 0 ? `, ${extra.join(', ')}` : '';
  console.error(
    failed === 0
      ? `Smoke-test geslaagd (${String(checks.length)} checks${suffix}).`
      : `Smoke-test mislukt: ${String(failed)} fout(en)${suffix}.`,
  );
  app.client.close();
  return failed === 0 ? 0 : 1;
}
