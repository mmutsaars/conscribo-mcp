import { describe, expect, it } from 'vitest';
import {
  normalizeKey,
  PERSONAL_FIELDS,
  PERSONAL_KEY_PATTERNS,
  type PersonalField,
} from '../../src/privacy/fields.js';
import { isPersonalKey, sanitize } from '../../src/privacy/sanitize.js';

/** A value that satisfies the field's `when` predicate (if any). */
const valueFor = (field: PersonalField): unknown =>
  field.when === undefined ? 'Testwaarde' : { dieet: 'vegetarisch' };

describe('PERSONAL_FIELDS', () => {
  describe.each(PERSONAL_FIELDS)('$key', (field) => {
    const value = valueFor(field);

    it('is removed at top level', () => {
      const result = sanitize({ [field.key]: value, id: 1 });
      expect(result.data).toEqual({ id: 1 });
      expect(result.removed).toEqual([field.key]);
    });

    it('is removed when nested in an object inside an array', () => {
      const result = sanitize({
        transactions: [{ transactionRows: [{ [field.key]: value, amount: 10 }] }],
      });
      expect(result.data).toEqual({ transactions: [{ transactionRows: [{ amount: 10 }] }] });
      expect(result.removed).toEqual([field.key]);
    });

    it('is removed when its value is itself an object', () => {
      const result = sanitize({ [field.key]: { nested: { deeper: 'Testwaarde' } }, id: 1 });
      expect(result.data).toEqual({ id: 1 });
      expect(result.removed).toEqual([field.key]);
    });
  });

  describe('participantFields (conditional on a plain object value)', () => {
    it('is KEPT when it is an array of Activity field definitions', () => {
      const definitions = [{ name: 'dieet', label: 'Dieet', fieldType: 'text', position: 1 }];
      const result = sanitize({ participantFields: definitions });
      expect(result.data).toEqual({ participantFields: definitions });
      expect(result.removed).toEqual([]);
    });

    it('is REMOVED when it is a per-person answers map', () => {
      const result = sanitize({ participantFields: { dieet: 'vegetarisch' }, id: 1 });
      expect(result.data).toEqual({ id: 1 });
      expect(result.removed).toEqual(['participantFields']);
    });
  });

  describe('key variants', () => {
    it.each(['postal_code_pri', 'postalCodePri', 'POSTAL-CODE-PRI'])(
      'removes %s (postal code variant)',
      (key) => {
        const result = sanitize({ [key]: '1234 AB', id: 1 });
        expect(result.data).toEqual({ id: 1 });
        expect(result.removed).toEqual([key]);
      },
    );

    it.each(['contactemail', 'ContactEmail'])('removes %s (contact e-mail variant)', (key) => {
      const result = sanitize({ [key]: 'test@example.invalid', id: 1 });
      expect(result.data).toEqual({ id: 1 });
      expect(result.removed).toEqual([key]);
    });
  });

  it('normalizes keys by lower-casing and removing _ and -', () => {
    expect(normalizeKey('Postal-Code_Pri')).toBe('postalcodepri');
  });
});

/** Example relation keys per PERSONAL_KEY_PATTERNS reason. Every pattern must have at least 2. */
const PATTERN_EXAMPLES: Readonly<Record<string, readonly string[]>> = {
  name: ['first_name', 'contact_name'],
  'name (nl)': ['voornaam', 'achternaam'],
  'name part': ['tussenvoegsel', 'voorletters'],
  address: ['straat_2', 'huisnummer', 'zipcode'],
  'address / e-mail address': ['adres_werk', 'billing_address'],
  'e-mail': ['email_2', 'e_mail_ouders', 'mailadres'],
  phone: ['telefoon_mobiel', 'phone_home'],
  'phone (abbreviated)': ['tel', 'telnr_2'],
  'date/place of birth': ['geboortedatum', 'birth_place'],
  gender: ['geslacht', 'sex'],
  'bank account': ['iban_2', 'rekeningnummer'],
  'national id': ['bsn', 'paspoort'],
};

describe('PERSONAL_KEY_PATTERNS', () => {
  it('has example keys for every pattern and no stale examples', () => {
    expect(Object.keys(PATTERN_EXAMPLES).sort()).toEqual(
      PERSONAL_KEY_PATTERNS.map((p) => p.reason).sort(),
    );
  });

  describe.each(PERSONAL_KEY_PATTERNS)('$reason', (entry) => {
    const examples = PATTERN_EXAMPLES[entry.reason] ?? [];

    it('has at least 2 example keys', () => {
      expect(examples.length).toBeGreaterThanOrEqual(2);
    });

    it.each(examples)('matches %s and matches this pattern', (key) => {
      expect(entry.pattern.test(normalizeKey(key))).toBe(true);
      expect(isPersonalKey(key, 'Testwaarde')).toBe(true);
    });

    it.each(examples)('removes %s from a relation-like object', (key) => {
      const result = sanitize({ code: '1001', [key]: 'Testwaarde' });
      expect(result.data).toEqual({ code: '1001' });
      expect(result.removed).toEqual([key]);
    });
  });
});

