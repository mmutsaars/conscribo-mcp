import * as z from 'zod';
import { pathParam } from '../client/http.js';
import { isPersonalKey } from '../privacy/sanitize.js';
import { defineTool, type ToolDefinition } from './types.js';

/** Max page size of the relation/entity filter endpoints (RelationFilters.yaml:41, :92). */
const RELATION_MAX_LIMIT = 1000;

/**
 * Identifier used in a path (entity type, event short code). Strict on purpose: this is the same
 * shape the multirequest allowlist accepts for a path parameter.
 */
const pathId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Alleen letters, cijfers, _ en -');

/** Conscribo field names: /[a-z][a-z0-9_]*\/ (RelationFieldDefinition.yaml:63). */
const fieldName = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,63}$/,
    'Veldnaam: kleine letters, cijfers en _, beginnend met een letter',
  );

/**
 * One filter. SPEC-ONDUIDELIJK: RelationFilters.yaml:24-34 and :78-88 declare `filters` items as
 * an object with additionalProperties+anyOf, while the examples (RelationFilters.yaml:49-54, :97-102)
 * and the schemas :241-328 use the flat shape {fieldName, operator, value}. We follow the examples.
 * The operator set is the union of StringOperators (:338), the number/checkbox `=` (:262, :306),
 * DateOperators (:330) and MultiCheckboxOperators (:349); which operator is valid depends on the
 * field type, which Conscribo checks (API/LIST_RELATIONS/INVALID_FILTER).
 */
const filterItem = z.strictObject({
  fieldName,
  operator: z.enum(['=', '~', '!~', '|=', '+', '-', '><', '>=', '<=', 'in', 'all', '<>']),
  value: z
    .union([
      z.string().max(500),
      z.number(),
      z.array(z.union([z.string().max(500), z.number()])).max(1000),
      // Date filter: {start, stop} (RelationFilters.yaml:285-290); null = open ended (:296).
      z.strictObject({
        start: z.string().max(10).nullable().optional(),
        stop: z.string().max(10).nullable().optional(),
      }),
    ])
    .optional()
    .describe(
      'Waarde. Tekst: string; getal: string met optioneel > >= < <= & |; checkbox: 0 of 1; ' +
        'datum: {start, stop} (yyyy-mm-dd, null = open); lijst van waarden bij een relatienummer-filter. ' +
        'Niet nodig bij operator + en -.',
    ),
});

const filtersDescription =
  'Lijst met filters, elk {fieldName, operator, value}. Bijvoorbeeld ' +
  '[{"fieldName":"code","operator":"=","value":[1,2]}]. Operators: tekst = ~ !~ |= + -, ' +
  'getal =, datum >< >= <=, checkbox =, multicheckbox = in all <>.';

const limitField = z
  .number()
  .int()
  .min(1)
  .max(RELATION_MAX_LIMIT)
  .optional()
  .describe(`Maximum aantal resultaten (1 tot ${String(RELATION_MAX_LIMIT)}). Standaard: 1000.`);
const offsetField = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe('Aantal resultaten om over te slaan (paginering).');

const TEN_YEARS_BACK_MESSAGE = 'De timestamp moet binnen de afgelopen 10 jaar liggen';

/** Unix seconds range allowed by Conscribo, derived from today's date (RelationFilters.yaml:126). */
function timestampRange(today: string): { min: number; max: number } {
  const start = Date.parse(`${today}T00:00:00Z`);
  const tenYearsAgo = new Date(start);
  tenYearsAgo.setUTCFullYear(tenYearsAgo.getUTCFullYear() - 10);
  return {
    min: Math.floor(tenYearsAgo.getTime() / 1000),
    // End of today (UTC): anything later is in the future.
    max: Math.floor(start / 1000) + 86_399,
  };
}

