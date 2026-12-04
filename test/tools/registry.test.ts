import { McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ConscriboError, SessionHaltedError } from '../../src/client/errors.js';
import type { Config } from '../../src/config.js';
import {
  DATA_NOTICE,
  executeTool,
  isGroupEnabled,
  registerTools,
} from '../../src/tools/registry.js';
import {
  defineTool,
  type ToolContext,
  type ToolDefinition,
  type ToolGroup,
} from '../../src/tools/types.js';
import { callTool, connect, listToolNames } from '../mcp-harness.js';
import { silentLogger } from '../helpers.js';

type Flags = Pick<Config, 'enableWrites' | 'enablePersonalData'>;

const FLAG_COMBOS: readonly Flags[] = [
  { enableWrites: false, enablePersonalData: false },
  { enableWrites: false, enablePersonalData: true },
  { enableWrites: true, enablePersonalData: false },
  { enableWrites: true, enablePersonalData: true },
];

const GROUPS: readonly ToolGroup[] = ['read', 'personal-read', 'write', 'personal-write'];

function makeConfig(flags: Flags): Config {
  return {
    account: 'testvereniging',
    username: 'api',
    passwordFile: '/nonexistent/conscribo_password',
    enableWrites: flags.enableWrites,
    enablePersonalData: flags.enablePersonalData,
    apiVersion: '1.20260414',
    logLevel: 'error',
    baseUrl: 'https://api.secure.conscribo.nl/testvereniging/',
  };
}

function makeContext(flags: Flags) {
  const client = { call: vi.fn(), sessionInfo: vi.fn(), close: vi.fn() };
  const ctx: ToolContext = {
    client,
    config: makeConfig(flags),
    logger: silentLogger,
    today: () => '2026-12-04',
  };
  return { client, ctx };
}

const emptySchema = z.object({});

/** One fake tool per group, plus a destructive write and a read tool that may write. */
function fakeTools() {
  const run = vi.fn(() => Promise.resolve({ ok: true }));
  const tools: ToolDefinition[] = [
    defineTool({
      name: 'conscribo_read_items',
      title: 'Lees items',
      description: 'Leest items.',
      group: 'read',
      inputSchema: emptySchema,
      run,
    }),
    defineTool({
      name: 'conscribo_read_contacts',
      title: 'Lees contacten',
      description: 'Leest contacten.',
      group: 'personal-read',
      inputSchema: emptySchema,
      run,
    }),
    defineTool({
      name: 'conscribo_write_note',
      title: 'Schrijf notitie',
      description: 'Schrijft een notitie.',
      group: 'write',
      inputSchema: emptySchema,
      run,
    }),
    defineTool({
      name: 'conscribo_delete_note',
      title: 'Verwijder notitie',
      description: 'Verwijdert een notitie.',
      group: 'write',
      destructive: true,
      inputSchema: emptySchema,
      run,
    }),
    defineTool({
      name: 'conscribo_write_contact',
      title: 'Schrijf contact',
      description: 'Schrijft een contact.',
      group: 'personal-write',
      inputSchema: emptySchema,
      run,
    }),
    defineTool({
      name: 'conscribo_multi_read',
      title: 'Lees of schrijf',
      description: 'Leest; kan schrijven bij meerdere aanvragen.',
      group: 'read',
      inputSchema: emptySchema,
      mayWrite: (c) => c.enableWrites,
      run,
    }),
  ];
  return { tools, run };
}

const ALL_NAMES = [
  'conscribo_delete_note',
  'conscribo_multi_read',
  'conscribo_read_contacts',
  'conscribo_read_items',
  'conscribo_write_contact',
  'conscribo_write_note',
];

/** Expected tool names for a flag combination, derived from the group table. */
function expectedNames(flags: Flags): string[] {
  const groupOf: Record<string, ToolGroup> = {
    conscribo_delete_note: 'write',
    conscribo_multi_read: 'read',
    conscribo_read_contacts: 'personal-read',
    conscribo_read_items: 'read',
    conscribo_write_contact: 'personal-write',
    conscribo_write_note: 'write',
  };
  return ALL_NAMES.filter((n) => isGroupEnabled(groupOf[n] ?? 'read', flags));
}

