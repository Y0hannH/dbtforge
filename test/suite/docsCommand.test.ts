import { test } from 'node:test';

import { strict as assert } from 'assert';

import { buildCatalogArgs, parseDbtMajorVersion } from '../../src/dbt/docsCommand';

void test('parseDbtMajorVersion: dbt 1.x multi-line output', () => {
  const out =
    'Core:\n  - installed: 1.8.4\n  - latest:    1.9.0 - Update available!\n\nPlugins:\n  - duckdb: 1.8.1\n';
  assert.equal(parseDbtMajorVersion(out), 1);
});

void test('parseDbtMajorVersion: one-line dbt 2 outputs', () => {
  assert.equal(parseDbtMajorVersion('dbt 2.0.15'), 2);
  assert.equal(parseDbtMajorVersion('dbt-fusion 2.0.0-preview.1'), 2);
  assert.equal(parseDbtMajorVersion('Core:\n  - installed: 2.0.15\n'), 2);
});

void test('parseDbtMajorVersion: unrecognised output is undefined', () => {
  assert.equal(parseDbtMajorVersion(''), undefined);
  assert.equal(parseDbtMajorVersion('command not found'), undefined);
});

void test('buildCatalogArgs: dbt 2 writes the catalog through compile', () => {
  assert.deepEqual(buildCatalogArgs(2), ['compile', '--write-catalog']);
  assert.deepEqual(buildCatalogArgs(3), ['compile', '--write-catalog']);
});

void test('buildCatalogArgs: dbt 1.x and unknown versions keep docs generate', () => {
  assert.deepEqual(buildCatalogArgs(1), ['docs', 'generate']);
  assert.deepEqual(buildCatalogArgs(undefined), ['docs', 'generate']);
});
