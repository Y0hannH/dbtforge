import { test } from 'node:test';

import { strict as assert } from 'assert';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { parse } from 'yaml';

// The CI configuration is checked like code. What follows are the rules the workflows state in
// their own comments; a rule nobody checks is one the next edit quietly breaks.

const ROOT = join(__dirname, '../..');
const WORKFLOWS_DIR = join(ROOT, '.github/workflows');

const workflows = readdirSync(WORKFLOWS_DIR)
  .filter((file) => file.endsWith('.yml'))
  .sort()
  .map((file) => ({
    file,
    text: readFileSync(join(WORKFLOWS_DIR, file), 'utf8'),
  }));

interface Workflow {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, { permissions?: Record<string, string> }>;
}

const parsed = workflows.map(({ file, text }) => ({ file, workflow: parse(text) as Workflow }));

function usedActions(): Array<{ file: string; line: number; action: string }> {
  const found: Array<{ file: string; line: number; action: string }> = [];
  for (const { file, text } of workflows) {
    text.split('\n').forEach((content, index) => {
      const match = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(content);
      if (match) found.push({ file, line: index + 1, action: match[1] });
    });
  }
  return found;
}

void test('there are workflows and steps to check', () => {
  // Without this, every assertion below would pass on an empty directory.
  assert.ok(workflows.length >= 1);
  assert.ok(usedActions().length >= 8);
});

void test('every action is pinned to a full commit SHA, not to a tag', () => {
  // A tag can be moved after the fact and every workflow runs with the repository's permissions.
  // Dependabot proposes the new SHA, together with the version comment, in a pull request.
  const mutable = usedActions()
    .filter(({ action }) => !action.startsWith('./') && !/@[0-9a-f]{40}$/.test(action))
    .map(({ file, line, action }) => `${file}:${line} ${action}`);
  assert.deepEqual(mutable, [], 'actions not pinned by SHA');
});

void test('every pinned action says which version the SHA is', () => {
  // Without the comment a reviewer of a Dependabot pull request cannot tell what moved.
  const bare = usedActions()
    .filter(({ action }) => /@[0-9a-f]{40}$/.test(action))
    .filter(({ file, line }) => {
      const text = workflows.find((w) => w.file === file)?.text ?? '';
      return !/#\s*v\d/.test(text.split('\n')[line - 1]);
    })
    .map(({ file, line, action }) => `${file}:${line} ${action}`);
  assert.deepEqual(bare, [], 'pinned actions without a version comment');
});

void test('workflows are read-only: no workflow or job asks for more than contents: read', () => {
  // The workflows run untrusted pull requests. Write access, if one ever needs it (a release job),
  // is granted on that job alone and this test is then the place to say so.
  for (const { file, workflow } of parsed) {
    assert.deepEqual(workflow.permissions, { contents: 'read' }, `${file}: top-level permissions`);
    for (const [name, job] of Object.entries(workflow.jobs)) {
      assert.equal(job.permissions, undefined, `${file}: job ${name} sets its own permissions`);
    }
  }
});

void test('CI runs on pull requests, on main, and weekly', () => {
  const ci = parsed.find(({ file }) => file === 'ci.yml')?.workflow;
  assert.ok(ci, 'ci.yml exists');
  assert.ok('pull_request' in ci.on);
  assert.ok('push' in ci.on);
  // The weekly run is the only thing that reports an advisory published after a release.
  const schedule = ci.on.schedule as Array<{ cron: string }>;
  assert.ok(schedule.length >= 1 && schedule.every(({ cron }) => /^\d+ \d+ \* \* \d$/.test(cron)));
});

void test('Dependabot watches the actions and the npm dependencies, from the root', () => {
  const dependabot = parse(readFileSync(join(ROOT, '.github/dependabot.yml'), 'utf8')) as {
    updates: Array<{ 'package-ecosystem': string; directory: string }>;
  };
  for (const ecosystem of ['github-actions', 'npm']) {
    const entries = dependabot.updates.filter((u) => u['package-ecosystem'] === ecosystem);
    // One entry each: a second one on the same directory opens every update twice.
    assert.equal(entries.length, 1, `exactly one ${ecosystem} entry`);
    assert.equal(entries[0].directory, '/');
  }
});
