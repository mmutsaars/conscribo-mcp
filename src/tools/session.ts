import * as z from 'zod';
import { defineTool, type ToolDefinition } from './types.js';

export const SESSION_TOOLS: readonly ToolDefinition[] = [
  defineTool({
    name: 'conscribo_session_info',
    title: 'Verbindingstest Conscribo',
    description:
      'Verbindingstest (GET sessions/): toont de API-gebruiker en secsToLogout, het aantal ' +
      'seconden tot de sessie door inactiviteit verloopt.',
    group: 'read',
    inputSchema: z.object({}),
    run: (_args, ctx) => ctx.client.sessionInfo(),
  }),
];
