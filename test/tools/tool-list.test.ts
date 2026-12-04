import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createServer } from '../../src/server.js';
import { connect, listToolNames } from '../mcp-harness.js';
import { silentLogger } from '../helpers.js';

const READ_TOOLS = [
  'conscribo_filter_invoices',
  'conscribo_filter_transactions',
  'conscribo_get_transactions',
  'conscribo_list_accounts',
  'conscribo_list_events',
  'conscribo_list_vat_codes',
  'conscribo_multirequest',
  'conscribo_session_info',
];

const appWith = (flags: Record<string, string> = {}) =>
  createApp({
    env: {
      CONSCRIBO_ACCOUNT: 'testvereniging',
      CONSCRIBO_USERNAME: 'api',
      CONSCRIBO_PASSWORD_FILE: '/nonexistent/never-read',
      ...flags,
    },
    logger: silentLogger,
  });

describe('tools/list on the real server', () => {
  it('shows exactly the 8 read tools without flags', async () => {
    expect(await listToolNames(createServer(appWith()))).toEqual(READ_TOOLS);
  });

  it('marks every read tool read-only and non-destructive without flags', async () => {
    const h = await connect(createServer(appWith()));
    try {
      const res = (await h.request('tools/list')) as {
        tools: {
          name: string;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        }[];
      };
      for (const t of res.tools) {
        expect(t.annotations?.readOnlyHint, t.name).toBe(true);
        expect(t.annotations?.destructiveHint, t.name).toBe(false);
      }
    } finally {
      await h.close();
    }
  });
});