export const RELATION_READ_TOOLS: readonly ToolDefinition[] = [
  defineTool({
    name: 'conscribo_list_entity_types',
    title: 'Entiteitstypes ophalen',
    description:
      'Lijst met entiteitstypes (soorten relaties, zoals persoon of bedrijf) in de ' +
      'contactenadministratie (GET relations/entityTypes/). Het resultaat staat onder `entityTypes`.',
    group: 'personal-read',
    inputSchema: z.object({}),
    // Spec EntityType.yaml:2-30: no parameters; response `entityTypes` (typeName, langSingular, ...).
    run: (_args, ctx) => ctx.client.call({ method: 'GET', path: 'relations/entityTypes/' }),
  }),

  defineTool({
    name: 'conscribo_get_field_definitions',
    title: 'Veldendefinities ophalen',
    description:
      'Veldendefinities (veldnaam, label, type, verplicht, mogelijke waarden) van een ' +
      'entiteitstype (GET relations/fieldDefinitions/{entityType}). Het resultaat staat onder `fields`.',
    group: 'personal-read',
    inputSchema: z.object({
      entityType: pathId.describe('Naam van het entiteitstype, bijvoorbeeld persoon.'),
    }),
    // Spec RelationFieldDefinition.yaml:2-21: path parameter entityType; response `fields` (:30-33).
    run: (args, ctx) =>
      ctx.client.call({
        method: 'GET',
        path: `relations/fieldDefinitions/${pathParam(args.entityType)}`,
      }),
  }),

  defineTool({
    name: 'conscribo_filter_relations',
    title: 'Relaties filteren',
    description:
      'Haalt relaties (contacten) op volgens filters (POST relations/filters/). Je geeft zelf op ' +
      'welke velden je wilt zien (`requestedFields`). Het resultaat staat onder `entities`, met ' +
      '`resultCount` als totaal. Persoonsgegevens worden door het privacyfilter verwijderd.',
    group: 'personal-read',
    inputSchema: z.object({
      entityType: pathId
        .optional()
        .describe('Entiteitstype van de relaties. Standaard bij Conscribo: persoon.'),
      requestedFields: z
        .array(fieldName)
        .min(1)
        .max(100)
        // Strict privacy: fields the filter would remove anyway are refused up front, so Conscribo
        // never even sends them.
        .superRefine((names, issue) => {
          const personal = names.filter((n) => isPersonalKey(n, undefined));
          if (personal.length > 0) {
            issue.addIssue({
              code: 'custom',
              message:
                `Persoonsvelden worden niet opgehaald: ${personal.join(', ')}. ` +
                'Vraag alleen niet-persoonlijke velden op, zoals code.',
            });
          }
        })
        .describe(
          'Veldnamen die in het resultaat moeten staan, bijvoorbeeld ["code"]. Persoonsvelden ' +
            '(naam, adres, e-mail, telefoon, geboortedatum, rekening) worden geweigerd.',
        ),
      filters: z.array(filterItem).max(50).optional().describe(filtersDescription),
      limit: limitField,
      offset: offsetField,
    }),
    // Spec RelationFilters.yaml:3-61: body {requestedFields (required), filters, entityType, limit<=1000,
    // offset}; response `resultCount` + `entities` (:136-153). Passed through; the registry sanitizes.
    run: (args, ctx) =>
      ctx.client.call({
        method: 'POST',
        path: 'relations/filters/',
        body: {
          requestedFields: args.requestedFields,
          ...(args.filters !== undefined ? { filters: args.filters } : {}),
          ...(args.entityType !== undefined ? { entityType: args.entityType } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
          ...(args.offset !== undefined ? { offset: args.offset } : {}),
        },
      }),
  }),

  defineTool({
    name: 'conscribo_filter_entities',
    title: 'Entiteiten filteren',
    description:
      'Haalt entiteiten op over alle entiteitstypes heen, gefilterd op gedeelde velden ' +
      '(POST relations/entities/filters/). Het resultaat staat onder `entities`, met ' +
      '`resultCount` als totaal. Persoonsgegevens worden door het privacyfilter verwijderd.',
    group: 'personal-read',
    inputSchema: z.object({
      filters: z.array(filterItem).min(1).max(50).describe(filtersDescription),
      limit: limitField,
      offset: offsetField,
    }),
    // Spec RelationFilters.yaml:63-109: body {filters, limit<=1000, offset}; `filters` is required by
    // the server (API/REQUIRED_ELEMENT_MISSING, :231). Response `resultCount` + `entities` (:202-219).
    run: (args, ctx) =>
      ctx.client.call({
        method: 'POST',
        path: 'relations/entities/filters/',
        body: {
          filters: args.filters,
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
          ...(args.offset !== undefined ? { offset: args.offset } : {}),
        },
      }),
  }),

  defineTool({
    name: 'conscribo_changed_entity_ids',
    title: 'Gewijzigde entiteiten ophalen',
    description:
      'Relatienummers (`code`) van entiteiten die sinds een Unix-timestamp zijn gewijzigd ' +
      '(GET relations/entities/changedIds/). De timestamp (in seconden) mag hoogstens 10 jaar ' +
      'terug liggen en niet in de toekomst. Het resultaat staat onder `entityIds`.',
    group: 'personal-read',
    inputSchema: z.object({
      timestamp: z
        .number()
        .int()
        .positive()
        .describe('Unix-timestamp in seconden; wijzigingen sinds dit moment.'),
    }),
    // Spec RelationFilters.yaml:110-134: query `timestamp` (integer, required, within the last 10 years);
    // response `entityIds` (:172-186).
    // SPEC-ONDUIDELIJK: the ChangedIdsRequest component (RelationFilters.yaml:110-134) has no HTTP
    // method; ConscriboAPI.yaml:146-150 maps it under `get`, and the query parameter implies GET.
    run: (args, ctx) => {
      const { min, max } = timestampRange(ctx.today());
      if (args.timestamp < min || args.timestamp > max) {
        throw new Error(TEN_YEARS_BACK_MESSAGE + ' en mag niet in de toekomst liggen.');
      }
      return ctx.client.call({
        method: 'GET',
        path: 'relations/entities/changedIds/',
        query: { timestamp: args.timestamp },
      });
    },
  }),

  defineTool({
    name: 'conscribo_get_groups',
    title: 'Groepen ophalen',
    description:
      'Entiteitsgroepen met hun leden (GET relations/groups/{groupId}/). Zonder `groupId` ' +
      'worden alle groepen opgehaald. Het resultaat staat onder `entityGroups`.',
    group: 'personal-read',
    inputSchema: z.object({
      groupId: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Id van de groep. Zonder id: alle groepen.'),
    }),
    // Spec EntityGroup.yaml:2-20: path parameter groupId (integer, described as optional); response
    // `entityGroups` (:120-131).
    // SPEC-ONDUIDELIJK: ConscriboAPI.yaml:151-155 only defines /relations/groups/{groupId}/ and
    // EntityGroup.yaml:10-15 has no `required: true` on the path parameter, although the description
    // (:13) calls it optional. The path without id (relations/groups/) is not in the spec; it is
    // assumed and allowlisted in multirequest.ts. Verify against a live account.
    run: (args, ctx) =>
      ctx.client.call({
        method: 'GET',
        path:
          args.groupId === undefined
            ? 'relations/groups/'
            : `relations/groups/${pathParam(args.groupId)}/`,
      }),
  }),

  defineTool({
    name: 'conscribo_list_event_reservations',
    title: 'Reserveringen van een evenement ophalen',
    description:
      'Reserveringen (deelnemers) van een evenement (GET events/{shortCode}/reservations/), ' +
      'optioneel gefilterd op status. Het resultaat staat onder `participants`. Namen, e-mailadressen ' +
      'en antwoorden van deelnemers worden door het privacyfilter verwijderd.',
    group: 'personal-read',
    inputSchema: z.object({
      shortCode: pathId.describe(
        'Korte code (of id) van het evenement, uit conscribo_list_events.',
      ),
      reservationStatus: z
        .enum([
          'reserved',
          'unconfirmed',
          'paymentPending',
          'definitive',
          'backupReserved',
          'backup',
          'cancelled',
        ])
        .optional()
        .describe('Filter op status. Standaard bij Conscribo: definitive.'),
    }),
    // Spec Events.yaml:54-116: path shortCode, query reservationStatus (enum, default definitive);
    // response `participants` (ActivityParticipant, :286-336).
    run: (args, ctx) =>
      ctx.client.call({
        method: 'GET',
        path: `events/${pathParam(args.shortCode)}/reservations/`,
        query: { reservationStatus: args.reservationStatus },
      }),
  }),
];
