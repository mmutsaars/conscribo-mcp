import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { isPersonalKey } from '../../src/privacy/sanitize.js';

const specDir = new URL('../../spec/', import.meta.url);

function specFiles(): URL[] {
  const components = readdirSync(new URL('components/', specDir))
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => new URL(`components/${f}`, specDir));
  return [new URL('ConscriboAPI.yaml', specDir), ...components];
}

/** Collects every name that appears directly as a key of a `properties:` map, at any depth. */
function collectPropertyNames(node: unknown, names: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectPropertyNames(item, names);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  for (const [key, child] of Object.entries(node)) {
    if (
      key === 'properties' &&
      typeof child === 'object' &&
      child !== null &&
      !Array.isArray(child)
    ) {
      for (const [name, schema] of Object.entries(child as Record<string, unknown>)) {
        names.add(name);
        collectPropertyNames(schema, names);
      }
    } else {
      collectPropertyNames(child, names);
    }
  }
}

/**
 * Spec property names that isPersonalKey flags (value `{}` so participantFields counts as personal).
 * Reviewed by hand: every entry is personal data, a secret, an attachment, a payment link or
 * participant/invoice free text. Adding a name here means reviewing it as personal data first.
 */
const EXPECTED_PERSONAL_SPEC_NAMES = [
  'attachment',
  'bankAccount',
  'bic',
  'contactEmail',
  'contactName',
  'contents',
  'extraComments',
  'fileName',
  'iban',
  'internalComments',
  'participantFields',
  'passPhrase',
  'paymentUrl',
  'registrationCode',
  'remarks',
  'sessionId',
  'twoFaCode',
];

describe('sanitizer coverage of the real Conscribo spec', () => {
  const names = new Set<string>();
  for (const file of specFiles()) {
    collectPropertyNames(parse(readFileSync(file, 'utf8')), names);
  }

  it('finds the property names in the spec (guards against an empty walk)', () => {
    expect(names.size).toBeGreaterThan(100);
  });

  it('flags exactly the expected spec property names as personal', () => {
    const personal = [...names].filter((name) => isPersonalKey(name, {})).sort();
    expect(personal).toEqual(EXPECTED_PERSONAL_SPEC_NAMES);
  });
});
