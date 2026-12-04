import * as z from 'zod';
import { pathParam } from '../client/http.js';
import { isoDate } from './common.js';
import { defineTool, type ToolDefinition } from './types.js';

const WRITE_NOTICE = 'LET OP: dit WIJZIGT de echte administratie in Conscribo. ';

// Path-safe identifier; deliberately identical to the multirequest allowlist segment (`P`).
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const idField = (what: string) =>
  z.string().regex(ID_PATTERN, 'Alleen letters, cijfers, _ en - (1 tot 64 tekens)').describe(what);

const accountNr = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,30}$/, 'Ongeldig rekeningnummer')
  .describe('Grootboekrekeningnummer (zie conscribo_list_accounts).');
const vatCode = z.string().min(1).max(2).describe('Btw-code (zie conscribo_list_vat_codes).');
const money = z.number().finite();

// Keys that must never travel in a body, and JS prototype names.
const FORBIDDEN_KEYS = new Set([
  'userName',
  'passPhrase',
  'twoFaCode',
  '__proto__',
  'constructor',
  'prototype',
]);

/** Relation field values: JSON primitives only (see SPEC-ONDUIDELIJK in the relation tools). */
const fieldKey = z
  .string()
  .regex(/^[A-Za-z0-9_]{1,64}$/, 'Veldnaam: alleen letters, cijfers en _ (1 tot 64 tekens)')
  .refine((k) => !FORBIDDEN_KEYS.has(k), 'Deze veldnaam is niet toegestaan');
const fieldValue = z.union([z.string().max(10_000), z.number().finite(), z.boolean(), z.null()]);
const fieldsRecord = z.record(fieldKey, fieldValue);

const relationIds = z
  .array(idField('Relatienummer (code).'))
  .min(1)
  .max(500)
  .describe('Relatienummers (codes), 1 tot 500 stuks.');
const groupId = z.number().int().positive().describe('Groep-ID (geheel getal).');

// --- Financial -------------------------------------------------------------------------------

const transactionRow = z
  .object({
    accountNr,
    amount: money.describe('Bedrag van de regel, exclusief btw.'),
    side: z.enum(['credit', 'debet']).describe("Zijde: 'credit' of 'debet' (let op de spelling)."),
    reference: z.string().max(30).optional().describe('Externe referentie (max 30 tekens).'),
    description: z.string().max(1000).optional().describe('Omschrijving van de regel.'),
    relationNr: idField('Relatienummer van de regel.').optional(),
    vatCode: vatCode.optional(),
    vatAmount: money
      .optional()
      .describe('Btw-bedrag (zie spec: abs(amount) heeft dezelfde zijde).'),
  })
  .strict();

// SPEC-ONDUIDELIJK: Transaction.yaml:134 and :180 (PostFinancialTransactionRequest and
// PatchFinancialTransactionRequest) reference a single TransactionRow object for `transactionRows`,
// while the Transaction object (Transaction.yaml:287-289 and its example :293-314) has an array of at
// least 2 rows. We follow the example: an array with at least 2 rows.
const transactionRows = z
  .array(transactionRow)
  .min(2)
  .describe(
    'Transactieregels (minimaal 2, samen in balans). Bij een wijziging moeten ALLE regels worden meegegeven.',
  );

const transactionBody = {
  // SPEC-ONDUIDELIJK: Transaction.yaml:110-136 does not mark `date`/`transactionRows` as required;
  // we require both because a booking without date or rows cannot be valid.
  date: isoDate.describe('Transactiedatum (yyyy-mm-dd).'),
  transactionNr: z.string().min(1).max(30).optional().describe('Transactienummer (max 30 tekens).'),
  transactionRows,
};

const invoiceProductRow = z
  .object({
    productCode: z.string().min(1).max(64).describe('Factuurproductcode uit de administratie.'),
    quantity: money.describe('Aantal (kommagetallen en negatieve waarden toegestaan).'),
    description: z.string().max(2000).optional().describe('Overschrijft de tekst op de factuur.'),
    amountExclVat: money.optional().describe('Overschrijft het bedrag per product, excl. btw.'),
    vatCode: vatCode.optional(),
  })
  .strict();
