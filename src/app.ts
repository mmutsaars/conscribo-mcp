import { createHttpClient } from './client/http.js';
import { createConscriboClient, type ConscriboClient } from './client/session.js';
import { loadConfig, type Config } from './config.js';
import { createLogger, type Logger } from './logger.js';
import { readPassword, Secret } from './secrets.js';

export interface App {
  readonly config: Config;
  readonly logger: Logger;
  readonly client: ConscriboClient;
}

export interface AppOptions {
  env?: Record<string, string | undefined>;
  /** For tests: replaces the global fetch. */
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

/** Wires config, logger, HTTP client and session together. Does not contact Conscribo yet. */
export function createApp(opts: AppOptions = {}): App {
  const config = loadConfig(opts.env);
  const logger = opts.logger ?? createLogger(config.logLevel);
  const http = createHttpClient({
    baseUrl: config.baseUrl,
    apiVersion: config.apiVersion,
    logger,
    ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
  });
  const client = createConscriboClient({
    config,
    logger,
    // Read the file only when a login is needed; the plaintext is not kept around.
    getPassword: async () => new Secret(await readPassword(config.passwordFile)),
    http,
  });
  logger.info('configured', {
    account: config.account,
    enableWrites: config.enableWrites,
    enablePersonalData: config.enablePersonalData,
    apiVersion: config.apiVersion,
  });
  return { config, logger, client };
}
