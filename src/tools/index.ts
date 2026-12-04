import { EVENT_READ_TOOLS } from './events.js';
import { FINANCIAL_READ_TOOLS } from './financial.js';
import { SESSION_TOOLS } from './session.js';
import type { ToolDefinition } from './types.js';

/** Every tool the server knows; the registry decides per config flag which are registered. */
export const ALL_TOOLS: readonly ToolDefinition[] = [
  ...SESSION_TOOLS,
  ...FINANCIAL_READ_TOOLS,
  ...EVENT_READ_TOOLS,
];
