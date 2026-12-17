import { test } from 'node:test';

import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';

import type { DbtProjectIndex } from '../../src/index/dbtProjectIndex';
import { buildFunctionIndex, functionSignature } from '../../src/index/functionIndex';
import { buildDependencyGraph } from '../../src/index/graph';
import type { DbtFunctionNode, DbtManifest, LineageEntity } from '../../src/index/manifestTypes';
import { isBuiltNode } from '../../src/index/manifestTypes';
import { parseRunResults } from '../../src/index/runResults';
import { collectRunFindings } from '../../src/index/testFindings';
import { buildScopedSubgraph } from '../../src/lineage/buildLineageGraph';
import { DEFAULT_SCOPE } from '../../src/lineage/lineageScope';
import { partitionMatches, rootSelector } from '../../src/lineage/lineageSelection';
import {
  findAllFunctionCalls,
  findFunctionCallAtPosition,
  parseCompletionContext,
} from '../../src/sql/jinjaRefParser';

// Written by dbt 2.0.15 for a project with one SQL function and a model that calls it, then cut
// down to the fields dbt Forge reads. The run is a real failed build: DuckDB refused the function,
// and dbt skipped the model downstream of it.
const FIXTURES = join(__dirname, '../fixtures/dbt2-functions');
const readJson = <T>(file: string): T =>
  JSON.parse(readFileSync(join(FIXTURES, file), 'utf8')) as T;

const manifest = readJson<DbtManifest>('manifest.json');
const runResults = parseRunResults(readJson<unknown>('run_results.json'));

const FUNCTION_ID = 'function.probe.double_it';
const MODEL_ID = 'model.probe.uses_udf';
const doubleIt = manifest.functions![FUNCTION_ID];

function entity(id: string): LineageEntity | undefined {
  return manifest.nodes[id] ?? manifest.functions?.[id];
}

const graph = buildDependencyGraph(manifest);
const index = {
  getGraph: () => graph,
  getLineageEntity: entity,
  getCatalogColumns: () => undefined,
  getStateChange: () => undefined,
  getRunResult: (id: string) => runResults.get(id),
} as unknown as DbtProjectIndex;

function withFunctions(...functions: Array<Partial<DbtFunctionNode>>): DbtManifest {
  return {
    ...manifest,
    functions: Object.fromEntries(
      functions.map((overrides, i) => [`function.${i}`, { ...doubleIt, ...overrides }]),
    ),
  };
}

void test('a function is not one of manifest.nodes', () => {
  assert.equal(isBuiltNode(doubleIt), false);
});

void test('buildFunctionIndex: resolves a function by name', () => {
  const functions = buildFunctionIndex(manifest);
  assert.equal(functions.resolve('double_it')?.unique_id, FUNCTION_ID);
  assert.equal(functions.resolve('nope'), undefined);
  assert.deepEqual(
    functions.all().map((node) => node.name),
    ['double_it'],
  );
});

void test('buildFunctionIndex: a manifest with no functions section has none', () => {
  const functions = buildFunctionIndex({ ...manifest, functions: undefined });
  assert.deepEqual(functions.all(), []);
});

void test('buildFunctionIndex: the root project wins over a package', () => {
  const functions = buildFunctionIndex(
    withFunctions({ package_name: 'utils' }, { package_name: 'probe' }),
  );
  assert.equal(functions.resolve('double_it')?.package_name, 'probe');
});

void test('buildFunctionIndex: a name two packages share resolves to neither', () => {
  const functions = buildFunctionIndex(
    withFunctions({ package_name: 'utils' }, { package_name: 'other' }),
  );
  assert.equal(functions.resolve('double_it'), undefined);
  assert.deepEqual(functions.all(), []);
});

void test('functionSignature: arguments and return type, as far as they are declared', () => {
  assert.equal(functionSignature(doubleIt), 'double_it(amount: integer) -> integer');
  assert.equal(
    functionSignature({ ...doubleIt, arguments: [{ name: 'amount' }], returns: null }),
    'double_it(amount)',
  );
  assert.equal(functionSignature({ ...doubleIt, arguments: null }), 'double_it() -> integer');
});

