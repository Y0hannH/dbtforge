import { test } from 'node:test';

import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';

// A release is a version bump in package.json, a dated heading in the CHANGELOG and the version in
// the README's `.vsix` install line — three edits made by hand, in one commit. Each was forgotten
// at some point in the life of the other Pulse Suite repos; this fails the pull request instead.
//
// Every rule holds between releases too, not only on a release commit: during a development cycle
// the CHANGELOG carries an `## [Unreleased]` section on top of the last released version, and the
// README keeps pointing at that last version.

const ROOT = join(__dirname, '../..');

const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
};
const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');

const HEADING = /^## \[(Unreleased|\d+\.\d+\.\d+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/gm;
const headings = [...changelog.matchAll(HEADING)].map(([, name, date]) => ({ name, date }));

void test('package.json carries a semantic version', () => {
  assert.match(version, /^\d+\.\d+\.\d+$/);
});

void test('the CHANGELOG has a dated section for the version in package.json', () => {
  // Between releases the version is the last released one, whose section sits under `Unreleased`;
  // on a release commit `Unreleased` has been renamed. A bumped version without a section means
  // that rename was forgotten.
  const entry = headings.find(({ name }) => name === version);
  assert.ok(entry, `CHANGELOG.md has no "## [${version}] - YYYY-MM-DD" heading`);
  assert.ok(entry.date, `the "## [${version}]" heading has no date`);
});

void test('the CHANGELOG lists versions newest first, with at most one Unreleased on top', () => {
  assert.ok(headings.length >= 10, 'the headings were found');
  const unreleased = headings.filter(({ name }) => name === 'Unreleased');
  assert.ok(unreleased.length <= 1, 'more than one Unreleased section');
  if (unreleased.length === 1) assert.equal(headings[0].name, 'Unreleased');

  const dated = headings.filter(({ name }) => name !== 'Unreleased');
  const key = (name: string) => name.split('.').map(Number);
  for (let i = 1; i < dated.length; i++) {
    const [newer, older] = [key(dated[i - 1].name), key(dated[i].name)];
    const ordered = newer[0] - older[0] || newer[1] - older[1] || newer[2] - older[2];
    assert.ok(ordered > 0, `${dated[i - 1].name} is listed before ${dated[i].name}`);
  }
});

void test('the README installs the .vsix of the version in package.json', () => {
  const installs = [...readme.matchAll(/code --install-extension dbtforge-(\S+)\.vsix/g)];
  assert.ok(installs.length >= 1, 'the README has a `.vsix` install line');
  for (const [, installed] of installs) assert.equal(installed, version);
});
