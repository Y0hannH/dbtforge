import { test } from 'node:test';

import { strict as assert } from 'assert';

import type { DbtCatalog } from '../../src/index/catalogTypes';
import type {
  DbtMacroNode,
  DbtManifest,
  DbtNode,
  DbtSourceNode,
} from '../../src/index/manifestTypes';
import type { SearchEntry } from '../../src/search/projectSearch';
import { buildSearchEntries } from '../../src/search/projectSearch';

function node(extra: Partial<DbtNode>): DbtNode {
  return {
    unique_id: 'model.shop.orders',
    resource_type: 'model',
    name: 'orders',
    package_name: 'shop',
    path: 'marts/orders.sql',
    original_file_path: 'models/marts/orders.sql',
    ...extra,
  };
}

function source(extra: Partial<DbtSourceNode>): DbtSourceNode {
  return {
    unique_id: 'source.shop.raw.orders',
    resource_type: 'source',
    name: 'orders',
    source_name: 'raw',
    package_name: 'shop',
    original_file_path: 'models/staging/sources.yml',
    ...extra,
  };
}

function macro(extra: Partial<DbtMacroNode>): DbtMacroNode {
  return {
    unique_id: 'macro.shop.cents_to_euros',
    resource_type: 'macro',
    name: 'cents_to_euros',
    package_name: 'shop',
    path: 'macros/cents_to_euros.sql',
    original_file_path: 'macros/cents_to_euros.sql',
    ...extra,
  };
}

function manifest(parts: Omit<Partial<DbtManifest>, 'nodes'> & { nodes?: DbtNode[] }): DbtManifest {
  return {
    metadata: { dbt_schema_version: 'v12', project_name: 'shop' },
    ...parts,
    nodes: Object.fromEntries((parts.nodes ?? []).map((n) => [n.unique_id, n])),
  };
}

function entries(m: DbtManifest, catalog?: DbtCatalog, vendored: string[] = []): SearchEntry[] {
  return buildSearchEntries({
    manifest: m,
    ...(catalog ? { catalog } : {}),
    vendoredPackages: new Set(vendored),
  });
}

function ofKind(all: SearchEntry[], kind: SearchEntry['kind']): SearchEntry[] {
  return all.filter((entry) => entry.kind === kind);
}

void test('models, sources, schemas, macros, declarations then columns, in that order', () => {
  const all = entries(
    manifest({
      nodes: [node({ schema: 'analytics', columns: { id: { name: 'id' } } })],
      sources: { 'source.shop.raw.orders': source({ schema: 'raw_data' }) },
      macros: { 'macro.shop.cents_to_euros': macro({}) },
      exposures: {
        'exposure.shop.weekly': {
          unique_id: 'exposure.shop.weekly',
          resource_type: 'exposure',
          name: 'weekly',
          package_name: 'shop',
          path: 'marts/exposures.yml',
          original_file_path: 'models/marts/exposures.yml',
          type: 'dashboard',
        },
      },
    }),
  );
  assert.deepEqual(
    all.map((entry) => entry.kind),
    ['model', 'source', 'schema', 'schema', 'macro', 'exposure', 'column'],
  );
});

void test('tests, unit tests and analyses are not offered, nor their columns', () => {
  const all = entries(
    manifest({
      nodes: [
        node({}),
        node({
          unique_id: 'test.shop.t',
          resource_type: 'test',
          name: 't',
          columns: { x: { name: 'x' } },
        }),
        node({ unique_id: 'analysis.shop.a', resource_type: 'analysis', name: 'a' }),
      ],
    }),
  );
  assert.deepEqual(
    all.map((entry) => entry.label),
    ['orders'],
  );
});

void test('a source is written the way source() calls it', () => {
  const [entry] = ofKind(entries(manifest({ sources: { s: source({}) } })), 'source');
  assert.equal(entry?.label, 'raw.orders');
  assert.equal(entry?.description, 'source · models/staging');
});

void test('schemas group on the schema, not on the source name', () => {
  const all = entries(
    manifest({
      nodes: [
        node({ unique_id: 'model.shop.a', name: 'a', schema: 'analytics' }),
        node({ unique_id: 'model.shop.b', name: 'b', schema: 'analytics' }),
        node({ unique_id: 'model.shop.c', name: 'c', schema: 'staging' }),
      ],
      sources: {
        s1: source({ unique_id: 'source.shop.raw.x', name: 'x', schema: 'landing' }),
        s2: source({
          unique_id: 'source.shop.ops.y',
          name: 'y',
          source_name: 'ops',
          schema: 'landing',
        }),
      },
    }),
  );
  const schemas = ofKind(all, 'schema');
  assert.deepEqual(
    schemas.map((entry) => [entry.label, entry.description]),
    [
      ['analytics', 'schema · 2 relations'],
      ['landing', 'schema · 2 relations'],
      ['staging', 'schema · 1 relation'],
    ],
  );
  const landing = schemas[1]?.target;
  assert.equal(landing?.type, 'schema');
  if (landing?.type === 'schema') {
    assert.deepEqual(
      landing.members.map((member) => member.label),
      ['ops.y', 'raw.x'],
    );
  }
});

void test('the same schema name in two databases is two entries', () => {
  const schemas = ofKind(
    entries(
      manifest({
        nodes: [
          node({ unique_id: 'model.shop.a', name: 'a', database: 'prod', schema: 'core' }),
          node({ unique_id: 'model.shop.b', name: 'b', database: 'dev', schema: 'core' }),
        ],
      }),
    ),
    'schema',
  );
  assert.deepEqual(
    schemas.map((entry) => entry.description),
    ['schema · dev · 1 relation', 'schema · prod · 1 relation'],
  );
});

