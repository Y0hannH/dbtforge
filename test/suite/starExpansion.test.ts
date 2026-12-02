import { test } from 'node:test';

import { strict as assert } from 'assert';

import type { SourceRef } from '../../src/sql/aliasParser';
import {
  findExpandableStar,
  findStar,
  formatExpansion,
  starColumns,
} from '../../src/sql/starExpansion';

const CATALOG: Record<string, string[]> = {
  orders: ['order_id', 'customer_id', 'amount'],
  'raw.customers': ['id', 'name'],
};

function catalog(source: SourceRef) {
  const key = source.kind === 'ref' ? source.modelName : `${source.sourceName}.${source.tableName}`;
  return CATALOG[key]?.map((name) => ({ name }));
}

/** `|` marks the cursor. Returns the star's text, qualifier and resolved columns. */
function expand(sqlWithCursor: string) {
  const offset = sqlWithCursor.indexOf('|');
  assert.notEqual(offset, -1, 'the fixture must mark the cursor with |');
  const sql = sqlWithCursor.replace('|', '');
  const star = findExpandableStar(sql, offset);
  if (!star) return undefined;
  return {
    token: sql.slice(star.start, star.end),
    qualifier: star.qualifier,
    columns: starColumns(star.origin, catalog),
  };
}

void test('a single ref: the catalog columns, in order', () => {
  assert.deepEqual(expand("select |*\nfrom {{ ref('orders') }}"), {
    token: '*',
    qualifier: undefined,
    columns: ['order_id', 'customer_id', 'amount'],
  });
});

void test('cursor just after the star still finds it', () => {
  assert.equal(expand("select *|\nfrom {{ ref('orders') }}")?.token, '*');
});

void test('a source', () => {
  assert.deepEqual(expand("select |* from {{ source('raw', 'customers') }}")?.columns, [
    'id',
    'name',
  ]);
});

void test('alias.* over the aliased table', () => {
  assert.deepEqual(expand("select o.*|, 1 as x\nfrom {{ ref('orders') }} o"), {
    token: 'o.*',
    qualifier: 'o',
    columns: ['order_id', 'customer_id', 'amount'],
  });
});

void test('alias.* with another alias: nothing', () => {
  assert.equal(expand("select x.*|\nfrom {{ ref('orders') }} o"), undefined);
});

void test('a join: nothing, the star reads two tables', () => {
  assert.equal(
    expand(
      "select |*\nfrom {{ ref('orders') }} o\njoin {{ source('raw', 'customers') }} c on 1 = 1",
    ),
    undefined,
  );
});

void test('* exclude (…): nothing', () => {
  assert.equal(expand("select |* exclude (amount)\nfrom {{ ref('orders') }}"), undefined);
});

void test('cursor on another item: nothing', () => {
  assert.equal(expand("select *, am|ount\nfrom {{ ref('orders') }}"), undefined);
});

void test('star inside an import CTE', () => {
  const sql = "with orders as (\n    select |* from {{ ref('orders') }}\n)\nselect * from orders";
  assert.deepEqual(expand(sql)?.columns, ['order_id', 'customer_id', 'amount']);
});

void test('final select * from a CTE that is nothing but a star: the catalog list', () => {
  const sql = "with orders as (\n    select * from {{ ref('orders') }}\n)\nselect |* from orders";
  assert.deepEqual(expand(sql)?.columns, ['order_id', 'customer_id', 'amount']);
});

void test('final select * from a CTE with named columns', () => {
  const sql =
    "with final as (\n  select order_id, amount * 2 as double_amount from {{ ref('orders') }}\n)\nselect |* from final";
  assert.deepEqual(expand(sql)?.columns, ['order_id', 'double_amount']);
});

void test('CTE qualified by its own name', () => {
  const sql = "with final as (select a, b from {{ ref('orders') }})\nselect final.|* from final";
  assert.deepEqual(expand(sql), { token: 'final.*', qualifier: 'final', columns: ['a', 'b'] });
});

void test('CTE with an unnamed expression: nothing rather than a list one short', () => {
  const sql =
    "with final as (select a, count(*) from {{ ref('orders') }} group by a)\nselect |* from final";
  assert.equal(expand(sql)?.columns, undefined);
});

void test('CTE mixing a star and named columns: nothing, the order is the warehouse’s', () => {
  const sql = "with final as (select *, 1 as x from {{ ref('orders') }})\nselect |* from final";
  assert.equal(expand(sql)?.columns, undefined);
});

void test('CTE with a declared column list', () => {
  const sql = "with final (x, y) as (select a, b from {{ ref('orders') }})\nselect |* from final";
  assert.deepEqual(expand(sql)?.columns, ['x', 'y']);
});

void test('a model never built: no columns', () => {
  assert.equal(expand("select |* from {{ ref('unbuilt') }}")?.columns, undefined);
});

void test('the second branch of a UNION: nothing', () => {
  assert.equal(
    expand(
      "select * from {{ ref('orders') }}\nunion all\nselect |* from {{ source('raw', 'customers') }}",
    ),
    undefined,
  );
});

void test('format: trailing commas, aligned under the star', () => {
  assert.equal(
    formatExpansion(['a', 'b', 'c'], undefined, 'select ', 'trailing'),
    'a,\n       b,\n       c',
  );
});

void test('format: leading commas keep the names aligned', () => {
  assert.equal(formatExpansion(['a', 'b'], undefined, '    ', 'leading'), 'a\n  , b');
});

void test('format: qualified', () => {
  assert.equal(formatExpansion(['a', 'b'], 'o', '\t', 'trailing'), 'o.a,\n\to.b');
});

void test('format: a name needing quotes refuses the whole list', () => {
  assert.equal(formatExpansion(['a', 'Order Id'], undefined, '', 'trailing'), undefined);
});

void test('select distinct *: the star is still found', () => {
  assert.deepEqual(expand("select distinct\n    |*\nfrom {{ ref('orders') }}")?.columns, [
    'order_id',
    'customer_id',
    'amount',
  ]);
});

void test('a CTE written with select distinct names all its columns', () => {
  const sql = "with final as (select distinct a, b from {{ ref('orders') }})\nselect |* from final";
  assert.deepEqual(expand(sql)?.columns, ['a', 'b']);
});

void test('a star over a join is still found, without a table, so the editor can say why', () => {
  const sql = "select |* from {{ ref('orders') }} o join {{ ref('customers') }} c on 1 = 1";
  const star = findStar(sql.replace('|', ''), sql.indexOf('|'));
  assert.ok(star);
  assert.equal(star.origin, undefined);
});
