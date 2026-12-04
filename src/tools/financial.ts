import * as z from 'zod';
import {
  DATE_RANGE_MESSAGE,
  MAX_FETCH_ALL,
  PAGE_SIZE,
  dateRangeOk,
  fetchAllPages,
  isoDate,
  messagesOf,
  toCount,
  toList,
} from './common.js';
import { defineTool, type ToolContext, type ToolDefinition } from './types.js';

const dateField = isoDate.optional().describe('Peildatum (yyyy-mm-dd). Standaard: vandaag.');

const settledField = z.union([z.literal(0), z.literal(1)]);
const limitField = z
  .number()
  .int()
  .min(1)
  .max(PAGE_SIZE)
  .default(PAGE_SIZE)
  .describe('Aantal resultaten per aanroep (1 tot 100, standaard 100). Genegeerd bij fetchAll.');
const offsetField = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe(
    'Aantal resultaten om over te slaan (paginering, standaard 0). Genegeerd bij fetchAll.',
  );
const fetchAllField = z
  .boolean()
  .default(false)
  .describe(
    `Bladert automatisch door alle pagina's, tot maximaal ${String(MAX_FETCH_ALL)} resultaten. ` +
      'Het antwoord meldt met `truncated` of er meer waren.',
  );

interface ListSpec {
  path: string;
  totalKey: string;
  listKey: string;
}

/** Shared by the transaction and invoice filter endpoints (same limit/offset/fetchAll shape). */
async function runFilter(
  ctx: ToolContext,
  spec: ListSpec,
  filters: Record<string, unknown>,
  paging: { limit: number; offset: number; fetchAll: boolean },
): Promise<Record<string, unknown>> {
  const post = (limit: number, offset: number): Promise<Record<string, unknown>> =>
    ctx.client.call<Record<string, unknown>>({
      method: 'POST',
      path: spec.path,
      body: { filters, limit, offset },
    });
  // Live API: list is an object keyed by id and the total a string (see toList/toCount).
  const pageOf = (res: Record<string, unknown>) => {
    const list = toList(res[spec.listKey]);
    return { total: toCount(res[spec.totalKey]) ?? list.length, items: list };
  };

  if (paging.fetchAll) {
    let last: Record<string, unknown> = {};
    const all = await fetchAllPages({
      fetchPage: async (offset, limit) => {
        last = await post(limit, offset);
        return pageOf(last);
      },
    });
    return {
      [spec.totalKey]: all.total,
      returned: all.items.length,
      offset: 0,
      truncated: all.truncated,
      [spec.listKey]: all.items,
      ...messagesOf(last),
    };
  }
  const res = await post(paging.limit, paging.offset);
  const page = pageOf(res);
  return {
    [spec.totalKey]: page.total,
    returned: page.items.length,
    offset: paging.offset,
    limit: paging.limit,
    [spec.listKey]: page.items,
    ...messagesOf(res),
  };
}

function pick<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

