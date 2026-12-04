import * as z from 'zod';
import { encodeQuery } from '../client/http.js';
import type { Config } from '../config.js';
import { isGroupEnabled } from './registry.js';
import { defineTool, type ToolGroup } from './types.js';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface MultiRequestFlags {
  readonly enableWrites: boolean;
  readonly enablePersonalData: boolean;
}

export interface SubRequest {
  sequence: string;
  method: HttpMethod;
  url: string;
  query?: Record<string, string | number | boolean | (string | number)[]> | undefined;
  body?: Record<string, unknown> | undefined;
}

export type CheckResult = { ok: true; group: ToolGroup } | { ok: false; reason: string };

export interface MultiRequestRule {
  readonly method: HttpMethod;
  /** Anchored, matched against the url exactly as given (no normalization). */
  readonly pattern: RegExp;
  readonly group: ToolGroup;
}

// Path parameter segment.
const P = '[A-Za-z0-9_-]{1,64}';
const rule = (method: HttpMethod, path: string, group: ToolGroup): MultiRequestRule => ({
  method,
  pattern: new RegExp(`^${path}$`),
  group,
});

/**
 * The only sub-requests multirequest will forward. Everything else is refused, including
 * `POST /sessions/` (login), `/multirequest/`, `/download/...` and any PUT (no PUT endpoints exist).
 */
export const MULTIREQUEST_RULES: readonly MultiRequestRule[] = [
  // read: always
  rule('GET', '/sessions/', 'read'),
  rule('GET', '/financial/accounts/', 'read'),
  rule('GET', '/financial/vatcodes/', 'read'),
  rule('GET', '/financial/transactions/', 'read'),
  rule('POST', '/financial/transactions/filters/', 'read'),
  rule('POST', '/financial/invoices/filters/', 'read'),
  rule('GET', '/events/', 'read'),
  // personal-read: CONSCRIBO_ENABLE_PERSONAL_DATA
  rule('GET', '/relations/entityTypes/', 'personal-read'),
  rule('GET', `/relations/fieldDefinitions/${P}`, 'personal-read'),
  rule('POST', '/relations/filters/', 'personal-read'),
  rule('POST', '/relations/entities/filters/', 'personal-read'),
  rule('GET', '/relations/entities/changedIds/', 'personal-read'),
  rule('GET', '/relations/groups/', 'personal-read'),
  rule('GET', `/relations/groups/${P}/`, 'personal-read'),
  rule('GET', `/events/${P}/reservations/`, 'personal-read'),
  // write: CONSCRIBO_ENABLE_WRITES
  rule('POST', '/financial/transactions/', 'write'),
  rule('PATCH', `/financial/transactions/${P}`, 'write'),
  rule('POST', '/financial/invoices/', 'write'),
  rule('POST', '/financial/declarationmessage/', 'write'),
  // personal-write: both flags
  rule('POST', '/relations/', 'personal-write'),
  rule('PATCH', `/relations/${P}`, 'personal-write'),
  rule('DELETE', `/relations/${P}`, 'personal-write'),
  rule('POST', '/relations/archive/', 'personal-write'),
  rule('POST', `/relations/groups/${P}/members/`, 'personal-write'),
  rule('DELETE', `/relations/groups/${P}/members/`, 'personal-write'),
];

const FLAG_HINT: Record<ToolGroup, string> = {
  read: '',
  'personal-read': 'CONSCRIBO_ENABLE_PERSONAL_DATA=true',
  write: 'CONSCRIBO_ENABLE_WRITES=true',
  'personal-write': 'CONSCRIBO_ENABLE_WRITES=true en CONSCRIBO_ENABLE_PERSONAL_DATA=true',
};

const SEQUENCE_RE = /^[A-Za-z0-9_-]{1,40}$/;
const QUERY_KEY_RE = /^[A-Za-z0-9_]{1,64}$/;
const URL_CHARS_RE = /^[A-Za-z0-9_\-/]+$/;
const FORBIDDEN_BODY_KEYS = new Set(['username', 'passphrase', 'twofacode']);

function urlIsStructurallyValid(url: string): boolean {
  if (url.length === 0 || url.length > 200) return false;
  if (!url.startsWith('/')) return false;
  if (!URL_CHARS_RE.test(url)) return false; // also excludes ? # % \ . and whitespace
  if (url.includes('//')) return false;
  return true;
}

/** Pure allowlist check for one sub-request. Matches method + url exactly as given. */
export function checkSubRequest(req: SubRequest, flags: MultiRequestFlags): CheckResult {
  if (!urlIsStructurallyValid(req.url)) {
    return { ok: false, reason: 'ongeldig pad (alleen letters, cijfers, _, - en /; geen // of .)' };
  }
  const match = MULTIREQUEST_RULES.find((r) => r.method === req.method && r.pattern.test(req.url));
  if (!match) {
    return { ok: false, reason: `${req.method} ${req.url} staat niet op de allowlist` };
  }
  if (!isGroupEnabled(match.group, flags)) {
    return { ok: false, reason: `${req.url} vereist ${FLAG_HINT[match.group]}` };
  }
  if (req.method === 'GET' && req.body !== undefined) {
    return { ok: false, reason: 'een GET-subrequest mag geen body hebben' };
  }
  for (const key of Object.keys(req.body ?? {})) {
    const k = key.toLowerCase();
    if (k.startsWith('request.') || FORBIDDEN_BODY_KEYS.has(k)) {
      return { ok: false, reason: 'gereserveerde of verboden sleutel in body' };
    }
  }
  for (const key of Object.keys(req.query ?? {})) {
    if (!QUERY_KEY_RE.test(key)) {
      return { ok: false, reason: 'ongeldige sleutel in query' };
    }
  }
  return { ok: true, group: match.group };
}

