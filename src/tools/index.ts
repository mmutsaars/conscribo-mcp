import { EVENT_READ_TOOLS } from './events.js';
import { FINANCIAL_READ_TOOLS } from './financial.js';
import { MULTIREQUEST_TOOLS } from './multirequest.js';
import { RELATION_READ_TOOLS } from './relations.js';
import { SESSION_TOOLS } from './session.js';
import type { ToolDefinition } from './types.js';
import { FINANCIAL_WRITE_TOOLS, RELATION_WRITE_TOOLS } from './writes.js';

/**
 * Every tool the server knows. The registry decides per config flag which ones are registered.
 * 8 read tools (always), 7 relation tools (personal data flag), 4 financial write tools (writes
 * flag) and 6 relation write tools (both flags).
 */
export const ALL_TOOLS: readonly ToolDefinition[] = [
  ...SESSION_TOOLS,
  ...FINANCIAL_READ_TOOLS,
  ...EVENT_READ_TOOLS,
  ...MULTIREQUEST_TOOLS,
  ...RELATION_READ_TOOLS,
  ...FINANCIAL_WRITE_TOOLS,
  ...RELATION_WRITE_TOOLS,
];
