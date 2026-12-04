import * as z from 'zod';

/** Maximum number of items a `fetchAll` call collects (PLAN: 1000 per call). */
export const MAX_FETCH_ALL = 1000;
/** Maximum page size Conscribo accepts for the filter endpoints (`limit` maximum: 100). */
export const PAGE_SIZE = 100;

/** True for a real calendar date in yyyy-mm-dd (rejects 2026-02-30). */
export function isRealIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** A yyyy-mm-dd date that exists on the calendar. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Gebruik het formaat yyyy-mm-dd')
  .refine(isRealIsoDate, 'Dit is geen bestaande datum');

export interface Page {
  total: number;
  items: unknown[];
}

export interface FetchAllResult {
  total: number;
  items: unknown[];
  truncated: boolean;
}

/**
 * Pages through a Conscribo list endpoint from offset 0. Stops when everything is collected,
 * a page is short or empty, or `max` items are reached.
 */
export async function fetchAllPages(opts: {
  fetchPage: (offset: number, limit: number) => Promise<Page>;
  max?: number;
  pageSize?: number;
}): Promise<FetchAllResult> {
  const { fetchPage, max = MAX_FETCH_ALL, pageSize = PAGE_SIZE } = opts;
  const items: unknown[] = [];
  let page = await fetchPage(0, pageSize);
  for (let offset = pageSize; ; offset += pageSize) {
    items.push(...page.items);
    const shortPage = page.items.length < pageSize; // also covers an empty page
    if (shortPage || items.length >= page.total || items.length >= max) break;
    page = await fetchPage(offset, pageSize);
  }
  const total = page.total;
  const capped = items.length > max ? items.slice(0, max) : items;
  return { total, items: capped, truncated: total > capped.length };
}

interface ResponseMessagesLike {
  responseMessages?: { warning?: unknown; info?: unknown };
}

/** `{ messages: { warning, info } }` only when Conscribo sent warnings or info; otherwise `{}`. */
export function messagesOf(res: unknown): { messages?: { warning: unknown[]; info: unknown[] } } {
  const rm = (res as ResponseMessagesLike | null)?.responseMessages;
  const warning = Array.isArray(rm?.warning) ? (rm.warning as unknown[]) : [];
  const info = Array.isArray(rm?.info) ? (rm.info as unknown[]) : [];
  return warning.length > 0 || info.length > 0 ? { messages: { warning, info } } : {};
}

/** Shared by the filter tools: `dateStart <= dateEnd` when both are given. */
export function dateRangeOk(v: { dateStart?: string | undefined; dateEnd?: string | undefined }) {
  return v.dateStart === undefined || v.dateEnd === undefined || v.dateStart <= v.dateEnd;
}

export const DATE_RANGE_MESSAGE = 'dateStart mag niet na dateEnd liggen';

/**
 * A Conscribo list as an array. The spec says arrays, but the live API (smoke test 2026-12-04)
 * returns filter results as an object keyed by id, e.g. `transactions: { "9602": {...} }`.
 * Both forms are accepted; anything else is an empty list.
 */
export function toList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value as unknown[];
  if (typeof value === 'object' && value !== null) return Object.values(value);
  return [];
}

/**
 * A Conscribo count as a number. The spec says integer, but the live API returns
 * `nrTransactions` as a string (smoke test 2026-12-04). Returns undefined when not a count.
 */
export function toCount(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value.trim())) return Number(value.trim());
  return undefined;
}
