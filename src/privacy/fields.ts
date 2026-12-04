/**
 * Personal-data fields that must never reach the MCP client.
 *
 * Derived from the Conscribo OpenAPI spec (spec/components/*.yaml, API version 1.20260414).
 * Matching is done on a *normalized* key: lower-cased with `_`, `-` and trailing digits removed, so
 * `postal_code_pri`, `postalCodePri` and `Postal-Code-Pri` all normalize to `postalcodepri`.
 *
 * Three mechanisms:
 *  1. PERSONAL_FIELDS: exact (normalized) key names, each with the schema it comes from.
 *  2. PERSONAL_KEY_PATTERNS: patterns for account-defined relation fields. Relation/Entity
 *     objects have NO fixed properties in the spec (only additionalProperties), so the field
 *     names differ per Conscribo administration. A name list can never be complete there;
 *     the real protection for relations is that the relation tools are not registered unless
 *     CONSCRIBO_ENABLE_PERSONAL_DATA=true.
 *  3. PERSONAL_VALUE_SHAPES: bank-account and file objects, under whatever key they appear.
 *
 * Deliberately KEPT visible (identifiers and business text): relationNr, code, entityId,
 * transactionId/Nr, invoiceId/Nr, accountNr, accountName, amounts, vat fields, reference,
 * description, event/segment names, field-definition metadata, userDisplayName (API user).
 *
 * When a key matches, the whole value (including nested objects) is removed.
 */

export interface PersonalField {
  /** Key as it appears in the spec (documentation + tests). */
  readonly key: string;
  /** Where the spec defines it. */
  readonly source: string;
  /** Optional extra condition on the value; when absent the key is always removed. */
  readonly when?: (value: unknown) => boolean;
}

/** Activity.participantFields is an array of field definitions; any other shape is personal. */
const isNotArray = (v: unknown): boolean => !Array.isArray(v);

export const PERSONAL_FIELDS: readonly PersonalField[] = [
  // --- Credentials / secrets (Sessions.yaml) ---
  { key: 'sessionId', source: 'Sessions: POST /sessions/ response' },
  { key: 'passPhrase', source: 'Sessions: POST /sessions/ request' },
  { key: 'twoFaCode', source: 'Sessions: POST /sessions/ request' },

  // --- Relation / Entity generic fields (Relation.yaml, docs "Relations") ---
  { key: 'naam', source: 'Relation/Entity: always present, (last) name' },
  { key: 'display_name', source: 'Relation/Entity shared field: full name' },
  { key: 'selector', source: 'Relation/Entity shared field: "123: Jack Johnson"' },
  { key: 'street_pri', source: 'Relation/Entity shared field' },
  { key: 'street_sec', source: 'Relation/Entity shared field' },
  { key: 'street_ter', source: 'Relation/Entity shared field' },
  { key: 'housenumber_pri', source: 'Relation/Entity shared field' },
  { key: 'housenumber_sec', source: 'Relation/Entity shared field' },
  { key: 'housenumber_ter', source: 'Relation/Entity shared field' },
  { key: 'housenumber_ext_pri', source: 'Relation/Entity shared field' },
  { key: 'housenumber_ext_sec', source: 'Relation/Entity shared field' },
  { key: 'housenumber_ext_ter', source: 'Relation/Entity shared field' },
  { key: 'postal_code_pri', source: 'Relation/Entity shared field' },
  { key: 'postal_code_sec', source: 'Relation/Entity shared field' },
  { key: 'postal_code_ter', source: 'Relation/Entity shared field' },
  { key: 'city_pri', source: 'Relation/Entity shared field' },
  { key: 'city_sec', source: 'Relation/Entity shared field' },
  { key: 'city_ter', source: 'Relation/Entity shared field' },
  { key: 'country', source: 'Relation/Entity shared field' },
  { key: 'postal_address', source: 'Relation/Entity shared field: formatted address' },
  { key: 'email', source: 'Relation/Entity shared field: primary e-mail' },
  { key: 'account', source: 'Relation/Entity shared field: primary bank account (BankAccount)' },
  { key: 'date_of_birth', source: 'Relation filter example (FilterOfTypeDate)' },

  // --- Bank accounts (FieldOfTypeBankAccount, DeclarationMessage.bankAccount) ---
  { key: 'iban', source: 'FieldOfTypeBankAccount / DeclarationMessage.bankAccount' },
  { key: 'bic', source: 'FieldOfTypeBankAccount / DeclarationMessage.bankAccount' },
  { key: 'bankAccount', source: 'DeclarationMessage: iban, bic, account holder name' },

  // --- Files / attachments (FieldOfTypeFile, DeclarationMessage.attachment) ---
  { key: 'attachment', source: 'DeclarationMessage: base64 receipt' },
  { key: 'contents', source: 'FieldOfTypeFile / DeclarationMessage.attachment' },
  { key: 'fileName', source: 'FieldOfTypeFile / DeclarationMessage.attachment' },
  { key: 'remarks', source: 'DeclarationMessage: free text' },

  // --- Event participants (Events.yaml, ActivityParticipant) ---
  { key: 'contactName', source: 'ActivityParticipant: participant name' },
  { key: 'contactEmail', source: 'ActivityParticipant: participant e-mail' },
  { key: 'registrationCode', source: 'ActivityParticipant: per-person reservation code' },
  {
    key: 'participantFields',
    source:
      'ActivityParticipant: per-person answers (map). Activity.participantFields is an ARRAY of field definitions and is kept.',
    when: isNotArray,
  },

  // --- Invoices (Invoice.yaml) ---
  { key: 'paymentUrl', source: 'Invoice: per-recipient payment link (capability URL)' },
  { key: 'extraComments', source: 'Invoice POST body: text addressed to recipient' },
  { key: 'internalComments', source: 'Invoice POST body: internal notes about recipient' },
];

