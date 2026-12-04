import { sanitize } from '../privacy/sanitize.js';

const MAX_KEYS = 25;
const STATUS_KEY = /status/i;

/**
 * Describes the structure of a response without its contents: key names, value types and array
 * lengths. Only numeric values under a key containing "status" are shown (HTTP/status codes).
 * The value goes through the privacy filter first, so personal keys do not even appear by name.
 * Used by the smoke test to compare real responses with the spec.
 */
export function describeShape(value: unknown, maxDepth = 3): string {
  return shapeOf(sanitize(value).data, 0, maxDepth, undefined);
}

function shapeOf(value: unknown, depth: number, maxDepth: number, key: string | undefined): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'array(0)';
    if (depth >= maxDepth) return `array(${String(value.length)})`;
    return `array(${String(value.length)})[${shapeOf(value[0], depth + 1, maxDepth, undefined)}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (depth >= maxDepth) return `{…${String(entries.length)} keys}`;
    const shown = entries
      .slice(0, MAX_KEYS)
      .map(([k, v]) => `${k}: ${shapeOf(v, depth + 1, maxDepth, k)}`);
    if (entries.length > MAX_KEYS) shown.push(`…+${String(entries.length - MAX_KEYS)}`);
    return `{${shown.join(', ')}}`;
  }
  if (typeof value === 'number' && key !== undefined && STATUS_KEY.test(key)) {
    return `number=${String(value)}`;
  }
  return typeof value;
}
