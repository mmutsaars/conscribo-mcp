import {
  normalizeKey,
  PERSONAL_FIELDS,
  PERSONAL_KEY_PATTERNS,
  PERSONAL_VALUE_SHAPES,
  type PersonalField,
} from './fields.js';

/** Result of sanitizing a response: cleaned data plus the (original) key names that were removed. */
export interface SanitizeResult<T = unknown> {
  readonly data: T;
  /** Sorted, unique key names as they appeared in the response. */
  readonly removed: readonly string[];
}

/** Conscribo responses are shallow; anything deeper than this is treated as hostile. */
const MAX_DEPTH = 64;

const EXACT: ReadonlyMap<string, PersonalField> = new Map(
  PERSONAL_FIELDS.map((f) => [normalizeKey(f.key), f]),
);

/** True when a key (with its value) must be removed before data reaches the MCP client. */
export function isPersonalKey(key: string, value: unknown): boolean {
  const normalized = normalizeKey(key);
  const exact = EXACT.get(normalized);
  if (exact !== undefined) {
    return exact.when === undefined || exact.when(value);
  }
  return (
    PERSONAL_KEY_PATTERNS.some(({ pattern }) => pattern.test(normalized)) || hasPersonalShape(value)
  );
}

/** True for a bank-account or file object (see PERSONAL_VALUE_SHAPES). */
export function hasPersonalShape(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value).map(normalizeKey);
  if (keys.length === 0) return false;
  return PERSONAL_VALUE_SHAPES.some(
    (shape) =>
      keys.every((k) => shape.allowed.includes(k)) && keys.some((k) => shape.marker.includes(k)),
  );
}

export class SanitizeDepthError extends Error {
  constructor() {
    super(`Response nested deeper than ${String(MAX_DEPTH)} levels; refusing to return it.`);
    this.name = 'SanitizeDepthError';
  }
}

function walk(value: unknown, depth: number, removed: Set<string>): unknown {
  if (depth > MAX_DEPTH) throw new SanitizeDepthError();
  if (Array.isArray(value)) {
    return value.map((item) => walk(item, depth + 1, removed));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (isPersonalKey(key, child)) {
        removed.add(key);
        continue;
      }
      // defineProperty instead of assignment: a `__proto__` key from JSON must stay a plain field.
      Object.defineProperty(out, key, {
        value: walk(child, depth + 1, removed),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

/**
 * Recursively removes personal-data fields (see fields.ts) from a parsed JSON response.
 * Returns a new structure; the input is not modified. Primitives pass through unchanged.
 */
export function sanitize<T = unknown>(value: unknown): SanitizeResult<T> {
  const removed = new Set<string>();
  const data = walk(value, 0, removed) as T;
  return { data, removed: [...removed].sort() };
}