function buildQueryString(query: NonNullable<SubRequest['query']>): string {
  return encodeQuery(query);
}

/** Throws (before any network call) when any sub-request is refused or sequences collide. */
export function assertAllowed(requests: readonly SubRequest[], flags: MultiRequestFlags): void {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const r of requests) {
    if (!SEQUENCE_RE.test(r.sequence)) {
      problems.push('ongeldige sequence (alleen letters, cijfers, _ en -; max 40)');
      continue;
    }
    if (seen.has(r.sequence)) {
      problems.push(`Subrequest '${r.sequence}' geweigerd: sequence is niet uniek`);
      continue;
    }
    seen.add(r.sequence);
    const res = checkSubRequest(r, flags);
    if (!res.ok) problems.push(`Subrequest '${r.sequence}' geweigerd: ${res.reason}`);
  }
  if (problems.length > 0) throw new Error(problems.join('; '));
}

export function toWireRequest(r: SubRequest): Record<string, unknown> {
  const wire: Record<string, unknown> = { ...(r.body ?? {}) };
  wire['Request.sequence'] = r.sequence;
  wire['Request.httpMethod'] = r.method;
  wire['Request.url'] = r.url;
  if (r.query !== undefined && Object.keys(r.query).length > 0) {
    wire['Request.queryParams'] = buildQueryString(r.query);
  }
  return wire;
}

const subRequestSchema = z.object({
  sequence: z
    .string()
    .regex(SEQUENCE_RE)
    .describe('Unieke naam van dit subrequest (letters, cijfers, _ en -; max 40 tekens).'),
  method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']).describe('HTTP-methode.'),
  url: z
    .string()
    .max(200)
    .describe('Pad van de API, exact zoals in de spec, bijvoorbeeld "/financial/accounts/".'),
  query: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]),
    )
    .optional()
    .describe('Queryparameters; lijsten worden kommagescheiden.'),
  body: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Body-velden van het subrequest (niet voor GET).'),
});

const inputSchema = z.object({
  requests: z
    .array(subRequestSchema)
    .min(1)
    .max(20)
    .superRefine((reqs, ctx) => {
      const seen = new Set<string>();
      reqs.forEach((r, i) => {
        if (seen.has(r.sequence)) {
          ctx.addIssue({
            code: 'custom',
            path: [i, 'sequence'],
            message: 'sequence moet uniek zijn',
          });
        }
        seen.add(r.sequence);
      });
    })
    .describe('Te bundelen subrequests (1 tot 20).'),
});

export const MULTIREQUEST_TOOLS = [
  defineTool({
    name: 'conscribo_multirequest',
    title: 'Meerdere Conscribo-calls bundelen',
    description:
      'Bundelt meerdere API-calls in één request. Alleen toegestane paden worden doorgelaten; ' +
      'elk ander pad of elke andere methode wordt geweigerd en dan wordt er niets verstuurd. ' +
      'Altijd toegestaan: GET /sessions/, GET /financial/accounts/, GET /financial/vatcodes/, ' +
      'GET /financial/transactions/, POST /financial/transactions/filters/, ' +
      'POST /financial/invoices/filters/ en GET /events/. ' +
      'Relatie-paden (/relations/..., /events/{code}/reservations/) vereisen CONSCRIBO_ENABLE_PERSONAL_DATA=true; ' +
      'schrijf-paden vereisen CONSCRIBO_ENABLE_WRITES=true (relatie-schrijfpaden beide). ' +
      'Het resultaat is per sequence gesorteerd en gaat door het privacyfilter.',
    group: 'read',
    mayWrite: (cfg) => cfg.enableWrites,
    inputSchema,
    run: async (args, ctx) => {
      const config: Pick<Config, 'enableWrites' | 'enablePersonalData'> = ctx.config;
      const flags = {
        enableWrites: config.enableWrites,
        enablePersonalData: config.enablePersonalData,
      };
      // Defence in depth: schema validation alone is not enough.
      assertAllowed(args.requests, flags);
      // The outer X-Conscribo-SessionId header covers the sub-requests (confirmed by the live smoke
      // test 2026-12-04). Sub-responses carry `Response.HTTPStatusCode`, not the spec's
      // `Request.HTTPStatusCode`; we pass them through unchanged.
      return ctx.client.call({
        method: 'POST',
        path: 'multirequest/',
        body: { requests: args.requests.map(toWireRequest) },
      });
    },
  }),
] as const;
