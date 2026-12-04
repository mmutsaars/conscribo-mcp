import type { App } from './app.js';
import { ConscriboError, SessionHaltedError, friendlyMessage } from './client/errors.js';

export interface SmokeCheck {
  readonly name: string;
  /** Returns a short, content-free summary (counts only). */
  readonly run: (app: App) => Promise<string>;
}

/**
 * Opt-in live test against the real Conscribo account. Prints only status and counts,
 * never response contents. Phase 1a: login + GET /sessions/. Phase 1b adds the read tools.
 */
export const SMOKE_CHECKS: readonly SmokeCheck[] = [
  {
    name: 'GET sessions/',
    run: async (app) => {
      const info = await app.client.sessionInfo();
      return `ingelogd, secsToLogout=${String(info.secsToLogout)}`;
    },
  },
];

const describeError = (err: unknown): string => {
  if (err instanceof SessionHaltedError) return err.message;
  if (err instanceof ConscriboError) return `${err.code ?? 'onbekend'}: ${friendlyMessage(err)}`;
  return err instanceof Error ? err.message : String(err);
};

/** Runs all checks; stops at a halted session. Returns the process exit code. */
export async function runSmoke(
  app: App,
  checks: readonly SmokeCheck[] = SMOKE_CHECKS,
): Promise<number> {
  let failed = 0;
  for (const check of checks) {
    try {
      const summary = await check.run(app);
      console.error(`OK    ${check.name}: ${summary}`);
    } catch (err) {
      failed++;
      console.error(`FOUT  ${check.name}: ${describeError(err)}`);
      if (err instanceof SessionHaltedError) break;
    }
  }
  console.error(
    failed === 0
      ? `Smoke-test geslaagd (${String(checks.length)} checks).`
      : `Smoke-test mislukt: ${String(failed)} fout(en).`,
  );
  app.client.close();
  return failed === 0 ? 0 : 1;
}
