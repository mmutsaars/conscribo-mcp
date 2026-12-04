import type * as z from 'zod';
import type { ConscriboClient } from '../client/session.js';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';

/**
 * Which flags a tool needs. A tool is only registered (and thus only exists for the MCP client)
 * when its group is enabled:
 *  - read            always
 *  - personal-read   CONSCRIBO_ENABLE_PERSONAL_DATA=true
 *  - write           CONSCRIBO_ENABLE_WRITES=true
 *  - personal-write  both flags
 */
export type ToolGroup = 'read' | 'personal-read' | 'write' | 'personal-write';

export interface ToolContext {
  readonly client: ConscriboClient;
  readonly config: Config;
  readonly logger: Logger;
  /** Today's date as yyyy-mm-dd (injectable for tests). */
  readonly today: () => string;
}

export interface ToolDefinition<S extends z.ZodObject = z.ZodObject> {
  /** Must start with `conscribo_`. */
  readonly name: string;
  readonly title: string;
  /** Dutch or English; the registry appends the data-is-not-instructions notice. */
  readonly description: string;
  readonly group: ToolGroup;
  readonly inputSchema: S;
  /** Only for write tools: true when the call modifies or deletes existing data. */
  readonly destructive?: boolean;
  /**
   * For tools in the `read` group that can still write depending on the flags (multirequest):
   * when this returns true the tool is annotated as non-read-only and destructive.
   */
  readonly mayWrite?: (config: Pick<Config, 'enableWrites' | 'enablePersonalData'>) => boolean;
  /**
   * Performs the Conscribo call(s) and returns the raw parsed response (or an object built
   * from responses). The registry sanitizes whatever is returned; never sanitize here.
   */
  readonly run: (args: z.output<S>, ctx: ToolContext) => Promise<unknown>;
}

/** Helper that keeps the schema type for `run` while building a heterogeneous tool list. */
export function defineTool<S extends z.ZodObject>(def: ToolDefinition<S>): ToolDefinition {
  return def;
}
