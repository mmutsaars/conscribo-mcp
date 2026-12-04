export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE_KEY = /passphrase|password|sessionid|twofacode|authorization/i;

/** Recursively replaces values of sensitive keys with '[REDACTED]'. */
export function redact(meta: unknown, seen = new WeakSet<object>()): unknown {
  if (meta === null || typeof meta !== 'object') return meta;
  if (seen.has(meta)) return '[Circular]';
  seen.add(meta);
  if (Array.isArray(meta)) return meta.map((v) => redact(v, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v, seen);
  }
  return out;
}

export function createLogger(level: LogLevel): Logger {
  const threshold = ORDER[level];
  const emit = (lvl: LogLevel, message: string, meta?: Record<string, unknown>): void => {
    if (ORDER[lvl] < threshold) return;
    let line = `[conscribo-mcp] ${lvl.toUpperCase()} ${message}`;
    if (meta !== undefined) {
      try {
        line += ` ${JSON.stringify(redact(meta))}`;
      } catch {
        line += ' {"meta":"[UNSERIALIZABLE]"}';
      }
    }
    console.error(line);
  };
  return {
    debug: (m, meta) => emit('debug', m, meta),
    info: (m, meta) => emit('info', m, meta),
    warn: (m, meta) => emit('warn', m, meta),
    error: (m, meta) => emit('error', m, meta),
  };
}