const invoiceFreeRow = z
  .object({
    accountNr,
    quantity: money.describe('Aantal (kommagetallen en negatieve waarden toegestaan).'),
    description: z.string().max(2000).describe('Tekst op de factuurregel.'),
    amountExclVat: money.describe('Bedrag per eenheid, excl. btw.'),
    vatCode: vatCode.optional(),
    vatAmount: money.optional().describe('Berekend btw-bedrag (voor een vaste bruto-uitkomst).'),
  })
  .strict();

export const FINANCIAL_WRITE_TOOLS: readonly ToolDefinition[] = [
  defineTool({
    name: 'conscribo_create_transaction',
    title: 'Transactie boeken',
    description:
      WRITE_NOTICE +
      'Boekt een nieuwe transactie in het grootboek (POST financial/transactions/). Geef datum en ' +
      'minimaal 2 regels (rekening, bedrag, zijde credit/debet). Voor facturen: gebruik ' +
      'conscribo_create_invoice. Antwoord: transactionId en transactionNr.',
    group: 'write',
    inputSchema: z.object(transactionBody).strict(),
    // Transaction.yaml:110-138 (request body), :222-238 (ReplaceTransactionOk).
    run: (args, ctx) =>
      ctx.client.call({
        method: 'POST',
        path: 'financial/transactions/',
        body: {
          date: args.date,
          transactionNr: args.transactionNr,
          transactionRows: args.transactionRows,
        },
      }),
  }),
  defineTool({
    name: 'conscribo_update_transaction',
    title: 'Transactie wijzigen',
    description:
      WRITE_NOTICE +
      'Wijzigt een bestaande transactie (PATCH financial/transactions/{transactionId}). ' +
      'DESTRUCTIEF: de transactie moet VOLLEDIG worden opgegeven; regels die je weglaat worden ' +
      'VERWIJDERD, en een gewijzigde regel wordt verwijderd en opnieuw toegevoegd. Haal de ' +
      'transactie eerst op met conscribo_get_transactions en stuur alle regels mee.',
    group: 'write',
    destructive: true,
    inputSchema: z
      .object({
        transactionId: z.number().int().positive().describe('ID van de te wijzigen transactie.'),
        ...transactionBody,
      })
      .strict(),
    // Transaction.yaml:141-186 (PATCH description incl. removal of omitted rows).
    // SPEC-ONDUIDELIJK: Transaction.yaml:160 names the path parameter `id` (type string) while the
    // error table (:250) says `transactionId`; we send the numeric transaction id in the path.
    run: (args, ctx) =>
      ctx.client.call({
        method: 'PATCH',
        path: `financial/transactions/${pathParam(args.transactionId)}`,
        body: {
          date: args.date,
          transactionNr: args.transactionNr,
          transactionRows: args.transactionRows,
        },
      }),
  }),
  defineTool({
    name: 'conscribo_create_invoice',
    title: 'Factuur aanmaken',
    description:
      WRITE_NOTICE +
      'Maakt een factuur aan (POST financial/invoices/) en daarmee ook een transactie in het ' +
      'grootboek. Elke regel is OF een productregel (productCode + quantity) OF een vrije regel ' +
      '(accountNr + quantity + description + amountExclVat). Antwoord: invoiceId, invoiceNr, ' +
      'transactionId en transactionNr.',
    group: 'write',
    inputSchema: z
      .object({
        invoiceDate: isoDate.describe('Factuurdatum (yyyy-mm-dd).'),
        relationNr: idField('Relatienummer (code) van de ontvanger.').optional(),
        invoiceNr: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe('Factuurnummer; zonder wordt het automatisch gegenereerd.'),
        invoiceExpiryDate: isoDate
          .optional()
          .describe('Vervaldatum (yyyy-mm-dd); niet vóór de factuurdatum.'),
        extraComments: z.string().max(5000).optional().describe('Extra tekst op de factuur.'),
        internalComments: z
          .string()
          .max(5000)
          .optional()
          .describe('Interne opmerking (niet zichtbaar voor de ontvanger).'),
        createPaymentPage: z
          .boolean()
          .optional()
          .describe('Betaalpagina aanmaken (standaard: instelling van de administratie).'),
        invoiceRows: z
          .array(z.union([invoiceProductRow, invoiceFreeRow]))
          .min(1)
          .max(200)
          .describe('Factuurregels (productregels of vrije regels).'),
      })
      .strict()
      .refine((v) => v.invoiceExpiryDate === undefined || v.invoiceExpiryDate >= v.invoiceDate, {
        message: 'invoiceExpiryDate mag niet voor invoiceDate liggen',
        path: ['invoiceExpiryDate'],
      }),
    // Invoice.yaml:70-122 (request body), :153-176 (PostInvoiceOk).
    // SPEC-ONDUIDELIJK: Invoice.yaml:112-115 gives `invoiceRows` as anyOf of ONE product row or ONE free
    // row, while the Invoice object (Invoice.yaml:275) has an array. We follow the Invoice object: an array.
    // SPEC-ONDUIDELIJK: Invoice.yaml:90 marks only `invoiceDate` as required; `relationNr` stays optional.
    run: (args, ctx) =>
      ctx.client.call({
        method: 'POST',
        path: 'financial/invoices/',
        body: {
          invoiceDate: args.invoiceDate,
          relationNr: args.relationNr,
          invoiceNr: args.invoiceNr,
          invoiceExpiryDate: args.invoiceExpiryDate,
          extraComments: args.extraComments,
          internalComments: args.internalComments,
          createPaymentPage: args.createPaymentPage,
          invoiceRows: args.invoiceRows,
        },
      }),
  }),
  defineTool({
    name: 'conscribo_post_declaration',
    title: 'Declaratie indienen',
    description:
      WRITE_NOTICE +
      'Zet een declaratie (bonnetje) met bijlage in de crediteuren-inbox (POST ' +
      'financial/declarationmessage/). Een financieel gebruiker kan er daarna een crediteur van ' +
      'maken. De bijlage is base64; het bedrag is in CENTEN (1250 = € 12,50). Het IBAN moet zonder ' +
      'spaties en in hoofdletters.',
    group: 'write',
    inputSchema: z
      .object({
        attachment: z
          .object({
            contents: z
              .string()
              .min(1)
              .max(15_000_000)
              .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Geen geldige base64')
              .describe('Inhoud van het bestand, base64-gecodeerd.'),
            fileName: z
              .string()
              .min(1)
              .max(255)
              .regex(/^[^/\\\0]+$/, 'Bestandsnaam mag geen pad bevatten')
              .describe('Bestandsnaam met extensie.'),
          })
          .strict(),
        amount: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Bedrag in centen, geheel getal (1250 = € 12,50).'),
        remarks: z.string().max(2000).optional().describe('Opmerking bij de declaratie.'),
        accountNr: accountNr.optional(),
        relationCode: idField('Relatienummer (code).').optional(),
        bankAccount: z
          .object({
            iban: z
              .string()
              .regex(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/, 'IBAN zonder spaties, hoofdletters')
              .describe('IBAN.'),
            bic: z
              .string()
              .regex(/^[A-Z0-9]{8}([A-Z0-9]{3})?$/, 'Ongeldige BIC')
              .optional()
              .describe('BIC (optioneel).'),
            name: z
              .string()
              .min(1)
              .max(32)
              .optional()
              .describe('Naam rekeninghouder (max 32 tekens).'),
          })
          .strict()
          .optional(),
      })
      .strict(),
    // DeclarationMessage.yaml:12-55 (request body); response 200 has no body schema (:63-64).
    // SPEC-ONDUIDELIJK: DeclarationMessage.yaml:23 gives `contents` the type `string/base64`, which is not
    // an OpenAPI type; sent as a plain base64 string.
    // SPEC-ONDUIDELIJK: DeclarationMessage.yaml:18-29 does not mark `attachment` itself as required
    // (only its contents/fileName); we require it because the call is documented as a file upload.
    // SPEC-ONDUIDELIJK: DeclarationMessage.yaml:30-32 says `amount` is a `number` in cents; we only accept
    // positive integers.
    run: (args, ctx) =>
      ctx.client.call({
        method: 'POST',
        path: 'financial/declarationmessage/',
        body: {
          attachment: args.attachment,
          amount: args.amount,
          remarks: args.remarks,
          accountNr: args.accountNr,
          relationCode: args.relationCode,
          bankAccount: args.bankAccount,
        },
      }),
  }),
];

