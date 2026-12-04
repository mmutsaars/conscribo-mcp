import { EVENT_READ_TOOLS } from './events.js';
import { FINANCIAL_READ_TOOLS } from './financial.js';
import { MULTIREQUEST_TOOLS } from './multirequest.js';
import { SESSION_TOOLS } from './session.js';
import type { ToolDefinition } from './types.js';

/**
 * Every tool the server knows. The registry decides per config flag which ones are registered.
 * Phase 1b: the 8 read tools. Phase 1c adds the relation and write tools.
 */
export const ALL_TOOLS: readonly ToolDefinition[] = [
  ...SESSION_TOOLS,
  ...FINANCIAL_READ_TOOLS,
  ...EVENT_READ_TOOLS,
  ...MULTIREQUEST_TOOLS,
];
