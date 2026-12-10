import { test } from 'node:test';

import { strict as assert } from 'assert';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

// package.json declares what the extension contributes; src/ registers what it implements; the
// README documents what a user can do. Nothing links the three, so a command added to one and
// forgotten in another passes every other test. The suite never runs inside a VS Code host, so this
// is the check that a declared command has a handler — an unregistered one only shows its
// "command not found" error when a user clicks it.

const ROOT = join(__dirname, '../..');

interface Manifest {
  contributes: {
    commands: Array<{ command: string; title: string }>;
    configuration: { properties: Record<string, unknown> };
    menus?: Record<string, Array<{ command?: string }>>;
    keybindings?: Array<{ command: string }>;
    viewsWelcome?: Array<{ contents: string }>;
  };
}

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Manifest;
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');

const sources = (readdirSync(join(ROOT, 'src'), { recursive: true }) as string[])
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => readFileSync(join(ROOT, 'src', file), 'utf8'))
  .join('\n');

const declared = manifest.contributes.commands.map(({ command }) => command);
const settings = Object.keys(manifest.contributes.configuration.properties);

const registered = [...sources.matchAll(/registerCommand\(\s*'([^']+)'/g)].map((match) => match[1]);

void test('there is something to check', () => {
  // Without this, every assertion below would pass on a manifest or a source tree read as empty.
  assert.ok(declared.length >= 20);
  assert.ok(registered.length >= 20);
  assert.ok(settings.length >= 10);
});

void test('every command the manifest declares is registered in src/', () => {
  const missing = declared.filter((id) => !registered.includes(id));
  assert.deepEqual(missing, [], 'declared in package.json, no registerCommand call');
});

void test('every command src/ registers is declared in the manifest', () => {
  // A registered command nobody declared has no title, so it is not in the Command Palette and no
  // menu can show it: it is either dead code or a contribution someone forgot.
  const undeclared = registered.filter((id) => !declared.includes(id));
  assert.deepEqual(undeclared, [], 'registered in src/, not in package.json');
});

void test('no command is declared or registered twice', () => {
  assert.deepEqual(
    declared.filter((id, i) => declared.indexOf(id) !== i),
    [],
  );
  assert.deepEqual(
    registered.filter((id, i) => registered.indexOf(id) !== i),
    [],
  );
});

void test('every command a menu, a keybinding or a welcome view points at is declared', () => {
  const referenced = new Set<string>();
  for (const items of Object.values(manifest.contributes.menus ?? {})) {
    for (const { command } of items) if (command) referenced.add(command);
  }
  for (const { command } of manifest.contributes.keybindings ?? []) referenced.add(command);
  for (const { contents } of manifest.contributes.viewsWelcome ?? []) {
    for (const [, id] of contents.matchAll(/\(command:([^)\s]+)\)/g)) referenced.add(id);
  }
  assert.ok(referenced.size >= 5, 'the contributions that reference a command were found');
  const unknown = [...referenced].filter((id) => !declared.includes(id));
  assert.deepEqual(unknown, [], 'referenced, but not declared as a command');
});

void test('every setting is under dbtForge. and src/ knows its name', () => {
  const foreign = settings.filter((key) => !key.startsWith('dbtForge.'));
  assert.deepEqual(foreign, []);
  // The key as the code writes it, after the `dbtForge` section: a setting nothing reads is a
  // control that does nothing.
  const unread = settings.filter((key) => {
    const name = key.slice('dbtForge.'.length);
    return !new RegExp(`['"\`]${name}['"\`]`).test(sources);
  });
  assert.deepEqual(unread, [], 'declared in package.json, never read in src/');
});

void test('every command id and every setting is in the README, and the README names no other', () => {
  const undocumented = [...declared, ...settings].filter((id) => !readme.includes(id));
  assert.deepEqual(undocumented, [], 'declared in package.json, not mentioned in README.md');

  const known = new Set([...declared, ...settings]);
  const stale = [...new Set(readme.match(/dbtForge\.[A-Za-z]+/g) ?? [])].filter(
    (id) => !known.has(id),
  );
  assert.deepEqual(stale, [], 'mentioned in README.md, not declared in package.json');
});
