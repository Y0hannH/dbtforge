import { test } from 'node:test';

import { strict as assert } from 'assert';

import type { SourceRef } from '../../src/sql/aliasParser';
import { locateOutputColumns, sqlOutputColumns } from '../../src/sql/modelColumns';

function catalog(source: SourceRef) {
  return source.kind === 'ref' && source.modelName === 'orders'
    ? [{ name: 'order_id' }, { name: 'amount' }]
    : undefined;
}

void test('final SELECT naming its columns', () => {
  const sql = "select order_id, amount * 2 as double_amount\nfrom {{ ref('orders') }}";
  assert.deepEqual(sqlOutputColumns(sql, catalog), ['order_id', 'double_amount']);
});

void test('select * from a CTE: the CTE list', () => {
  const sql =
    "with src as (select * from {{ ref('orders') }}),\nfinal as (select order_id, amount as total from src)\nselect * from final";
  assert.deepEqual(sqlOutputColumns(sql, catalog), ['order_id', 'total']);
});

void test('select * from an import CTE: the catalog list', () => {
  const sql = "with src as (select * from {{ ref('orders') }})\nselect * from src";
  assert.deepEqual(sqlOutputColumns(sql, catalog), ['order_id', 'amount']);
});

void test('an unnamed expression: nothing rather than a list one short', () => {
  assert.equal(sqlOutputColumns("select a, count(*) from {{ ref('orders') }}", catalog), undefined);
});

void test('a star beside named columns: nothing', () => {
  assert.equal(sqlOutputColumns("select *, 1 as x from {{ ref('orders') }}", catalog), undefined);
});

void test('a star over a join: nothing', () => {
  const sql = "select * from {{ ref('orders') }} o join {{ ref('customers') }} c on 1 = 1";
  assert.equal(sqlOutputColumns(sql, catalog), undefined);
});

void test('locate: final list first, then through select * into the CTE', () => {
  const sql =
    'with final as (\n  select order_id,\n    amount as Total\n  from x\n)\nselect *, 1 as flag from final';
  const located = locateOutputColumns(sql);
  assert.equal(located.get('order_id'), sql.indexOf('order_id'));
  assert.equal(located.get('total'), sql.indexOf('amount as Total'));
  assert.equal(located.get('flag'), sql.indexOf('1 as flag'));
});

void test('locate: the outer-most mention wins', () => {
  const sql = 'with final as (select a from x)\nselect a from final';
  assert.equal(locateOutputColumns(sql).get('a'), sql.lastIndexOf('a from final'));
});