void test('lineage: a function is drawn as a parent of the model that calls it', () => {
  const { nodes, edges } = buildScopedSubgraph(index, MODEL_ID);
  const drawn = nodes.find((node) => node.id === FUNCTION_ID);
  assert.equal(drawn?.name, 'double_it');
  assert.equal(drawn?.metaLabel, 'function · scalar');
  assert.ok(edges.some((edge) => edge.source === FUNCTION_ID && edge.target === MODEL_ID));
  assert.equal(nodes.find((node) => node.isRoot)?.parentCount, 2);
});

void test('lineage: a materialization filter does not hide a function', () => {
  const { nodes } = buildScopedSubgraph(index, MODEL_ID, {
    ...DEFAULT_SCOPE,
    excludedMaterializations: ['view', 'scalar'],
  });
  assert.ok(nodes.some((node) => node.id === FUNCTION_ID));
});

void test('lineage selection: a function dbt ls returns is known, not "run dbt compile"', () => {
  const matches = partitionMatches([FUNCTION_ID, MODEL_ID], (id) => entity(id) !== undefined);
  assert.deepEqual(matches, { known: [FUNCTION_ID, MODEL_ID], missing: 0, notDrawn: 0 });
});

void test('lineage selection: a function is selected by its name', () => {
  assert.equal(rootSelector(doubleIt), 'double_it');
});

void test('Problems: a function that failed to build is reported, its skipped model is not', () => {
  const findings = collectRunFindings({
    getAllRunResults: () => runResults,
    getAnyEntity: (id) => manifest.nodes[id] ?? manifest.functions?.[id],
    getLineageEntity: entity,
  });

  assert.equal(findings.length, 1);
  assert.equal(findings[0].node.unique_id, FUNCTION_ID);
  assert.equal(findings[0].node.original_file_path, 'functions/double_it.sql');
  assert.equal(findings[0].severity, 'error');
  assert.match(findings[0].message, /^Function "double_it" failed — Database Error in function/);
});

void test('function(): completion context inside the name argument', () => {
  assert.deepEqual(parseCompletionContext("select {{ function('"), {
    kind: 'function',
    partial: '',
  });
  assert.deepEqual(parseCompletionContext('select {{function( "dou'), {
    kind: 'function',
    partial: 'dou',
  });
  assert.equal(parseCompletionContext("select function('dou"), undefined);
  assert.equal(parseCompletionContext("select {{ function('double_it') }}("), undefined);
});

void test('function(): calls are found with the span of their name', () => {
  const line = `select {{ function('double_it') }}(amount), {{ function("other") }}(id)`;
  assert.deepEqual(
    findAllFunctionCalls(line).map(({ name, start, end }) => [name, line.slice(start, end)]),
    [
      ['double_it', 'double_it'],
      ['other', 'other'],
    ],
  );
});

void test('function(): outside a Jinja tag it is SQL, not a call', () => {
  assert.deepEqual(findAllFunctionCalls("select function('double_it')"), []);
  assert.deepEqual(findAllFunctionCalls("{{ ref('a') }} where function('x') = 1"), []);
});

void test('function(): a call with a computed or extra argument is not guessed at', () => {
  assert.deepEqual(findAllFunctionCalls("{{ function(var('name')) }}"), []);
  assert.deepEqual(findAllFunctionCalls("{{ function('pkg', 'double_it') }}"), []);
});

void test('function(): the call under the cursor, only on the name', () => {
  const line = "select {{ function('double_it') }}(amount)";
  const start = line.indexOf('double_it');
  assert.equal(findFunctionCallAtPosition(line, start + 3)?.name, 'double_it');
  assert.equal(findFunctionCallAtPosition(line, 2), undefined);
  assert.equal(findFunctionCallAtPosition(line, line.indexOf('amount')), undefined);
});
