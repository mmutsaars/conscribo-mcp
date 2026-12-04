import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { RELATION_READ_TOOLS } from '../../src/tools/relations.js';
import { executeTool } from '../../src/tools/registry.js';
import type { ToolContext, ToolDefinition } from '../../src/tools/types.js';
import {
  PASSWORD,
  SESSION_ID,
  loginOk,
  scriptedServer,
  silentLogger,
  type Recorded,
} from '../helpers.js';

let passwordFile: string;
beforeEach(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'conscribo-rel-'));
  passwordFile = path.join(dir, 'password');
  await writeFile(passwordFile, `${PASSWORD}\n`, { mode: 0o600 });
});

const tool = (name: string): ToolDefinition => {
  const t = RELATION_READ_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(name);
  return t;
};

type Handler = (r: Recorded) => { status: number; body: unknown };

function setup(handler: Handler) {
  const srv = scriptedServer((r) =>
    r.path === 'sessions/' && r.method === 'POST' ? loginOk() : handler(r),
  );
  const app = createApp({
    env: {
      CONSCRIBO_ACCOUNT: 'testvereniging',
      CONSCRIBO_USERNAME: 'api',
      CONSCRIBO_PASSWORD_FILE: passwordFile,
    },
    fetchImpl: srv.fetchImpl,
    logger: silentLogger,
  });
  const ctx: ToolContext = {
    client: app.client,
    config: app.config,
    logger: silentLogger,
    today: () => '2026-12-04',
  };
  const api = () => srv.requests.filter((r) => !(r.path === 'sessions/' && r.method === 'POST'));
  const run = (name: string, args: unknown) => executeTool(tool(name), args, ctx);
  return { api, run };
}

const ok = (body: Record<string, unknown>) => ({ status: 200, body: { ...body, status: 200 } });
type Res = { content: { type: string; text?: string }[]; isError?: boolean };
const textOf = (res: Res, i = 0) => res.content[i]?.text ?? '';
const json = (res: Res) => JSON.parse(textOf(res)) as Record<string, unknown>;
const schemaOf = (name: string) => tool(name).inputSchema;

// 2026-12-04T00:00:00Z
const TODAY_TS = Date.UTC(2026, 11, 4) / 1000;

describe('relation tools: definitions', () => {
  it('has the 7 tools, all personal-read', () => {
    expect(RELATION_READ_TOOLS.map((t) => t.name)).toEqual([
      'conscribo_list_entity_types',
      'conscribo_get_field_definitions',
      'conscribo_filter_relations',
      'conscribo_filter_entities',
      'conscribo_changed_entity_ids',
      'conscribo_get_groups',
      'conscribo_list_event_reservations',
    ]);
    expect(RELATION_READ_TOOLS.every((t) => t.group === 'personal-read')).toBe(true);
  });
});

describe('entity types and field definitions', () => {
  it('list_entity_types: GET relations/entityTypes/', async () => {
    const { api, run } = setup(() => ok({ entityTypes: [{ typeName: 'persoon' }] }));
    const res = await run('conscribo_list_entity_types', {});
    expect(api()[0]).toMatchObject({
      method: 'GET',
      path: 'relations/entityTypes/',
      sessionId: SESSION_ID,
    });
    expect(json(res).entityTypes).toEqual([{ typeName: 'persoon' }]);
  });

  it('get_field_definitions: GET with the entity type in the path', async () => {
    const { api, run } = setup(() => ok({ fields: [{ fieldName: 'code', type: 'number' }] }));
    const res = await run('conscribo_get_field_definitions', { entityType: 'persoon' });
    expect(api()[0]).toMatchObject({
      method: 'GET',
      path: 'relations/fieldDefinitions/persoon',
      sessionId: SESSION_ID,
    });
    expect(json(res).fields).toEqual([{ fieldName: 'code', type: 'number' }]);
  });

  it.each(['../x', 'a/b', '', '.', '..', 'a b', 'x'.repeat(65), 'a?b=1', 'a%2Fb'])(
    'get_field_definitions rejects entityType %j',
    (entityType) => {
      expect(schemaOf('conscribo_get_field_definitions').safeParse({ entityType }).success).toBe(
        false,
      );
    },
  );

  it('invalid input becomes an error result without a request', async () => {
    const { api, run } = setup(() => ok({}));
    const res = await run('conscribo_get_field_definitions', { entityType: '../x' });
    expect(res.isError).toBe(true);
    expect(api()).toHaveLength(0);
  });
});

