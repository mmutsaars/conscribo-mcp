import * as z from 'zod';
import { isoDate } from './common.js';
import { defineTool, type ToolDefinition } from './types.js';

export const EVENT_READ_TOOLS: readonly ToolDefinition[] = [
  defineTool({
    name: 'conscribo_list_events',
    title: 'Evenementen ophalen',
    description:
      'Lijst met evenementen (activiteiten) uit Conscribo (GET events/), optioneel gefilterd op ' +
      'startdatum, einddatum en of inschrijving open staat. Het resultaat staat onder `activities`. ' +
      'Deelnemers worden hier niet getoond.',
    group: 'read',
    inputSchema: z.object({
      startDate: isoDate.optional().describe('Evenementen vanaf deze datum (yyyy-mm-dd).'),
      endDate: isoDate.optional().describe('Evenementen tot deze datum (yyyy-mm-dd).'),
      reservationOpen: z
        .union([z.literal(0), z.literal(1)])
        .optional()
        .describe(
          '1 = alleen evenementen met open inschrijving, 0 = alleen met gesloten inschrijving.',
        ),
    }),
    // Spec Events.yaml:18-48: query startDate/endDate (string, ^\d{4}-\d{2}-\d{2}$), reservationOpen (int 0..1).
    run: (args, ctx) =>
      ctx.client.call({
        method: 'GET',
        path: 'events/',
        query: {
          startDate: args.startDate,
          endDate: args.endDate,
          reservationOpen: args.reservationOpen,
        },
      }),
  }),
];
