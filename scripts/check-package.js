// Checks what `npm run vsix` produced, run by the `package` job of CI after the build.
//
// The unit suite never looks at the .vsix, and three things only go wrong there: a file left out
// of .vscodeignore ships to every user, a file the extension needs is excluded by it, and a
// dependency esbuild did not bundle breaks activation on a machine that has no node_modules
// (`vsce package --no-dependencies` ships none).
//
//   node scripts/check-package.js
//
// Plain Node, no dependency: it also runs on a developer's machine after `npm run vsix`. The list
// of packaged files comes from `vsce ls`, the function `vsce package` itself uses, so what is
// checked is what is shipped.

const { execFileSync } = require('child_process');
const { existsSync, readFileSync, statSync } = require('fs');
const { builtinModules } = require('module');
const { join } = require('path');

const root = join(__dirname, '..');
const { version } = require('../package.json');
const vsix = join(root, `dbtforge-${version}.vsix`);

// The two bundles (the extension host and the lineage webview), the icon the Marketplace shows,
// and the documents a user reads on the extension's page.
const REQUIRED = [
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'dist/extension.js',
  'dist/webview/lineage.js',
  'resources/icon.png',
];

// What may ship: the required files, the two bundles' folder and the icons. An allowlist rather
// than a list of what must not ship, so that a new top-level file or folder fails here until
// someone decides: add it to .vscodeignore, or to this list if users need it.
const ALLOWED = [...REQUIRED, /^dist\//, /^resources\//];

// Allowed folders still must not carry these: the source maps are for debugging the bundle and
// double its size.
const FORBIDDEN = [[/\.map$/, 'a source map']];

// A .vsix is about 250 KB: the two bundles, the icon and the documents. This is not a budget, it
// is what a forgotten node_modules/ or an unminified bundle with its maps looks like.
const MAX_BYTES = 1024 * 1024;

const problems = [];

if (!existsSync(vsix)) {
  console.error(`${vsix} does not exist: run \`npm run vsix\` first.`);
  process.exit(1);
}

const size = statSync(vsix).size;
if (size > MAX_BYTES) {
  problems.push(
    `the .vsix is ${(size / 1024).toFixed(0)} KB, over the ${MAX_BYTES / 1024} KB limit`,
  );
}

const packaged = execFileSync(
  process.execPath,
  [require.resolve('@vscode/vsce/vsce'), 'ls', '--no-dependencies'],
  { cwd: root, encoding: 'utf8' },
)
  .split(/\r?\n/)
  .map((line) => line.trim().replace(/\\/g, '/'))
  .filter(Boolean);

for (const file of REQUIRED) {
  if (!packaged.includes(file)) problems.push(`${file} is missing from the package`);
}
for (const file of packaged) {
  const allowed = ALLOWED.some((rule) =>
    typeof rule === 'string' ? rule === file : rule.test(file),
  );
  if (!allowed) {
    problems.push(
      `${file} is packaged but is not on the list of what ships: ignore it in .vscodeignore`,
    );
  }
  for (const [pattern, what] of FORBIDDEN) {
    if (pattern.test(file)) problems.push(`${file} is packaged, but it is ${what}`);
  }
}

// `vscode` is provided by the host and Node's own modules by its runtime. Anything else required
// by the bundle is a dependency the user's machine does not have.
const provided = new Set(['vscode', ...builtinModules]);
const bundle = readFileSync(join(root, 'dist', 'extension.js'), 'utf8');
const required = new Set();
for (const [, specifier] of bundle.matchAll(/\brequire\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
  required.add(specifier.replace(/^node:/, ''));
}
for (const specifier of [...required].sort()) {
  if (!provided.has(specifier) && !provided.has(specifier.split('/')[0])) {
    problems.push(
      `dist/extension.js requires "${specifier}", which is neither vscode nor a Node module`,
    );
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`error: ${problem}`);
  process.exit(1);
}
console.log(
  `${vsix.split(/[\\/]/).pop()}: ${(size / 1024).toFixed(0)} KB, ${packaged.length} files, ` +
    `${required.size} modules required by the bundle, all provided by the host`,
);
