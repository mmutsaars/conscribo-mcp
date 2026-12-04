import type { Logger } from '../logger.js';
import { ConscriboError, parseErrorBody } from './errors.js';

export type QueryValue = string | number | boolean | (string | number)[] | undefined;

export interface RequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  /** Relative path without leading slash, e.g. `financial/transactions/filters/`. */
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  sessionId?: string;
}

export interface HttpResponse<T> {
  status: number;
  body: T;
}

export interface HttpClient {
  request<T = unknown>(opts: RequestOptions): Promise<HttpResponse<T>>;
}

export interface HttpClientOptions {
  baseUrl: string;
  apiVersion: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Encodes a single path parameter; rejects values that could alter the path. */
export function pathParam(value: string | number): string {
  const s = String(value);
  if (s === '' || s === '.' || s === '..') {
    throw new Error('Invalid path parameter');
  }
  return encodeURIComponent(s);
}

/**
 * Builds a query string. Array values become a literal comma-separated list (`ids=1,2,3`),
 * as the spec prescribes (style: form, explode: false); every element is percent-encoded,
 * so a comma inside a value stays distinguishable (%2C).
 */
export function encodeQuery(query: Record<string, QueryValue>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    const value = Array.isArray(v)
      ? v.map((x) => encodeURIComponent(String(x))).join(',')
      : encodeURIComponent(String(v));
    parts.push(`${encodeURIComponent(k)}=${value}`);
  }
  return parts.join('&');
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>): URL {
  if (
    path === '' ||
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes('//') ||
    path.includes('?') ||
    path.includes('#') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)
  ) {
    throw new Error('Invalid request path');
  }
  for (const seg of path.split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      throw new Error('Invalid request path');
    }
    if (decoded === '..' || decoded === '.' || decoded.includes('/') || decoded.includes('\\')) {
      throw new Error('Invalid request path');
    }
  }
  const url = new URL(path, baseUrl);
  if (!url.href.startsWith(baseUrl)) throw new Error('Invalid request path');
  url.search = encodeQuery(query ?? {});
  return url;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function createHttpClient(opts: HttpClientOptions): HttpClient {
  const { baseUrl, apiVersion, logger, fetchImpl = globalThis.fetch, timeoutMs = 30_000 } = opts;

  async function request<T>(req: RequestOptions): Promise<HttpResponse<T>> {
    const url = buildUrl(baseUrl, req.path, req.query);
    const headers: Record<string, string> = {
      'X-Conscribo-API-Version': apiVersion,
      Accept: 'application/json',
    };
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';
    if (req.sessionId !== undefined) headers['X-Conscribo-SessionId'] = req.sessionId;

    const started = Date.now();
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: req.method,
        headers,
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const name = (err as Error | undefined)?.name;
      const timedOut = name === 'TimeoutError' || name === 'AbortError';
      logger.debug('http request failed', {
        method: req.method,
        path: req.path,
        durationMs: Date.now() - started,
        reason: timedOut ? 'timeout' : 'network',
      });
      throw new ConscriboError(
        timedOut
          ? `Conscribo request timed out after ${timeoutMs} ms`
          : 'Conscribo request failed (network error or redirect)',
        { code: timedOut ? 'HTTP/TIMEOUT' : 'HTTP/NETWORK_ERROR', httpStatus: 0 },
      );
    }

    let text: string;
    try {
      text = await res.text();
    } catch {
      throw new ConscriboError('Conscribo response could not be read', {
        code: 'HTTP/NETWORK_ERROR',
        httpStatus: res.status,
      });
    }
    logger.debug('http response', {
      method: req.method,
      path: req.path,
      status: res.status,
      durationMs: Date.now() - started,
    });

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ConscriboError(`Conscribo returned a non-JSON response (HTTP ${res.status})`, {
        code: 'HTTP/INVALID_RESPONSE',
        httpStatus: res.status,
      });
    }

    const bodyStatus = isRecord(body) && typeof body.status === 'number' ? body.status : 0;
    const rm = isRecord(body) ? body.responseMessages : undefined;
    const hasErrors = isRecord(rm) && Array.isArray(rm.error) && rm.error.length > 0;
    if (res.status >= 400 || bodyStatus >= 400 || hasErrors) {
      throw parseErrorBody(res.status, body);
    }
    return { status: res.status, body: body as T };
  }

  return { request };
}