export const FINANCIAL_READ_TOOLS: readonly ToolDefinition[] = [
  defineTool({
    name: 'conscribo_list_accounts',
    title: 'Grootboekrekeningen ophalen',
    description:
      'Lijst met grootboekrekeningen (GET financial/accounts/) op een peildatum. Per rekening: ' +
      'accountNr, accountName, type (balance = balansrekening, result = resultaatrekening), usage ' +
      '(generic, transactional, financial, bank, savings, vat), usedForCredit/usedForDebit en parent. ' +
      'Gebruik dit om rekeningnummers op te zoeken voor filters op transacties.',
    group: 'read',
    inputSchema: z.object({ date: dateField }),
    // Accounts.yaml:10-16: query `date`, string, required -> we default to ctx.today().
    run: (args, ctx) =>
      ctx.client.call({
        method: 'GET',
        path: 'financial/accounts/',
        query: { date: args.date ?? ctx.today() },
      }),
  }),
  defineTool({
    name: 'conscribo_list_vat_codes',
    title: 'Btw-codes ophalen',
    description:
      'Lijst met btw-codes (GET financial/vatcodes/) die gelden op een peildatum: code, naam, ' +
      'percentage en de vakken in de btw-aangifte. Geeft VAT/NO_VAT_ADMIN als btw niet is ingeschakeld.',
    group: 'read',
    inputSchema: z.object({ date: dateField }),
    // VatCodes.yaml:95-101: query `date`, string, required -> we default to ctx.today().
    run: (args, ctx) =>
      ctx.client.call({
        method: 'GET',
        path: 'financial/vatcodes/',
        query: { date: args.date ?? ctx.today() },
      }),
  }),
  defineTool({
    name: 'conscribo_get_transactions',
    title: 'Transacties ophalen op ID',
    description:
      "Haalt transacties op aan de hand van hun transactie-ID's (GET financial/transactions/). " +
      "Gebruik conscribo_filter_transactions om ID's te vinden.",
    group: 'read',
    inputSchema: z.object({
      ids: z
        .array(z.number().int().positive())
        .min(1)
        .max(100)
        .describe("Transactie-ID's (1 tot 100 stuks)."),
    }),
    // Transaction.yaml:19-29: query `ids`, array of integer, form + explode:false -> ids=1,2,3.
    // Normalized to an array like the filter tools (the live API may return an object keyed by id).
    run: async (args, ctx) => {
      const res = await ctx.client.call<Record<string, unknown>>({
        method: 'GET',
        path: 'financial/transactions/',
        query: { ids: args.ids },
      });
      return { ...res, transactions: toList(res.transactions) };
    },
  }),
  defineTool({
    name: 'conscribo_filter_transactions',
    title: 'Transacties filteren',
    description:
      'Zoekt transacties in het grootboek (POST financial/transactions/filters/), alle filters ' +
      'optioneel. Maximaal 100 per aanroep; gebruik offset om te bladeren, of fetchAll om tot ' +
      `${String(MAX_FETCH_ALL)} transacties automatisch op te halen. nrTransactions is het totaal ` +
      'aantal dat aan het filter voldoet, ongeacht limit/offset.',
    group: 'read',
    inputSchema: z
      .object({
        dateStart: isoDate.optional().describe('Eerste transactiedatum (yyyy-mm-dd).'),
        dateEnd: isoDate.optional().describe('Laatste transactiedatum (yyyy-mm-dd).'),
        accounts: z
          .array(z.string())
          .optional()
          .describe('Grootboekrekeningnummers die in minstens een transactieregel voorkomen.'),
        relations: z
          .array(z.string())
          .optional()
          .describe('Relatienummers die in minstens een transactieregel voorkomen.'),
        references: z
          .array(z.string())
          .optional()
          .describe('Referenties in minstens een transactieregel (niet hoofdlettergevoelig).'),
        transactionIds: z.array(z.number().int()).optional().describe("Transactie-ID's."),
        transactionNrs: z.array(z.string()).optional().describe('Transactienummers (codes).'),
        settled: settledField
          .optional()
          .describe(
            '1 = alle transacties (Conscribo-standaard), 0 = alleen transacties met ' +
              'openstaande debiteuren/crediteuren-rijen.',
          ),
        limit: limitField,
        offset: offsetField,
        fetchAll: fetchAllField,
      })
      .refine(dateRangeOk, { message: DATE_RANGE_MESSAGE, path: ['dateStart'] }),
    // Transaction.yaml:51-104: body { filters: {...}, limit, offset }; limit/offset are outside `filters`.
    // Response nrTransactions / transactions: Transaction.yaml:188-200.
    run: (args, ctx) =>
      runFilter(
        ctx,
        {
          path: 'financial/transactions/filters/',
          totalKey: 'nrTransactions',
          listKey: 'transactions',
        },
        pick({
          dateStart: args.dateStart,
          dateEnd: args.dateEnd,
          accounts: args.accounts,
          relations: args.relations,
          references: args.references,
          transactionIds: args.transactionIds,
          transactionNrs: args.transactionNrs,
          settled: args.settled,
        }),
        args,
      ),
  }),
  defineTool({
    name: 'conscribo_filter_invoices',
    title: 'Facturen filteren',
    description:
      'Zoekt facturen (POST financial/invoices/filters/), alle filters optioneel. LET OP: ' +
      'Conscribo toont standaard ALLEEN openstaande facturen (settled 0); geef settled 1 mee voor ' +
      'alle facturen. Maximaal 100 per aanroep; gebruik offset of fetchAll (tot ' +
      `${String(MAX_FETCH_ALL)} facturen). Naam- en adresvelden van de ontvanger en betaallinks ` +
      'worden door het privacyfilter verwijderd.',
    group: 'read',
    inputSchema: z
      .object({
        dateStart: isoDate.optional().describe('Eerste factuurdatum (yyyy-mm-dd).'),
        dateEnd: isoDate.optional().describe('Laatste factuurdatum (yyyy-mm-dd).'),
        invoiceNrs: z.array(z.string()).optional().describe('Factuurnummers.'),
        // SPEC-ONDUIDELIJK: Invoice.yaml:43 says `type: int` for invoiceIds items (not a valid OpenAPI type); treated as integer.
        invoiceIds: z.array(z.number().int()).optional().describe("Interne factuur-ID's."),
        relations: z.array(z.string()).optional().describe('Relatienummers van de factuur.'),
        settled: settledField
          .optional()
          .describe(
            'Conscribo-standaard is 0 = ALLEEN openstaande (niet-vereffende) facturen. ' +
              'Gebruik 1 voor ALLE facturen.',
          ),
        limit: limitField,
        offset: offsetField,
        fetchAll: fetchAllField,
      })
      .refine(dateRangeOk, { message: DATE_RANGE_MESSAGE, path: ['dateStart'] }),
    // Invoice.yaml:21-64: body { filters: {...}, limit, offset }; response nrInvoices / invoices (Invoice.yaml:129-135).
    run: (args, ctx) =>
      runFilter(
        ctx,
        { path: 'financial/invoices/filters/', totalKey: 'nrInvoices', listKey: 'invoices' },
        pick({
          dateStart: args.dateStart,
          dateEnd: args.dateEnd,
          invoiceNrs: args.invoiceNrs,
          invoiceIds: args.invoiceIds,
          relations: args.relations,
          settled: args.settled,
        }),
        args,
      ),
  }),
];
