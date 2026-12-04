import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import type { Secret } from '../secrets.js';
import { ConscriboError, SessionHaltedError, isAuthError, isNotAuthenticated } from './errors.js';
import type { HttpClient, RequestOptions } from './http.js';

export type CallRequest = Omit<RequestOptions, 'sessionId'>;

export interface SessionInfo {
  userDisplayName: string;
  secsToLogout: number;
}

export interface ConscriboClient {
  call<T = unknown>(req: CallRequest): Promise<T>;
  sessionInfo(): Promise<SessionInfo>;
  close(): void;
}

export interface ConscriboClientOptions {
  config: Pick<Config, 'username'>;
  logger: Logger;
  getPassword: () => Promise<Secret>;
  http: HttpClient;
  /** Injectable clock (ms), for tests. */
  now?: () => number;
}

const IDLE_LIMIT_MS = 29 * 60 * 1000;
const MIN_LOGIN_INTERVAL_MS = 5_000;

export function createConscriboClient(opts: ConscriboClientOptions): ConscriboClient {
  const { config, logger, getPassword, http, now = Date.now } = opts;

  // Private state: never exposed on the returned object.
  let sessionId: string | undefined;
  let loginPromise: Promise<string> | undefined;
  let halted: string | undefined;
  let lastActivity = 0;
  let lastFailedLogin: number | undefined;

  function assertNotHalted(): void {
    if (halted !== undefined) throw new SessionHaltedError(halted);
  }

  async function doLogin(): Promise<string> {
    if (lastFailedLogin !== undefined && now() - lastFailedLogin < MIN_LOGIN_INTERVAL_MS) {
      throw new Error(
        'Inloggen bij Conscribo mislukte net; wacht minimaal 5 seconden voor een nieuwe poging.',
      );
    }
    logger.info('logging in to Conscribo');
    try {
      const password = await getPassword();
      const res = await http.request<{ sessionId?: unknown }>({
        method: 'POST',
        path: 'sessions/',
        body: { userName: config.username, passPhrase: password.reveal() },
      });
      const id = res.body.sessionId;
      if (typeof id !== 'string' || id === '') {
        throw new ConscriboError('Conscribo login response contained no sessionId', {
          code: 'HTTP/INVALID_RESPONSE',
          httpStatus: res.status,
        });
      }
      sessionId = id;
      lastActivity = now();
      return id;
    } catch (err) {
      if (err instanceof ConscriboError && isAuthError(err.code)) {
        halted = err.code;
        logger.error('login rejected; client halted until restart', { code: err.code });
        throw new SessionHaltedError(err.code ?? 'AUTH/UNKNOWN');
      }
      lastFailedLogin = now();
      logger.warn('login failed', { code: err instanceof ConscriboError ? err.code : undefined });
      throw err;
    }
  }

  function ensureSession(): Promise<string> {
    assertNotHalted();
    if (sessionId !== undefined && now() - lastActivity > IDLE_LIMIT_MS) {
      logger.debug('session idle too long; re-login');
      sessionId = undefined;
    }
    if (sessionId !== undefined) return Promise.resolve(sessionId);
    loginPromise ??= doLogin().finally(() => {
      loginPromise = undefined;
    });
    return loginPromise;
  }

  async function attempt<T>(req: CallRequest): Promise<T> {
    const id = await ensureSession();
    try {
      const res = await http.request<T>({ ...req, sessionId: id });
      lastActivity = now();
      return res.body;
    } catch (err) {
      // Only forget the session that was actually rejected: a concurrent call may already
      // have logged in again, and wiping that fresh session would cause an extra login.
      if (err instanceof ConscriboError && isNotAuthenticated(err.code) && sessionId === id) {
        sessionId = undefined;
      }
      throw err;
    }
  }

  async function call<T = unknown>(req: CallRequest): Promise<T> {
    try {
      return await attempt<T>(req);
    } catch (err) {
      if (err instanceof ConscriboError && isNotAuthenticated(err.code)) {
        logger.info('session rejected; re-login and retry once');
        return await attempt<T>(req);
      }
      throw err;
    }
  }

  return {
    call,
    sessionInfo: () => call<SessionInfo>({ method: 'GET', path: 'sessions/' }),
    close(): void {
      // SPEC-ONDUIDELIJK: the spec has no logout endpoint; we can only forget the session.
      sessionId = undefined;
    },
  };
}
