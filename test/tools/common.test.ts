import { describe, expect, it } from 'vitest';
import { toCount, toList } from '../../src/tools/common.js';

describe('toList / toCount', () => {
  it('accepts arrays and id-keyed objects', () => {
    expect(toList([1, 2])).toEqual([1, 2]);
    expect(toList({ '5': 'a', '3': 'b' })).toEqual(['b', 'a']);
    expect(toList(undefined)).toEqual([]);
    expect(toList('x')).toEqual([]);
    expect(toList(null)).toEqual([]);
  });

  it('accepts numeric strings and non-negative integers only', () => {
    expect(toCount(5)).toBe(5);
    expect(toCount('12')).toBe(12);
    expect(toCount(' 7 ')).toBe(7);
    expect(toCount('-1')).toBeUndefined();
    expect(toCount('1e3')).toBeUndefined();
    expect(toCount(1.5)).toBeUndefined();
    expect(toCount('')).toBeUndefined();
    expect(toCount(undefined)).toBeUndefined();
  });
});