describe('filter_relations', () => {
  const filters = [{ fieldName: 'code', operator: '=', value: [1, 2] }];

  it('POST relations/filters/ with the body from the spec example', async () => {
    const { api, run } = setup(() => ok({ resultCount: '1', entities: { '1': { code: '1' } } }));
    const res = await run('conscribo_filter_relations', {
      requestedFields: ['code'],
      filters,
      entityType: 'persoon',
      limit: 10,
      offset: 20,
    });
    expect(api()[0]).toMatchObject({
      method: 'POST',
      path: 'relations/filters/',
      sessionId: SESSION_ID,
      body: { requestedFields: ['code'], filters, entityType: 'persoon', limit: 10, offset: 20 },
    });
    // Live-API shape (object keyed by id, count as string) is passed through unchanged.
    expect(json(res).resultCount).toBe('1');
  });

  it('only sends the fields that were given', async () => {
    const { api, run } = setup(() => ok({ resultCount: 0, entities: [] }));
    await run('conscribo_filter_relations', { requestedFields: ['code'] });
    expect(api()[0]?.body).toEqual({ requestedFields: ['code'] });
  });

  it('accepts a date filter with open end', () => {
    const r = schemaOf('conscribo_filter_relations').safeParse({
      requestedFields: ['code'],
      filters: [
        { fieldName: 'start_date', operator: '>=', value: { start: '2000-01-01', stop: null } },
      ],
    });
    expect(r.success).toBe(true);
  });

  it.each([
    ['personal requestedFields', { requestedFields: ['code', 'naam', 'email'] }],
    ['personal requestedFields (pattern)', { requestedFields: ['voornaam'] }],
    ['limit above 1000', { requestedFields: ['code'], limit: 1001 }],
    ['limit 0', { requestedFields: ['code'], limit: 0 }],
    ['negative offset', { requestedFields: ['code'], offset: -1 }],
    ['no requestedFields', {}],
    ['empty requestedFields', { requestedFields: [] }],
    ['bad field name', { requestedFields: ['Naam; drop'] }],
    ['bad entityType', { requestedFields: ['code'], entityType: '../x' }],
    [
      'unknown operator',
      { requestedFields: ['code'], filters: [{ fieldName: 'code', operator: 'x' }] },
    ],
    [
      'filter with extra key',
      { requestedFields: ['code'], filters: [{ fieldName: 'code', operator: '=', evil: 1 }] },
    ],
  ])('rejects %s', (_label, input) => {
    expect(schemaOf('conscribo_filter_relations').safeParse(input).success).toBe(false);
  });

  it('accepts limit 1000', () => {
    expect(
      schemaOf('conscribo_filter_relations').safeParse({ requestedFields: ['code'], limit: 1000 })
        .success,
    ).toBe(true);
  });

  it('removes personal fields from the response and adds a Privacyfilter note', async () => {
    const { run } = setup(() =>
      ok({
        resultCount: 1,
        entities: [
          {
            code: '1',
            entity_type: 'persoon',
            naam: 'Jan Testpersoon',
            email: 'jan@example.invalid',
            street_pri: 'Teststraat',
            city_pri: 'Testdorp',
          },
        ],
      }),
    );
    const res = await run('conscribo_filter_relations', { requestedFields: ['code', 'lidnummer'] });
    const entity = (json(res).entities as Record<string, unknown>[])[0];
    expect(entity).toEqual({ code: '1', entity_type: 'persoon' });
    expect(textOf(res)).not.toContain('Jan Testpersoon');
    expect(textOf(res, 1)).toMatch(/^Privacyfilter:/);
    for (const k of ['naam', 'email', 'street_pri', 'city_pri'])
      expect(textOf(res, 1)).toContain(k);
  });
});

describe('filter_entities', () => {
  it('POST relations/entities/filters/ with filters, limit and offset', async () => {
    const { api, run } = setup(() => ok({ resultCount: 0, entities: [] }));
    const filters = [{ fieldName: 'code', operator: '=', value: [1, 2] }];
    await run('conscribo_filter_entities', { filters, limit: 1000, offset: 5 });
    expect(api()[0]).toMatchObject({
      method: 'POST',
      path: 'relations/entities/filters/',
      sessionId: SESSION_ID,
      body: { filters, limit: 1000, offset: 5 },
    });
  });

  it('requires filters and limits the page size', () => {
    const s = schemaOf('conscribo_filter_entities');
    expect(s.safeParse({}).success).toBe(false);
    expect(s.safeParse({ filters: [] }).success).toBe(false);
    const f = [{ fieldName: 'code', operator: '=', value: 1 }];
    expect(s.safeParse({ filters: f, limit: 1001 }).success).toBe(false);
    expect(s.safeParse({ filters: f, limit: 1000 }).success).toBe(true);
  });

  it('strips personal fields from entities', async () => {
    const { run } = setup(() =>
      ok({ resultCount: 1, entities: [{ code: '7', naam: 'Jan Testpersoon' }] }),
    );
    const res = await run('conscribo_filter_entities', {
      filters: [{ fieldName: 'code', operator: '=', value: 7 }],
    });
    expect(json(res).entities).toEqual([{ code: '7' }]);
    expect(textOf(res, 1)).toContain('Privacyfilter');
  });
});