void test('an ephemeral model, or a node with no schema, is not filed under any schema', () => {
  const all = entries(
    manifest({
      nodes: [
        node({
          unique_id: 'model.shop.eph',
          name: 'eph',
          schema: 'analytics',
          config: { materialized: 'ephemeral' },
        }),
        node({ unique_id: 'model.shop.bare', name: 'bare' }),
        node({ unique_id: 'model.shop.empty', name: 'empty', schema: '' }),
        node({ unique_id: 'model.shop.nul', name: 'nul', schema: null }),
      ],
    }),
  );
  assert.deepEqual(ofKind(all, 'schema'), []);
  // They are still found by name: only the schema listing skips them.
  assert.equal(ofKind(all, 'model').length, 4);
});

void test("only the project's macros and those of vendored packages are offered", () => {
  const m = manifest({
    macros: {
      own: macro({}),
      star: macro({
        unique_id: 'macro.dbt_utils.star',
        name: 'star',
        package_name: 'dbt_utils',
        original_file_path: 'macros/sql/star.sql',
      }),
      core: macro({
        unique_id: 'macro.dbt.default__now',
        name: 'default__now',
        package_name: 'dbt',
      }),
      adapter: macro({
        unique_id: 'macro.dbt_duckdb.duckdb__now',
        name: 'duckdb__now',
        package_name: 'dbt_duckdb',
      }),
    },
  });
  assert.deepEqual(
    ofKind(entries(m, undefined, ['dbt_utils']), 'macro').map((entry) => entry.label),
    ['cents_to_euros', 'dbt_utils.star'],
  );
  assert.deepEqual(
    ofKind(entries(m), 'macro').map((entry) => entry.label),
    ['cents_to_euros'],
  );
});

void test('exposures and the semantic layer say what they are', () => {
  const declared = (kind: string, extra: object): object => ({
    unique_id: `${kind}.shop.x`,
    resource_type: kind,
    name: kind,
    package_name: 'shop',
    path: 'x.yml',
    original_file_path: 'models/x.yml',
    ...extra,
  });
  const all = entries(
    manifest({
      exposures: { e: declared('exposure', { type: 'dashboard' }) } as DbtManifest['exposures'],
      metrics: { m: declared('metric', { type: 'ratio' }) } as DbtManifest['metrics'],
      semantic_models: { s: declared('semantic_model', {}) } as DbtManifest['semantic_models'],
      saved_queries: { q: declared('saved_query', {}) } as DbtManifest['saved_queries'],
    }),
  );
  assert.deepEqual(
    all.map((entry) => entry.description),
    [
      'exposure · dashboard · models',
      'metric · ratio · models',
      'saved query · models',
      'semantic model · models',
    ],
  );
});

void test("a column is the catalog's and the .yml's, matched ignoring case", () => {
  const catalog: DbtCatalog = {
    nodes: {
      'model.shop.orders': {
        unique_id: 'model.shop.orders',
        metadata: { schema: 'analytics', name: 'orders', type: 'BASE TABLE' },
        columns: {
          ORDER_ID: { name: 'ORDER_ID', type: 'NUMBER', index: 1 },
          AMOUNT: { name: 'AMOUNT', type: 'NUMBER', index: 2 },
        },
      },
    },
    sources: {},
  };
  const columns = ofKind(
    entries(
      manifest({
        nodes: [
          node({
            columns: {
              order_id: { name: 'order_id', description: 'the key' },
              // Documented but not built yet: the catalog has never seen it.
              note: { name: 'note' },
            },
          }),
        ],
      }),
      catalog,
    ),
    'column',
  );
  assert.deepEqual(
    columns.map((entry) => [entry.label, entry.description]),
    [
      ['AMOUNT', 'column · orders · NUMBER'],
      ['note', 'column · orders'],
      ['ORDER_ID', 'column · orders · NUMBER'],
    ],
  );
});

void test('the same column on two tables is two entries, and a source has columns too', () => {
  const columns = ofKind(
    entries(
      manifest({
        nodes: [
          node({ unique_id: 'model.shop.a', name: 'a', columns: { id: { name: 'id' } } }),
          node({ unique_id: 'model.shop.b', name: 'b', columns: { id: { name: 'id' } } }),
        ],
        sources: { s: source({ columns: { id: { name: 'id' } } }) },
      }),
    ),
    'column',
  );
  assert.deepEqual(
    columns.map((entry) => entry.description),
    ['column · a', 'column · b', 'column · raw.orders'],
  );
  assert.deepEqual(
    columns.map((entry) => entry.target),
    [
      { type: 'column', ownerId: 'model.shop.a', column: 'id' },
      { type: 'column', ownerId: 'model.shop.b', column: 'id' },
      { type: 'column', ownerId: 'source.shop.raw.orders', column: 'id' },
    ],
  );
});

void test('each version of a versioned model has its own columns', () => {
  const columns = ofKind(
    entries(
      manifest({
        nodes: [
          node({
            unique_id: 'model.shop.d.v1',
            name: 'd',
            version: 1,
            columns: { a: { name: 'a' } },
          }),
          node({
            unique_id: 'model.shop.d.v2',
            name: 'd',
            version: 2,
            columns: { b: { name: 'b' } },
          }),
        ],
      }),
    ),
    'column',
  );
  assert.deepEqual(
    columns.map((entry) => [entry.label, entry.description]),
    [
      ['a', 'column · d (v1)'],
      ['b', 'column · d (v2)'],
    ],
  );
});

void test('a manifest or catalog without the optional sections is read as empty', () => {
  const all = entries(manifest({ nodes: [node({})] }), { nodes: {} } as unknown as DbtCatalog);
  assert.deepEqual(
    all.map((entry) => entry.kind),
    ['model'],
  );
});
