# dbt Forge — working notes

A VS Code extension for dbt projects. Reads `manifest.json` / `catalog.json` / compiled SQL
produced by the user's own dbt, and runs dbt through the project's own venv. Nothing leaves the
machine — no backend, no telemetry, no CDN.

Part of the Pulse Suite. Build layout, tsconfig and ESLint config are shared across all four
extensions — see `HARMONISATION.md` in the parent folder before changing any of them.

## Commands

```bash
npm run compile     # esbuild: dist/extension.js + dist/webview/lineage.js
npm run watch       # esbuild in watch mode
npm run typecheck   # tsc --noEmit (tsc never emits here; esbuild does)
npm test            # unit suite (parsers + indexing, no VS Code host needed)
npm run lint
npm run vsix        # installable .vsix
```

`F5` in VS Code launches an Extension Development Host with the extension loaded.

## CI

`.github/workflows/ci.yml` runs on every pull request, every push to `main` and every Monday
(06:00 UTC). It calls the same npm scripts as above, so a local run and CI cannot drift apart:

- `test`: format check, lint and `npm test` on Node 22 and 24; `test-windows` and `runtime-floor`
  (Node 18, what VS Code 1.85's extension host runs) run the suite alone.
- `package`: `npm run vsix`, then `scripts/check-package.js` (what ships, and that the bundle
  requires nothing but `vscode` and Node modules). The `.vsix` is attached to the run as an
  artifact, to try a fix from a pull request.
- `audit`: `npm audit --omit=dev`, the dependencies bundled into the `.vsix`.

Three test files check the repo itself: `workflows.test.ts` (actions pinned by commit SHA,
read-only permissions, Dependabot), `extensionManifest.test.ts` (commands and settings agree
across `package.json`, `src/` and the README) and `releaseConsistency.test.ts` (version,
CHANGELOG, README install line). A new command or setting therefore needs a README mention, and a
new top-level folder is not shipped until `scripts/check-package.js` is told so.

Actions are pinned by SHA with the version in a trailing comment; Dependabot proposes the updates.
It ignores `@types/vscode` and `@types/node` majors: they follow `engines.vscode`, which is raised
on purpose, not by a bot. It also ignores the majors of React (19 needs React Flow and a real
VS Code to try), TypeScript (7 is not accepted by `@typescript-eslint` yet) and `@vscode/vsce`
(4 needs Node 22 and changes how `vsce publish` handles saved credentials): the reason is next to
each rule in `dependabot.yml`, and removing a rule is how to take that major on purpose.

## Scope test

Before adding a feature, apply the README's Non-goals test: **does it need to know the user's dbt
project?** If it behaves identically on any SQL file, it belongs in someone else's extension.
Declining a request on this basis is expected, not a failure.

## Conventions

- Comments explain *why* a boundary is where it is, not what the code does. Match that density.
- Providers never guess: when something can't be resolved, return nothing rather than a plausible
  answer. This is a product decision, stated in the README, not an implementation gap.
- These notes are in English, like the rest of the repo (README, code comments, commit messages).

## Issues

- Reference issues with `Refs #N`, never `Fixes #N` / `Closes #N`, in commits and PRs: those
  keywords close the issue at merge, before the reporter has tried the fix.
- When there is something to try, comment on the PR mentioning the issue and the reporter
  (`@user`), saying what changed and which build to try. For a change committed without a PR,
  comment on the issue itself. The issue stays open.
- The reporter tests the fix and closes the issue themselves, or comments if it doesn't work.
  We don't close an issue a reporter is still waiting on.
- We keep the right to close an issue ourselves (out of scope per the Non-goals, duplicate, no
  feedback), always with a comment saying why.
- A follow-up on the same topic goes on the existing issue; a distinct problem gets a new issue
  that links back.
