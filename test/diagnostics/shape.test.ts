import { describe, expect, it } from 'vitest';
import { describeShape } from '../../src/diagnostics/shape.js';

describe('describeShape', () => {
  it('shows key names, types and array lengths but no values', () => {
    const shape = describeShape({
      nrTransactions: 12,
      transactions: [{ transactionId: 7, description: 'Contributie Jan Testpersoon' }],
      status: 200,
    });
    expect(shape).toBe(
      '{nrTransactions: number, transactions: array(1)[{transactionId: number, description: string}], status: number=200}',
    );
    expect(shape).not.toContain('Jan');
    expect(shape).not.toContain('12');
  });

  it('leaves personal keys out entirely, even by name', () => {
    const shape = describeShape({
      invoice: { naam: 'Jan Testpersoon', email: 'jan@example.invalid', amount: 5 },
    });
    expect(shape).toBe('{invoice: {amount: number}}');
  });

  it('stops at the depth limit and caps the number of keys', () => {
    expect(describeShape({ a: { b: { c: 1 } } }, 1)).toBe('{a: {…1 keys}}');
    expect(describeShape([[1]], 1)).toBe('array(1)[array(1)]');
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${String(i)}`, i]));
    expect(describeShape(many)).toMatch(/…\+5\}$/);
  });

  it('only reveals numbers under status-like keys', () => {
    expect(describeShape({ 'Request.HTTPStatusCode': 404, total: 3 })).toBe(
      '{Request.HTTPStatusCode: number=404, total: number}',
    );
    expect(describeShape(null)).toBe('null');
    expect(describeShape([])).toBe('array(0)');
  });
});