// --- Relations -------------------------------------------------------------------------------

const FIELDS_NOTE =
  'fields: object met veldnaam -> waarde (tekst, getal, true/false of null); de veldnamen hangen af ' +
  'van het entiteitstype (zie conscribo_get_field_definitions). Datums als yyyy-mm-dd, meerkeuze als ' +
  'bitmasker (geheel getal). Bestands- en bankrekeningvelden (objecten) worden niet ondersteund.';

// SPEC-ONDUIDELIJK: Relation.yaml:337 (FieldOfTypeFile) and :353 (FieldOfTypeBankAccount) define as objects, but we only accept JSON primitives as field values (privacy and safety choice).

export const RELATION_WRITE_TOOLS: readonly ToolDefinition[] = [
  defineTool({
    name: 'conscribo_create_relation',
    title: 'Relatie aanmaken',
    description:
      WRITE_NOTICE +
      'Maakt een nieuwe relatie (contact) aan (POST relations/). Verplichte velden in `fields`: ' +
      `'code' en 'naam'. ${FIELDS_NOTE} Antwoord: de code van de relatie.`,
    group: 'personal-write',
    inputSchema: z
      .object({
        entityType: idField('Entiteitstype (zie conscribo_list_entity_types).'),
        fields: fieldsRecord,
      })
      .strict()
      .refine((v) => 'code' in v.fields && 'naam' in v.fields, {
        message: "fields moet 'code' en 'naam' bevatten",
        path: ['fields'],
      }),
    // Relation.yaml:76-119 (request body; required fields code and naam at :99), :197-208 (response).
    // SPEC-ONDUIDELIJK: Relation.yaml:115 lists `example:` with no content, so there is no example
    // body to compare against; the shape follows the schema.
    run: (args, ctx) =>
      ctx.client.call({
        method: 'POST',
        path: 'relations/',
        body: { entityType: args.entityType, fields: args.fields },
      }),
  }),
  defineTool({
    name: 'conscribo_update_relation',
    title: 'Relatie wijzigen',
    description:
      WRITE_NOTICE +
      'Wijzigt velden van een relatie (PATCH relations/{relationNr}). Overschrijft de opgegeven ' +
      "velden. In `fields` moet de sleutel staan waarmee de relatie wordt gevonden: 'code', of de " +
      'veldnaam uit keyFieldName (een veld met uitsluitend unieke waarden). ' +
      FIELDS_NOTE,
    group: 'personal-write',
    destructive: true,
    inputSchema: z
      .object({
        relationNr: idField('Relatienummer (code) van de te wijzigen relatie.'),
        keyFieldName: fieldKey
          .optional()
          .describe("Alternatieve zoeksleutel (standaard 'code'); moet ook in fields staan."),
        fields: fieldsRecord,
      })
      .strict()
      .refine((v) => (v.keyFieldName ?? 'code') in v.fields, {
        message: 'fields moet een waarde bevatten voor keyFieldName (standaard code)',
        path: ['fields'],
      }),
    // Relation.yaml:121-170 (request body; key must be present in fields at :152).
    // SPEC-ONDUIDELIJK: Relation.yaml:131 has a path `relationNr` and also requires the key value in
    // `fields`; unclear which one wins when they differ. We send both as given.
    run: (args, ctx) =>
      ctx.client.call({
        method: 'PATCH',
        path: `relations/${pathParam(args.relationNr)}`,
        body: { keyFieldName: args.keyFieldName, fields: args.fields },
      }),
  }),
  defineTool({
    name: 'conscribo_delete_relation',
    title: 'Relatie verwijderen',
    description:
      WRITE_NOTICE +
      'VERWIJDERT een relatie definitief (DELETE relations/{relationNr}). Een relatie die al in de ' +
      'administratie wordt gebruikt kan niet worden verwijderd; archiveren (conscribo_archive_relations) ' +
      'is meestal beter. Niet ongedaan te maken.',
    group: 'personal-write',
    destructive: true,
    inputSchema: z
      .object({ relationNr: idField('Relatienummer (code) van de te verwijderen relatie.') })
      .strict(),
    // Relation.yaml:172-195 (path parameter relationNr; no request body).
    run: (args, ctx) =>
      ctx.client.call({ method: 'DELETE', path: `relations/${pathParam(args.relationNr)}` }),
  }),
  defineTool({
    name: 'conscribo_archive_relations',
    title: 'Relaties archiveren',
    description:
      WRITE_NOTICE +
      'Archiveert relaties in een archiefgroep (POST relations/archive/). DESTRUCTIEF: koppelingen ' +
      'met andere relaties en lidmaatschappen van andere groepen worden verbroken en ' +
      'privacygevoelige gegevens worden gewist volgens de instellingen van de administratie. ' +
      'Antwoord: numSuccess, failed (per relatienummer) en numClearedInformation.',
    group: 'personal-write',
    destructive: true,
    inputSchema: z
      .object({
        archiveGroupId: z
          .number()
          .int()
          .positive()
          .describe('ID van de archiefgroep (type archive).'),
        relationIds,
      })
      .strict(),
    // EntityGroup.yaml:83-118 (request body), :230-253 (ArchiveGroupMembersOk).
    run: (args, ctx) =>
      ctx.client.call({
        method: 'POST',
        path: 'relations/archive/',
        body: { archiveGroupId: args.archiveGroupId, relationIds: args.relationIds },
      }),
  }),
  defineTool({
    name: 'conscribo_add_group_members',
    title: 'Groepsleden toevoegen',
    description:
      WRITE_NOTICE +
      'Voegt relaties toe aan een universele groep (POST relations/groups/{groupId}/members/). ' +
      'Antwoord: numSuccess en failed (per relatienummer een foutmelding).',
    group: 'personal-write',
    inputSchema: z.object({ groupId, relationIds }).strict(),
    // EntityGroup.yaml:21-52 (request body relationIds, :43), :151-173 (PostEntityGroupMembersOk).
    run: (args, ctx) =>
      ctx.client.call({
        method: 'POST',
        path: `relations/groups/${pathParam(args.groupId)}/members/`,
        body: { relationIds: args.relationIds },
      }),
  }),
  defineTool({
    name: 'conscribo_remove_group_members',
    title: 'Groepsleden verwijderen',
    description:
      WRITE_NOTICE +
      'Haalt relaties uit een groep (DELETE relations/groups/{groupId}/members/). De relaties zelf ' +
      'blijven bestaan. Antwoord: numSuccess en failed (per relatienummer).',
    group: 'personal-write',
    destructive: true,
    inputSchema: z.object({ groupId, relationNrs: relationIds }).strict(),
    // EntityGroup.yaml:53-82 (query `relationNrs`, form + explode:false, :69-80), :191-212.
    // SPEC-ONDUIDELIJK: EntityGroup.yaml:74 types the `relationNrs` query items as integer, while
    // relation nrs are strings elsewhere (POST body relationIds, :43-46); we send them as strings.
    run: (args, ctx) =>
      ctx.client.call({
        method: 'DELETE',
        path: `relations/groups/${pathParam(args.groupId)}/members/`,
        query: { relationNrs: args.relationNrs },
      }),
  }),
];
