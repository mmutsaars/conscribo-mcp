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

const RELATION_READ = [
  'conscribo_changed_entity_ids',
  'conscribo_filter_entities',
  'conscribo_filter_relations',
  'conscribo_get_field_definitions',
  'conscribo_get_groups',
  'conscribo_list_entity_types',
  'conscribo_list_event_reservations',
];
const FINANCIAL_WRITE = [
  'conscribo_create_invoice',
  'conscribo_create_transaction',
  'conscribo_post_declaration',
  'conscribo_update_transaction',
];
const RELATION_WRITE = [
  'conscribo_add_group_members',
  'conscribo_archive_relations',
  'conscribo_create_relation',
  'conscribo_delete_relation',
  'conscribo_remove_group_members',
  'conscribo_update_relation',
];
const sorted = (...lists: string[][]) => lists.flat().sort();

describe('tools/list per flag combination', () => {
  it.each([
    ['no flags', {}, sorted(READ_TOOLS)],
    [
      'personal data',
      { CONSCRIBO_ENABLE_PERSONAL_DATA: 'true' },
      sorted(READ_TOOLS, RELATION_READ),
    ],
    ['writes', { CONSCRIBO_ENABLE_WRITES: 'true' }, sorted(READ_TOOLS, FINANCIAL_WRITE)],
    [
      'both',
      { CONSCRIBO_ENABLE_PERSONAL_DATA: 'true', CONSCRIBO_ENABLE_WRITES: 'true' },
      sorted(READ_TOOLS, RELATION_READ, FINANCIAL_WRITE, RELATION_WRITE),
    ],
  ])('%s', async (_label, flags, expected) => {
    expect((await listToolNames(createServer(appWith(flags)))).slice().sort()).toEqual(expected);
  });

  it('with both flags: 25 tools, write tools not read-only, destructive ones marked', async () => {
    const h = await connect(
      createServer(
        appWith({ CONSCRIBO_ENABLE_PERSONAL_DATA: 'true', CONSCRIBO_ENABLE_WRITES: 'true' }),
      ),
    );
    try {
      const res = (await h.request('tools/list')) as {
        tools: {
          name: string;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        }[];
      };
      expect(res.tools).toHaveLength(25);
      const destructive = res.tools
        .filter((t) => t.annotations?.destructiveHint === true)
        .map((t) => t.name)
        .sort();
      expect(destructive).toEqual([
        'conscribo_archive_relations',
        'conscribo_delete_relation',
        'conscribo_multirequest',
        'conscribo_remove_group_members',
        'conscribo_update_relation',
        'conscribo_update_transaction',
      ]);
      for (const t of res.tools) {
        const isWrite = [...FINANCIAL_WRITE, ...RELATION_WRITE, 'conscribo_multirequest'].includes(
          t.name,
        );
        expect(t.annotations?.readOnlyHint, t.name).toBe(!isWrite);
      }
    } finally {
      await h.close();
    }
  });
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