export interface PersonalKeyPattern {
  readonly pattern: RegExp;
  readonly reason: string;
}

/**
 * Patterns on the normalized key, for account-defined relation fields and event answers.
 * Checked against every key; verified not to match any non-personal key in the spec
 * (see test/privacy/fields.test.ts).
 */
export const PERSONAL_KEY_PATTERNS: readonly PersonalKeyPattern[] = [
  {
    pattern: /^(first|last|middle|full|given|family|display|contact|sur|nick)name$/,
    reason: 'name',
  },
  { pattern: /^(voor|achter|roep|geboorte|meisjes)naam$/, reason: 'name (nl)' },
  { pattern: /^(tussenvoegsel|voorletters|initialen|initials)$/, reason: 'name part' },
  {
    pattern: /^(street|straat|housenumber|huisnummer|postalcode|postcode|zipcode|city|woonplaats)/,
    reason: 'address',
  },
  { pattern: /(address|adres)/, reason: 'address / e-mail address' },
  { pattern: /e?mail/, reason: 'e-mail' },
  { pattern: /(phone|telefoon|telefon|mobiel|mobile|gsm)/, reason: 'phone' },
  { pattern: /^tel(nr|nummer)?$/, reason: 'phone (abbreviated)' },
  { pattern: /(birth|geboorte|gebdat)/, reason: 'date/place of birth' },
  { pattern: /^(gender|geslacht|sex)$/, reason: 'gender' },
  {
    pattern: /(iban|^rekening|bankrekening|tenaamstelling|accountholder)/,
    reason: 'bank account',
  },
  { pattern: /^(bsn|burgerservicenummer|passport|paspoort|idnumber)$/, reason: 'national id' },
];

export interface PersonalValueShape {
  /** Normalized keys the object may contain; any other key means it is not this shape. */
  readonly allowed: readonly string[];
  /** At least one of these normalized keys must be present. */
  readonly marker: readonly string[];
  readonly reason: string;
}

/**
 * Objects that are personal because of WHAT they are, whatever the key that holds them is called.
 * Relation fields are named per administration (e.g. `rekening_penningmeester`), but bank-account
 * and file fields have a fixed object shape in the spec. Only an object whose keys all belong to
 * the shape matches, so a whole relation that merely has an `iban` field is not removed (its
 * `iban` key is removed by the patterns instead).
 */
export const PERSONAL_VALUE_SHAPES: readonly PersonalValueShape[] = [
  {
    allowed: ['iban', 'bic', 'name'],
    marker: ['iban'],
    reason: 'bank account field (Relation.yaml FieldOfTypeBankAccount: iban, bic, holder name)',
  },
  {
    allowed: ['fileid', 'filename', 'contents'],
    marker: ['fileid', 'filename'],
    reason: 'file field (Relation.yaml FieldOfTypeFile: uploaded document of a person)',
  },
];

/**
 * Lower-case, drop `_`/`-` and trailing digits, so numbered custom fields (`voornaam_2`,
 * `email2`, `naam_3`) hit the same rules as the base field.
 * Over-matching (e.g. a future `mailingList` field) is accepted: filtering too much is the safe side.
 */
export const normalizeKey = (key: string): string =>
  key.toLowerCase().replace(/[_-]/g, '').replace(/\d+$/, '');