describe('changed_entity_ids', () => {
  it('GET relations/entities/changedIds/?timestamp=...', async () => {
    const { api, run } = setup(() => ok({ entityIds: ['1', '2'] }));
    const ts = TODAY_TS - 86_400;
    const res = await run('conscribo_changed_entity_ids', { timestamp: ts });
    expect(api()[0]).toMatchObject({
      method: 'GET',
      path: `relations/entities/changedIds/?timestamp=${String(ts)}`,
      sessionId: SESSION_ID,
    });
    expect(json(res).entityIds).toEqual(['1', '2']);
  });

  it('accepts a timestamp later today and exactly 10 years back', async () => {
    const { api, run } = setup(() => ok({ entityIds: [] }));
    const tenYears = Date.UTC(2016, 11, 4) / 1000;
    expect(
      (await run('conscribo_changed_entity_ids', { timestamp: tenYears })).isError,
    ).toBeUndefined();
    expect(
      (await run('conscribo_changed_entity_ids', { timestamp: TODAY_TS + 86_399 })).isError,
    ).toBeUndefined();
    expect(api()).toHaveLength(2);
  });

  it.each([
    ['older than 10 years', Date.UTC(2016, 11, 3) / 1000 - 1],
    ['in the future', TODAY_TS + 86_400],
  ])('rejects a timestamp %s without sending a request', async (_l, timestamp) => {
    const { api, run } = setup(() => ok({ entityIds: [] }));
    const res = await run('conscribo_changed_entity_ids', { timestamp });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('10 jaar');
    expect(api()).toHaveLength(0);
  });

  it('rejects non-integer, zero and negative timestamps in the schema', () => {
    const s = schemaOf('conscribo_changed_entity_ids');
    for (const timestamp of [1.5, 0, -5, '1700000000', Number.NaN]) {
      expect(s.safeParse({ timestamp }).success).toBe(false);
    }
    expect(s.safeParse({}).success).toBe(false);
  });
});

describe('get_groups', () => {
  it('without groupId: GET relations/groups/', async () => {
    const { api, run } = setup(() => ok({ entityGroups: [{ id: 1, name: 'Leden' }] }));
    const res = await run('conscribo_get_groups', {});
    expect(api()[0]).toMatchObject({
      method: 'GET',
      path: 'relations/groups/',
      sessionId: SESSION_ID,
    });
    expect(json(res).entityGroups).toEqual([{ id: 1, name: 'Leden' }]);
  });

  it('with groupId: GET relations/groups/{id}/', async () => {
    const { api, run } = setup(() => ok({ entityGroups: [] }));
    await run('conscribo_get_groups', { groupId: 12 });
    expect(api()[0]).toMatchObject({ method: 'GET', path: 'relations/groups/12/' });
  });

  it('rejects a non-integer groupId', () => {
    const s = schemaOf('conscribo_get_groups');
    for (const groupId of ['../x', '1/2', 1.5, -1]) {
      expect(s.safeParse({ groupId }).success).toBe(false);
    }
  });
});

describe('list_event_reservations', () => {
  it('GET events/{shortCode}/reservations/ with status as query', async () => {
    const { api, run } = setup(() => ok({ participants: [] }));
    await run('conscribo_list_event_reservations', {
      shortCode: 'a1b2c3',
      reservationStatus: 'paymentPending',
    });
    expect(api()[0]).toMatchObject({
      method: 'GET',
      path: 'events/a1b2c3/reservations/?reservationStatus=paymentPending',
      sessionId: SESSION_ID,
    });
  });

  it('has no query without a status', async () => {
    const { api, run } = setup(() => ok({ participants: [] }));
    await run('conscribo_list_event_reservations', { shortCode: 'a1b2c3' });
    expect(api()[0]?.path).toBe('events/a1b2c3/reservations/');
  });

  it('rejects bad shortCode and unknown status', () => {
    const s = schemaOf('conscribo_list_event_reservations');
    expect(s.safeParse({ shortCode: '../x' }).success).toBe(false);
    expect(s.safeParse({ shortCode: 'a/b' }).success).toBe(false);
    expect(s.safeParse({ shortCode: '' }).success).toBe(false);
    expect(s.safeParse({ shortCode: 'ok', reservationStatus: 'nope' }).success).toBe(false);
    expect(s.safeParse({}).success).toBe(false);
  });

  it('removes participant data and adds a Privacyfilter note', async () => {
    const { run } = setup(() =>
      ok({
        participants: [
          {
            id: 123,
            contactName: 'Jan Testpersoon',
            contactEmail: 'jan@example.invalid',
            registrationCode: 'AB1234CD',
            participantFields: { dieet: 'vegetarisch' },
            segmentIds: [1],
            segmentInfo: [{ segmentId: 1, reservationStatus: 'definitive' }],
          },
        ],
      }),
    );
    const res = await run('conscribo_list_event_reservations', { shortCode: 'a1b2c3' });
    const p = (json(res).participants as Record<string, unknown>[])[0];
    expect(p).toEqual({
      id: 123,
      segmentIds: [1],
      segmentInfo: [{ segmentId: 1, reservationStatus: 'definitive' }],
    });
    expect(textOf(res)).not.toContain('example.invalid');
    expect(textOf(res, 1)).toMatch(/^Privacyfilter:/);
    for (const k of ['contactName', 'contactEmail', 'registrationCode', 'participantFields']) {
      expect(textOf(res, 1)).toContain(k);
    }
  });
});
