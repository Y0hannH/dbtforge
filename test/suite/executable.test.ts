import { test } from 'node:test';

import { strict as assert } from 'assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { resolveDbtExecutable, resolveDbtPathSetting } from '../../src/dbt/executable';

const DBT = process.platform === 'win32' ? 'dbt.exe' : 'dbt';

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'dbtforge-executable-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void test('nothing configured: dbt from PATH', () => {
  assert.deepEqual(resolveDbtExecutable({ dbtPath: '', pythonPath: '' }), {
    ok: true,
    executable: 'dbt',
  });
});

void test('pythonPath: the dbt installed next to it', () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, DBT), '');
    assert.deepEqual(resolveDbtExecutable({ dbtPath: '', pythonPath: join(dir, 'python') }), {
      ok: true,
      executable: join(dir, DBT),
    });
  });
});

void test('pythonPath without a dbt next to it is an error, not a fallback to PATH', () => {
  withTempDir((dir) => {
    const result = resolveDbtExecutable({ dbtPath: '', pythonPath: join(dir, 'python') });
    assert.ok(!result.ok);
    assert.match(result.reason, /dbtForge\.pythonPath/);
    assert.match(result.reason, /dbtForge\.dbtPath/);
  });
});

void test('dbtPath wins over the dbt of the venv', () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, DBT), '');
    const standalone = join(dir, 'standalone-dbt');
    writeFileSync(standalone, '');
    assert.deepEqual(
      resolveDbtExecutable({ dbtPath: standalone, pythonPath: join(dir, 'python') }),
      { ok: true, executable: standalone },
    );
  });
});

void test('dbtPath as a bare command is left for PATH to resolve', () => {
  assert.deepEqual(resolveDbtExecutable({ dbtPath: 'dbtf', pythonPath: '' }), {
    ok: true,
    executable: 'dbtf',
  });
});

void test('dbtPath that does not exist is an error, even with a usable venv', () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, DBT), '');
    const result = resolveDbtExecutable({
      dbtPath: join(dir, 'gone', DBT),
      pythonPath: join(dir, 'python'),
    });
    assert.ok(!result.ok);
    assert.match(result.reason, /dbtForge\.dbtPath/);
  });
});

void test('dbtPath that is a folder is an error', () => {
  withTempDir((dir) => {
    mkdirSync(join(dir, 'bin'));
    const result = resolveDbtExecutable({ dbtPath: join(dir, 'bin'), pythonPath: '' });
    assert.ok(!result.ok);
    assert.match(result.reason, /not a file/);
  });
});

void test('the setting: empty and bare names are untouched, paths are made absolute', () => {
  const project = join(tmpdir(), 'project');
  const absolute = join(tmpdir(), 'tools', DBT);
  assert.equal(resolveDbtPathSetting(project, ''), '');
  assert.equal(resolveDbtPathSetting(project, '   '), '');
  assert.equal(resolveDbtPathSetting(project, 'dbtf'), 'dbtf');
  assert.equal(resolveDbtPathSetting(project, ` ${absolute} `), absolute);
  assert.equal(resolveDbtPathSetting(project, `bin/${DBT}`), join(project, 'bin', DBT));
});
