import { z } from 'zod';
import type { LogLevel } from './logger.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface Config {
  readonly account: string;
  readonly username: string;
  readonly passwordFile: string;
  readonly enableWrites: boolean;
  readonly enablePersonalData: boolean;
  readonly apiVersion: string;
  readonly logLevel: LogLevel;
  readonly baseUrl: string;
}

// Only the exact string "true" enables; "false"/empty/unset disable; anything else is an error.
const flag = z
  .string()
  .optional()
  .transform((v, ctx) => {
    const s = (v ?? '').trim().toLowerCase();
    if (s === '' || s === 'false') return false;
    if (s === 'true') return true;
    ctx.addIssue({ code: 'custom', message: 'must be "true" or "false" (or unset)' });
    return z.NEVER;
  });

const schema = z.object({
  CONSCRIBO_ACCOUNT: z
    .string({ error: 'is required' })
    .regex(
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/,
      'invalid account name (letters, digits, _ and -; max 63)',
    ),
  CONSCRIBO_USERNAME: z
    .string({ error: 'is required' })
    .min(1, 'must not be empty')
    .max(200, 'too long (max 200)'),
  CONSCRIBO_PASSWORD_FILE: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? '/run/secrets/conscribo_password' : v)),
  CONSCRIBO_ENABLE_WRITES: flag,
  CONSCRIBO_ENABLE_PERSONAL_DATA: flag,
  CONSCRIBO_API_VERSION: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? '1.20260414' : v))
    .pipe(z.string().regex(/^\d+\.\d{8}$/, 'expected format like 1.20260414')),
  LOG_LEVEL: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? 'info' : v.trim().toLowerCase()))
    .pipe(z.enum(['debug', 'info', 'warn', 'error'])),
});

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map(
      (i) => `${String(i.path[0] ?? 'config')}: ${i.message}`,
    );
    throw new ConfigError(`Invalid configuration:\n- ${problems.join('\n- ')}`);
  }
  const d = result.data;
  return Object.freeze({
    account: d.CONSCRIBO_ACCOUNT,
    username: d.CONSCRIBO_USERNAME,
    passwordFile: d.CONSCRIBO_PASSWORD_FILE,
    enableWrites: d.CONSCRIBO_ENABLE_WRITES,
    enablePersonalData: d.CONSCRIBO_ENABLE_PERSONAL_DATA,
    apiVersion: d.CONSCRIBO_API_VERSION,
    logLevel: d.LOG_LEVEL,
    baseUrl: `https://api.secure.conscribo.nl/${encodeURIComponent(d.CONSCRIBO_ACCOUNT)}/`,
  });
}