interface ListedTool {
  name: string;
  description: string;
  annotations: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

async function listTools(server: McpServer): Promise<ListedTool[]> {
  const conn = await connect(server);
  try {
    const result = (await conn.request('tools/list')) as { tools: ListedTool[] };
    return result.tools;
  } finally {
    await conn.close();
  }
}

function buildServer(flags: Flags, tools: ToolDefinition[]) {
  const server = new McpServer({ name: 't', version: '0' }, { capabilities: { tools: {} } });
  const { ctx, client } = makeContext(flags);
  const names = registerTools(server, tools, ctx);
  return { server, names, client, ctx };
}

function textOf(result: { content: unknown }, index: number): string {
  const content = result.content as { type: string; text: string }[];
  const item = content[index];
  if (item === undefined) throw new Error(`no content item ${String(index)}`);
  return item.text;
}

describe('isGroupEnabled', () => {
  const table: [ToolGroup, Flags, boolean][] = [];
  for (const group of GROUPS) {
    for (const flags of FLAG_COMBOS) {
      const expected =
        group === 'read'
          ? true
          : group === 'personal-read'
            ? flags.enablePersonalData
            : group === 'write'
              ? flags.enableWrites
              : flags.enableWrites && flags.enablePersonalData;
      table.push([group, flags, expected]);
    }
  }

  it.each(table)('group %s with %j -> %s', (group, flags, expected) => {
    expect(isGroupEnabled(group, flags)).toBe(expected);
  });
});

describe('registerTools', () => {
  it.each(FLAG_COMBOS)('registers exactly the enabled tools for %j', async (flags) => {
    const { tools } = fakeTools();
    const { server, names } = buildServer(flags, tools);
    const listed = await listToolNames(server);
    expect(listed).toEqual(expectedNames(flags));
    expect([...names].sort()).toEqual(expectedNames(flags));
  });

  it('gives every listed tool a description ending with DATA_NOTICE', async () => {
    const { tools } = fakeTools();
    const { server } = buildServer({ enableWrites: true, enablePersonalData: true }, tools);
    const listed = await listTools(server);
    expect(listed.length).toBe(ALL_NAMES.length);
    for (const tool of listed) {
      expect(tool.description.endsWith(DATA_NOTICE)).toBe(true);
    }
  });

  it('annotates read tools as read-only and not destructive', async () => {
    const { tools } = fakeTools();
    const { server } = buildServer({ enableWrites: true, enablePersonalData: true }, tools);
    const byName = new Map((await listTools(server)).map((t) => [t.name, t]));
    for (const name of ['conscribo_read_items', 'conscribo_read_contacts']) {
      const ann = byName.get(name)?.annotations;
      expect(ann?.readOnlyHint, name).toBe(true);
      expect(ann?.destructiveHint, name).toBe(false);
    }
  });

  it('annotates write tools as not read-only and not destructive', async () => {
    const { tools } = fakeTools();
    const { server } = buildServer({ enableWrites: true, enablePersonalData: true }, tools);
    const byName = new Map((await listTools(server)).map((t) => [t.name, t]));
    for (const name of ['conscribo_write_note', 'conscribo_write_contact']) {
      const ann = byName.get(name)?.annotations;
      expect(ann?.readOnlyHint, name).toBe(false);
      expect(ann?.destructiveHint, name).toBe(false);
    }
  });

  it('annotates destructive write tools with destructiveHint true', async () => {
    const { tools } = fakeTools();
    const { server } = buildServer({ enableWrites: true, enablePersonalData: true }, tools);
    const ann = (await listTools(server)).find(
      (t) => t.name === 'conscribo_delete_note',
    )?.annotations;
    expect(ann?.readOnlyHint).toBe(false);
    expect(ann?.destructiveHint).toBe(true);
  });

  it('annotates a mayWrite tool as read-only when writes are off', async () => {
    const { tools } = fakeTools();
    const { server } = buildServer({ enableWrites: false, enablePersonalData: false }, tools);
    const ann = (await listTools(server)).find(
      (t) => t.name === 'conscribo_multi_read',
    )?.annotations;
    expect(ann?.readOnlyHint).toBe(true);
    expect(ann?.destructiveHint).toBe(false);
  });

  it('annotates a mayWrite tool as non-read-only and destructive when writes are on', async () => {
    const { tools } = fakeTools();
    const { server } = buildServer({ enableWrites: true, enablePersonalData: false }, tools);
    const ann = (await listTools(server)).find(
      (t) => t.name === 'conscribo_multi_read',
    )?.annotations;
    expect(ann?.readOnlyHint).toBe(false);
    expect(ann?.destructiveHint).toBe(true);
  });

  it('throws on a tool name without the conscribo_ prefix', () => {
    const bad = defineTool({
      name: 'read_items',
      title: 'x',
      description: 'x',
      group: 'read',
      inputSchema: emptySchema,
      run: () => Promise.resolve({}),
    });
    const { ctx } = makeContext({ enableWrites: false, enablePersonalData: false });
    expect(() =>
      registerTools(
        new McpServer({ name: 't', version: '0' }, { capabilities: { tools: {} } }),
        [bad],
        ctx,
      ),
    ).toThrow('Bad tool name: read_items');
  });

  it('throws on duplicate tool names', () => {
    const make = () =>
      defineTool({
        name: 'conscribo_dup',
        title: 'x',
        description: 'x',
        group: 'read',
        inputSchema: emptySchema,
        run: () => Promise.resolve({}),
      });
    const { ctx } = makeContext({ enableWrites: false, enablePersonalData: false });
    expect(() =>
      registerTools(
        new McpServer({ name: 't', version: '0' }, { capabilities: { tools: {} } }),
        [make(), make()],
        ctx,
      ),
    ).toThrow('Duplicate tool name: conscribo_dup');
  });

  it('validates names of tools in disabled groups too', () => {
    const disabled = (name: string) =>
      defineTool({
        name,
        title: 'x',
        description: 'x',
        group: 'personal-write',
        inputSchema: emptySchema,
        run: () => Promise.resolve({}),
      });
    const { ctx } = makeContext({ enableWrites: false, enablePersonalData: false });
    const server = () =>
      new McpServer({ name: 't', version: '0' }, { capabilities: { tools: {} } });
    expect(() => registerTools(server(), [disabled('delete_all')], ctx)).toThrow('Bad tool name');
    expect(() =>
      registerTools(server(), [disabled('conscribo_x'), disabled('conscribo_x')], ctx),
    ).toThrow('Duplicate tool name');
  });
});

describe('tools/call results', () => {
  const flags = { enableWrites: false, enablePersonalData: true };

  function serverWith(run: () => Promise<unknown>, inputSchema: z.ZodObject = emptySchema) {
    const tool = defineTool({
      name: 'conscribo_probe',
      title: 'Probe',
      description: 'Probe.',
      group: 'personal-read',
      inputSchema,
      run,
    });
    return buildServer(flags, [tool]).server;
  }

  it('sanitizes personal fields and adds a privacy note as a second content item', async () => {
    const server = serverWith(() =>
      Promise.resolve({
        items: [{ id: 1, contactName: 'Jan Testpersoon', email: 'test@example.invalid' }],
      }),
    );
    const result = await callTool(server, 'conscribo_probe', {});
    expect(result.isError).not.toBe(true);
    expect(result.content).toHaveLength(2);
    expect(JSON.parse(textOf(result, 0))).toEqual({ items: [{ id: 1 }] });
    const note = textOf(result, 1);
    expect(note).toContain('Privacyfilter');
    expect(note).toContain('contactName');
    expect(note).toContain('email');
    expect(textOf(result, 0)).not.toContain('Jan Testpersoon');
    expect(textOf(result, 0)).not.toContain('test@example.invalid');
  });

  it('returns a single content item when no personal fields are present', async () => {
    const server = serverWith(() => Promise.resolve({ items: [{ id: 1 }] }));
    const result = await callTool(server, 'conscribo_probe', {});
    expect(result.content).toHaveLength(1);
    expect(JSON.parse(textOf(result, 0))).toEqual({ items: [{ id: 1 }] });
  });

  it('maps a ConscriboError to isError with its code in the text', async () => {
    const server = serverWith(() =>
      Promise.reject(
        new ConscriboError('Geen rechten', { code: 'AUTH/FORBIDDEN', httpStatus: 403 }),
      ),
    );
    const result = await callTool(server, 'conscribo_probe', {});
    expect(result.isError).toBe(true);
    expect(textOf(result, 0)).toContain('AUTH/FORBIDDEN');
  });

  it('maps a SessionHaltedError to isError', async () => {
    const server = serverWith(() =>
      Promise.reject(new SessionHaltedError('AUTH/INVALID_USER_PASS')),
    );
    const result = await callTool(server, 'conscribo_probe', {});
    expect(result.isError).toBe(true);
    expect(textOf(result, 0)).toContain('AUTH/INVALID_USER_PASS');
  });

  it('maps a plain Error to "Fout: <message>"', async () => {
    const server = serverWith(() => Promise.reject(new Error('boom')));
    const result = await callTool(server, 'conscribo_probe', {});
    expect(result.isError).toBe(true);
    expect(textOf(result, 0)).toBe('Fout: boom');
  });

  it('masks e-mail addresses and IBANs in error messages', async () => {
    const server = serverWith(() =>
      Promise.reject(new Error('Relatie test@example.invalid heeft IBAN NL00TEST0123456789')),
    );
    const result = await callTool(server, 'conscribo_probe', {});
    expect(result.isError).toBe(true);
    const text = textOf(result, 0);
    expect(text).not.toContain('test@example.invalid');
    expect(text).not.toContain('NL00TEST0123456789');
    expect(text).toContain('[e-mail verwijderd]');
    expect(text).toContain('[IBAN verwijderd]');
  });

  it('does not call run when the arguments fail schema validation', async () => {
    const run = vi.fn(() => Promise.resolve({ ok: true }));
    const server = serverWith(run, z.object({ n: z.number() }));
    const conn = await connect(server);
    let outcome: { kind: 'error-result' | 'jsonrpc-error' | 'success'; detail: string };
    try {
      const result = (await conn.request('tools/call', {
        name: 'conscribo_probe',
        arguments: { n: 'x' },
      })) as { isError?: boolean; content?: { text: string }[] };
      outcome = {
        kind: result.isError === true ? 'error-result' : 'success',
        detail: result.content?.[0]?.text ?? '',
      };
    } catch (err) {
      outcome = { kind: 'jsonrpc-error', detail: err instanceof Error ? err.message : String(err) };
    } finally {
      await conn.close();
    }
    // The SDK answers with an isError tool result (not a JSON-RPC error) and never runs the tool.
    expect(outcome.kind).toBe('error-result');
    expect(outcome.detail).toContain('Invalid arguments');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('executeTool', () => {
  const flags = { enableWrites: false, enablePersonalData: false };

  it('never throws, even when run rejects with a non-Error value', async () => {
    const tool = defineTool({
      name: 'conscribo_throws',
      title: 't',
      description: 't',
      group: 'read',
      inputSchema: emptySchema,
      // Deliberately a non-Error rejection reason.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      run: () => Promise.reject('kapot'),
    });
    const { ctx } = makeContext(flags);
    const result = await executeTool(tool, {}, ctx);
    expect(result.isError).toBe(true);
    expect(textOf(result, 0)).toBe('Onbekende fout.');
  });

  it('never throws when run throws synchronously', async () => {
    const tool = defineTool({
      name: 'conscribo_sync_throw',
      title: 't',
      description: 't',
      group: 'read',
      inputSchema: emptySchema,
      run: () => {
        throw new Error('sync');
      },
    });
    const { ctx } = makeContext(flags);
    const result = await executeTool(tool, {}, ctx);
    expect(result.isError).toBe(true);
    expect(textOf(result, 0)).toBe('Fout: sync');
  });
});