/** Non-personal keys that must survive unchanged. */
const KEEP = [
  'relationNr',
  'code',
  'entityId',
  'entity_type',
  'transactionId',
  'transactionNr',
  'transactionRows',
  'accountNr',
  'accountName',
  'amount',
  'amountExclVat',
  'amountVat',
  'openAmount',
  'openAmountMsg',
  'vatCode',
  'vatAmount',
  'side',
  'reference',
  'description',
  'date',
  'invoiceId',
  'invoiceNr',
  'invoiceDate',
  'invoiceExpiryDate',
  'invoiceRows',
  'productCode',
  'quantity',
  'state',
  'status',
  'file',
  'id',
  'nrTransactions',
  'nrInvoices',
  'resultCount',
  'responseMessages',
  'message',
  'hint',
  'secsToLogout',
  'userDisplayName',
  'shortcode',
  'baseConfiguration',
  'name',
  'location',
  'informationLink',
  'startDateTime',
  'stopDateTime',
  'segments',
  'label',
  'fieldType',
  'fieldName',
  'sharedFieldName',
  'possibleValues',
  'type',
  'usage',
  'usedForCredit',
  'usedForDebit',
  'parent',
  'percentage',
  'sectionToPay',
  'sectionToReceive',
  'isReverseChargeGroup',
  'members',
  'entityIds',
  'Request.sequence',
  'Request.HTTPStatusCode',
  'segmentInfo',
  'entryTime',
] as const;

describe('non-personal keys are kept', () => {
  it.each(KEEP)('keeps %s unchanged', (key) => {
    const value = { v: 1, list: ['x', 'y'] };
    const result = sanitize({ [key]: value });
    expect(result.data).toEqual({ [key]: value });
    expect(result.removed).toEqual([]);
  });
});

describe('regression: gaps found in review', () => {
  it.each([
    'voornaam_2',
    'achternaam_2',
    'naam_2',
    'naam2',
    'bsn_2',
    'geslacht_2',
    'voornaam2',
    'telefonnummer',
    'telefon',
    'tel',
    'telnr',
    'geb_datum',
    'gebdatum',
    'surname',
    'nickname',
    'rekening_2',
    'rekening',
  ])('removes custom relation key %s', (key) => {
    expect(isPersonalKey(key, 'x')).toBe(true);
  });

  it.each([['vegetarisch'], [null], [42], [{ dieet: 'vegetarisch' }]])(
    'removes participantFields when it is not an array (%j)',
    (value) => {
      expect(isPersonalKey('participantFields', value)).toBe(true);
    },
  );

  it('keeps participantFields when it is the Activity field-definition array', () => {
    expect(isPersonalKey('participantFields', [{ name: 'dieet', label: 'Dieet' }])).toBe(false);
  });

  it.each(['hotel', 'title', 'total', 'telling'])('does not remove unrelated key %s', (key) => {
    expect(isPersonalKey(key, 'x')).toBe(false);
  });
});

describe('PERSONAL_VALUE_SHAPES (bank-account and file objects under any key)', () => {
  it('removes a bank-account object under a custom key, including the holder name', () => {
    const { data, removed } = sanitize({
      code: 7,
      rekening_penningmeester: {
        iban: 'XX00TEST0000000000',
        bic: 'TESTXX00',
        name: 'Jan Testpersoon',
      },
      betaalgegevens: { iban: 'XX00TEST0000000000' },
    });
    expect(data).toEqual({ code: 7 });
    expect(removed).toEqual(['betaalgegevens', 'rekening_penningmeester']);
  });

  it('removes a file object under a custom key', () => {
    const { data } = sanitize({
      code: 7,
      pasfoto: { fileId: 12, fileName: 'jan.jpg' },
      scan: { fileId: 3 },
    });
    expect(data).toEqual({ code: 7 });
  });

  it('keeps objects that merely contain a name or an extra key', () => {
    const group = { id: 1, name: 'Bestuur' };
    const ledger = { accountNr: '1000', name: 'Kas' };
    const relation = { code: 7, iban: 'XX00TEST0000000000', lidnummer: 12 };
    expect(sanitize({ group, ledger }).data).toEqual({ group, ledger });
    // The relation stays; only its iban key goes (pattern).
    expect(sanitize({ relation }).data).toEqual({ relation: { code: 7, lidnummer: 12 } });
    expect(sanitize({ leeg: {}, alleenNaam: { name: 'x' } }).data).toEqual({
      leeg: {},
      alleenNaam: { name: 'x' },
    });
  });
});
