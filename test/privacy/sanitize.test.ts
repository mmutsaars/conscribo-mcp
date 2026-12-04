import { describe, expect, it } from 'vitest';
import { sanitize, SanitizeDepthError } from '../../src/privacy/sanitize.js';

const invoiceFilterResponse = {
  nrInvoices: 1,
  invoices: [
    {
      invoiceId: 1,
      invoiceNr: 'F2026-001',
      relationNr: '1001',
      state: { status: 'sent', open: 'open', overdue: false },
      amountExclVat: 10,
      amountVat: 2.1,
      openAmount: 12.1,
      openAmountMsg: 'Nog niet betaald',
      paymentUrl: 'https://pay.example.invalid/x',
      file: { id: 5, status: 'ready' },
      invoiceRows: [
        {
          description: 'Contributie',
          quantity: 1,
          accountNr: '8000',
          amountExclVat: 10,
          vatAmount: 2.1,
          vatCode: 'H',
        },
      ],
    },
  ],
  status: 200,
};

const reservationsResponse = {
  participants: [
    {
      id: 7,
      contactName: 'Jan Testpersoon',
      contactEmail: 'test@example.invalid',
      registrationCode: 'RC-TEST-001',
      entryTime: '2026-01-15T10:00:00',
      segmentIds: [1, 2],
      segmentInfo: { 1: 'Zaterdag' },
      participantFields: { dieet: 'vegetarisch' },
    },
  ],
};

const relation = {
  code: '1001',
  naam: 'Testpersoon',
  selector: '1001: Jan Testpersoon',
  email: 'test@example.invalid',
  account: { iban: 'NL00TEST0123456789', bic: 'TESTNL2A', name: 'J Testpersoon' },
  lid_sinds: '2020-01-01',
  contributie_categorie: 'senior',
};

/** Builds `{ a: { a: ... { a: leaf } } }` with `levels` object levels. */
function nestedObjects(levels: number): unknown {
  let value: unknown = 'leaf';
  for (let i = 0; i < levels; i++) value = { a: value };
  return value;
}

/** Builds `[[[ ... leaf ]]]` with `levels` array levels. */
function nestedArrays(levels: number): unknown {
  let value: unknown = 'leaf';
  for (let i = 0; i < levels; i++) value = [value];
  return value;
}

describe('sanitize', () => {
  it('does not mutate the input', () => {
    const input = {
      ...structuredClone(invoiceFilterResponse),
      nested: structuredClone(reservationsResponse),
    };
    const before = structuredClone(input);
    sanitize(input);
    expect(input).toEqual(before);
  });

  it('returns new objects instead of the input', () => {
    const input = { a: { b: [1, 2] } };
    const result = sanitize<typeof input>(input);
    expect(result.data).toEqual(input);
    expect(result.data).not.toBe(input);
    expect(result.data.a).not.toBe(input.a);
  });

  it('passes primitives and null through unchanged', () => {
    expect(sanitize(42).data).toBe(42);
    expect(sanitize('Testwaarde').data).toBe('Testwaarde');
    expect(sanitize(true).data).toBe(true);
    expect(sanitize(null).data).toBeNull();
    expect(sanitize(undefined).data).toBeUndefined();
    expect(sanitize(42).removed).toEqual([]);
  });

  it('passes empty arrays and objects through', () => {
    expect(sanitize([]).data).toEqual([]);
    expect(sanitize({}).data).toEqual({});
    expect(sanitize({ items: [] }).data).toEqual({ items: [] });
    expect(sanitize({ items: [] }).removed).toEqual([]);
  });

  it('returns removed keys sorted and unique when a key repeats many times', () => {
    const input = [
      { contactName: 'Testpersoon A', iban: 'NL00TEST0000000001' },
      { contactName: 'Testpersoon B', iban: 'NL00TEST0000000002' },
      { nested: { iban: 'NL00TEST0000000003', contactName: 'C' } },
      { email: 'a@example.invalid', contactName: 'D' },
    ];
    const result = sanitize(input);
    expect(result.removed).toEqual(['contactName', 'email', 'iban']);
  });

  it('reports removed keys in their original spelling', () => {
    const result = sanitize({ POSTAL_CODE_PRI: '1234 AB', postalCodePri: '1234 AB' });
    expect(result.removed).toEqual(['POSTAL_CODE_PRI', 'postalCodePri']);
  });

  it('removes only personal fields from a realistic invoice-filter response', () => {
    const result = sanitize<typeof invoiceFilterResponse>(invoiceFilterResponse);
    const expected = structuredClone(invoiceFilterResponse) as Record<string, unknown>;
    const invoice = (expected.invoices as Record<string, unknown>[])[0];
    if (invoice === undefined) throw new Error('fixture has no invoice');
    delete invoice.paymentUrl;
    expect(result.data).toEqual(expected);
    expect(result.removed).toEqual(['paymentUrl']);
  });

  it('removes participant personal data from a realistic reservations response', () => {
    const result = sanitize(reservationsResponse);
    expect(result.data).toEqual({
      participants: [
        {
          id: 7,
          entryTime: '2026-01-15T10:00:00',
          segmentIds: [1, 2],
          segmentInfo: { 1: 'Zaterdag' },
        },
      ],
    });
    expect(result.removed).toEqual([
      'contactEmail',
      'contactName',
      'participantFields',
      'registrationCode',
    ]);
  });

  it('keeps only the non-personal fields of a relation', () => {
    const result = sanitize(relation);
    expect(result.data).toEqual({
      code: '1001',
      lid_sinds: '2020-01-01',
      contributie_categorie: 'senior',
    });
    expect(result.removed).toEqual(['account', 'email', 'naam', 'selector']);
  });

  it('sanitizes inside a multirequest response', () => {
    const result = sanitize({
      responses: {
        req_1: {
          'Request.sequence': 'req_1',
          'Request.HTTPStatusCode': 200,
          participants: [{ contactName: 'Jan Testpersoon' }],
        },
      },
    });
    expect(result.data).toEqual({
      responses: {
        req_1: {
          'Request.sequence': 'req_1',
          'Request.HTTPStatusCode': 200,
          participants: [{}],
        },
      },
    });
    expect(result.removed).toEqual(['contactName']);
  });

  it('keeps a __proto__ key from JSON as a plain own property without polluting prototypes', () => {
    const result = sanitize<Record<string, unknown>>(
      JSON.parse('{"__proto__": {"polluted": true}, "a": 1}'),
    );
    expect(Object.prototype.hasOwnProperty.call(result.data, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(result.data, '__proto__')?.value).toEqual({
      polluted: true,
    });
    expect(Object.getPrototypeOf(result.data)).toBe(Object.prototype);
    expect(result.data.a).toBe(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(result.removed).toEqual([]);
  });

  it('accepts a nesting depth of 50 levels', () => {
    expect(() => sanitize(nestedObjects(50))).not.toThrow();
    expect(() => sanitize(nestedArrays(50))).not.toThrow();
  });

  it('throws SanitizeDepthError for a nesting depth of 100 levels', () => {
    expect(() => sanitize(nestedObjects(100))).toThrow(SanitizeDepthError);
    expect(() => sanitize(nestedArrays(100))).toThrow(SanitizeDepthError);
  });
});
