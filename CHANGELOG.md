# Changelog

All notable changes to the dbt Forge extension are documented in this file.

## [0.26.0] - 2026-12-17

### Added
- **`dbtForge.dbtPath`: point dbt Forge at the dbt executable itself.** dbt 2 is a standalone binary, but dbt could only be found next to a venv's Python (`dbtForge.pythonPath`) or on PATH. The new setting takes a full path, a path relative to the project root, or a command name on PATH such as `dbtf`, and takes precedence over `pythonPath`. A path that doesn't exist is reported, rather than replaced by whichever `dbt` happens to be on PATH.
- **User-defined functions.** dbt 1.11 and 2 keep them in a `functions` section of the manifest, which dbt Forge didn't read.
  - **They appear in the lineage and in the Parents / Children / Tests panel**, as `function · scalar`. The lineage's Select no longer answers "not in the manifest, run `dbt compile`" for a selection that includes one.
  - **A function that fails to build is listed in Problems.** Before, a failed build could leave Problems empty: the function was unknown, and the models downstream of it are only skipped.
  - **`{{ function('...') }}` gets autocomplete, Go to Definition and hover** (signature and description), and a warning when it doesn't resolve.
  - Not covered yet: Search, Find All References on a function, opening the lineage from a function's own file, and the modified/impacted marks of state-aware builds.

### Fixed
- **Messages about a missing or stale `catalog.json` no longer say to run `dbt docs generate`,** which doesn't write it on dbt 2. The notification and the `.yml` column warnings point to *Generate Docs*, which runs the right command for the installed dbt.

## [0.25.3] - 2026-12-16

### Fixed
- **Generate Docs writes `catalog.json` on dbt 2.** dbt 2 runs `dbt docs generate` successfully without writing the catalog, so the button left column autocomplete, `*` expansion, the Columns section and `.yml` reconciliation on a stale (or missing) catalog without saying so. The button now reads `dbt --version` and runs `dbt compile --write-catalog` on dbt 2, `dbt docs generate` on dbt 1.x — and when the version can't be read. Refs [#78](https://github.com/Y0hannH/dbtforge/issues/78), [#74](https://github.com/Y0hannH/dbtforge/issues/74).

## [0.25.2] - 2026-12-14

### Fixed
- **No more `--use-colors is no longer supported` warning on dbt 2.** Data preview and the lineage's selector field passed `--no-use-colors` to `dbt show` and `dbt ls`. Colour is now turned off through `NO_COLOR` and `DBT_USE_COLORS`, so their output stays free of ANSI codes on dbt 1.x as well. Refs [#74](https://github.com/Y0hannH/dbtforge/issues/74).

## [0.25.1] - 2026-12-10

### Added
- **Search finds columns, schemas and more than models.** *Search Models* is now *Search*: the same picker also lists sources (`raw.orders`), schemas, macros, exposures, semantic models, metrics and saved queries, and the columns of every model, seed, snapshot and source.
  - **Columns** are listed once you start typing — a project's columns outnumber everything else, and on an empty box they would bury the models. Each row says which table it belongs to and its type, so `customer_id` on forty tables is forty rows; choosing one opens that table's file on the column (in a model's final `SELECT`, under the table in a source's `.yml`). When the file can't say where it is, it opens without a selection and the status bar says why, rather than landing on the first place the name appears.
  - **Columns come from `catalog.json` and the `.yml` together**, matched ignoring case: the catalog's spelling and type win, and a column only the `.yml` documents (not built yet) is still found.
  - **A schema** lists the models, seeds, snapshots and sources built in it, and opens the one you pick. They are grouped on the node's `schema` (and `database`), not on a source's name, and read from the manifest — so they are those of the target of the last compile. An ephemeral model, which has no relation, is not listed under one.
  - **Macros** are the project's own and those of packages installed under `dbt_packages/`; dbt-core's and the adapter's built-in macros have no file to open and are left out.
  - **Tests, unit tests and analyses are not listed**: generated test names are noise.
  - The command id stays `dbtForge.searchModels`, so a keybinding written against it keeps working.

## [0.25.0] - 2026-12-02

### Added
- **Expand `*` into its columns.** With the cursor on a `*` or `alias.*` in a `SELECT` list, the lightbulb (or `Ctrl+.`, or right-click → *Refactor…*) offers *Expand \* into N columns*, which replaces it with the columns it stands for, one per line, aligned on where the `*` stood.
  - **Columns come in the table's own order**: from `catalog.json` for a model or source (so `dbt docs generate` must have run since the model was built), or from the `SELECT` list of a CTE in the same file — `select * from final` included.
  - **Trailing or leading commas**, set by `dbtForge.expandStarCommas`.
  - **When it can't expand, it says why.** The lightbulb only appears when the action can run, but `Ctrl+.` or right-click → *Refactor…* on the `*` lists it greyed out with the reason — the model isn't in `catalog.json` yet, the `*` reads a join — rather than "No code actions available".
  - **Offered only when the list is complete.** A join, a comma join, `* exclude (…)`, a later `UNION` branch, an unbuilt model, a CTE with an expression that has no name (`count(*)`) or that mixes `*` with other columns: no lightbulb, rather than a list that silently changes what the model outputs. A column whose name would need quotes cancels it too, since how to quote it is the adapter's business.
  - Refs [#60](https://github.com/Y0hannH/dbtforge/issues/60).
- **A Columns section in the Parents / Children / Tests panel.** Under Tests, the model's final columns, so a long chain of CTEs doesn't hide what the model actually outputs.
  - **From `catalog.json`, with their types**, once the model is built and `dbt docs generate` has run: the table as downstream models see it. Otherwise **from the file's final `SELECT`**, following a `select * from final` into that CTE, with the same rule as *Expand \*\**: the whole list or none, never a list one column short.
  - **Click a column to jump to it** — in the final `SELECT`, or in the CTE it passes through on a `select *`. Hovering shows its description from the `.yml`.
  - Re-read on save, so the list and the jump targets follow the file being edited.

### Fixed
- **`select distinct a, b` names its columns.** `DISTINCT` was read as part of the first column, so a CTE written that way completed without that column, and `select distinct *` was not recognised as a star.

## [0.24.0] - 2026-11-17

### Added
- **Model Runtimes: every model's build time, slowest first.** A new panel in the dbt Forge sidebar lists the models, seeds and snapshots of the last runs by `execution_time`, so the slowest ones — the ones worth optimising first — are at the top.
  - **Click a line to open the model.** Its tooltip gives the command and status, when it ran, and dbt's message if it failed or warned.
  - **A failed model keeps its place**, marked `failed`: the time was spent all the same. Skipped models and tests are left out — a skipped model didn't run, and a test checks a build rather than being one.
  - **Read from `run_results.json`**, like the run status in the lineage, so it costs no extra dbt run. dbt rewrites that file on every invocation; dbt Forge keeps each node's latest time while the window is open, so rebuilding one model updates its line without emptying the list. After a window reload only the last file is known, so a full `dbt build` is what fills it.
  - Refs [#57](https://github.com/Y0hannH/dbtforge/issues/57).

## [0.23.0] - 2026-11-03

### Added
- **Metrics, semantic models, saved queries and unit tests appear in the lineage.** They were in the manifest's `child_map` all along and were skipped; they are now drawn like exposures, as `metric · ratio`, `semantic_model`, `saved_query` and `unit_test`, and clicking one opens the `.yml` that declares it.
  - **Unit tests count as tests.** They are hidden until the Tests filter is on, and the expand button doesn't count them while they are hidden.
  - **They are never hidden by the materialization filter**, which only means something for what dbt builds, and any of them can be the root of a graph.
  - **The Parents / Children / Tests panel lists them** under Children, with an icon each.
  - **The larger view's Select now draws them** when `dbt ls` returns them. A node the manifest doesn't know is counted as *not in the manifest*, like any other; only groups are still reported as a kind the graph doesn't draw.
  - A manifest from before these sections existed draws exactly what it did.
- **A `ref()` to a private model from outside its group is flagged.** A model declared `access: private` can only be referenced from its own group, and dbt refuses the rest at parse time; the warning appears on the `ref()` in the Problems panel before that. It is only raised when the model the call is written in is in the manifest, and only for a model, so a file not yet compiled is never accused.

### Fixed
- **Column autocomplete after `ref('package', 'model')` and `ref('model', v=2)`.** The alias was only found after a single-argument `ref()`, so these gave nothing. They are now read, including `version=` and a package together, and the alias resolves to the right model: a pinned version to exactly that version, a package to that package's model rather than a same-named one from another.
  - A version written as an expression (`v=var('v')`) still gives nothing, on purpose: it could be any version.
- **`ref('package', 'model')` is checked against the package.** Go to Definition, hover, Find References and the broken-ref warning looked the model up by name alone, so a wrong package went unnoticed and a same-named model in another package could be the one opened. A package that doesn't have the model is now reported as `package.model` not found.

## [0.22.1] - 2026-10-30

### Fixed
- **The larger lineage view's Select no longer answers "dbt selected no nodes" on dbt-core 1.11.** dbt 1.11 prints each node from `dbt ls` behind its log prefix (`08:36:49.670627 [info ] [MainThread]: {…}`), even with `--quiet`, and only lines starting with `{` were read, so every node was dropped. The prefix is now recognised; text that merely contains a `{` still isn't read as a node.
  - **When dbt prints something that can't be read, the dbt Forge output channel now gets the command and the start of what dbt printed**, instead of the view saying nothing was selected.
  - Refs [#4](https://github.com/Y0hannH/dbtforge/issues/4).

## [0.22.0] - 2026-10-26

### Added
- **Search Models: find a model by name and open it.** A magnifier in the dbt Forge panel's title bar (and `dbt Forge: Search Models` in the Command Palette) opens a picker over every model, seed and snapshot in the project.
  - **Matches the folder and the package as well as the name**, so `marts/fin` narrows to a folder and two `stg_orders` in different folders can be told apart.
  - **Each version of a versioned model is listed on its own** (`dim_customers (v1)`, `dim_customers (v2)`), so an older version is as reachable as the latest.
  - **Reads the manifest only.** If a file has moved since the last compile, it says so rather than opening an empty document.
  - Refs [#50](https://github.com/Y0hannH/dbtforge/issues/50).

## [0.21.0] - 2026-10-26

### Added
- **Select and Exclude in the larger lineage view: dbt's full selection language, run for real.** The editor tab's lineage gets two fields and a **Run** button. Type a selection — `tag:nightly`, `orders,config.materialized:table`, `@orders`, a union of two unrelated models — and the graph becomes what `dbt ls` returns for it, through your venv.
  - **Two fields, like dbt Docs and the CLI's `--select` / `--exclude`**, so an exclusion doesn't have to be written into the selection. Space-separated terms are a union, commas an intersection, exactly as in dbt.
  - **Select starts from the depth controls.** With 3 up and 1 down on `orders` it reads `3+orders+1`, and follows the controls until you type in it; **Clear** puts it back.
  - **Nothing runs while you type.** `dbt ls` re-parses the project, which takes seconds on a large one, so only **Run** (or Enter) starts it, and **Cancel** stops it. A failure shows dbt's message under the field and keeps the graph that was there; the full error goes to the dbt Forge output channel.
  - **The graph is the selection and nothing else.** Only the manifest's edges *between* matched nodes are drawn, so two unrelated models are two separate islands, and no node offers to expand — that would quietly turn a query result back into a walk. The Tests and Hide-materialization filters still apply to the result; the depth controls are disabled, since the selection decides how far it reaches.
  - **What can't be drawn is counted, never guessed.** A node `dbt ls` returns that the manifest doesn't know — it is older than your files — is reported (*"1 node not in the manifest — run `dbt compile`"*), as are metrics and other kinds the graph doesn't draw, and nodes hidden by the filters.
  - **There is a ceiling: 300 nodes.** Past it the graph is not truncated; you get the count and a prompt to narrow the selection.
  - **The lineage stops following the active editor while a selection is on screen.** Clicking a node opens its file, which would otherwise retarget the graph and throw the selection away the moment you used it.
  - **Needs `dbt` in the configured venv and a profile that loads.** `dbt ls` reads the profile but never connects. The selected environment (`--profile` / `--target`) is passed, as for every other dbt command. A term starting with `-` is refused rather than handed to dbt as an option.
  - Refs [#4](https://github.com/Y0hannH/dbtforge/issues/4).

## [0.20.0] - 2026-10-20

### Added
- **Use the project's own manifest as the reference, with one command.** Without a CI artefact, state-aware builds needed a folder you had to create by hand: compile on `main`, find `target/manifest.json`, copy it somewhere, point dbt Forge at it. **Use Current Manifest as Reference** does the copy.
  - **The copy is the point.** `target/manifest.json` is rewritten by every compile, so pointing at it would compare the project with itself and find nothing. The copy is the one fixed thing: be on `main`, compile, run the command, switch to your branch, and what you change is marked `modified` once you compile.
  - **It asks first, and says when the manifest was written.** The mistake that matters — saving the manifest of a branch that already has your changes — makes every later comparison come out empty and shows nothing wrong. The dialog also says the manifest should have been compiled with the environment you want `--defer` to read from, since that is where its relation names point.
  - **The copy lives in the extension's storage**, never in the project: nothing appears in `git status`, and dbt Forge still adds no file to your project.
  - **Offered when a build needs a reference and none is set**, beside *Choose folder…*.
- **State-aware builds: build what changed, on top of the reference environment.** Point dbt Forge at a folder holding a reference `manifest.json` — a build of `main`, or a CI artefact — with **Set Reference Manifest Folder…** (or `dbtForge.stateDir`), and:
  - **The lineage and the relatives panel mark what differs**, on the row above the name: `modified` (its SQL or its config changed), `new` (not in the reference), and `impacted` (downstream of a change — what `state:modified+` would also build). Hover in the panel gives the reason. Setting the folder says at once what it found: *2 modified, 1 new, 5 downstream of a change*.
  - **Build Modified + Downstream** runs `dbt build --select state:modified+ --defer --state <folder>`.
  - **Build Model, Deferring Upstream to the Reference** (in the title-bar menu) builds the open model with `--defer`, so its upstream is read from the reference instead of having to exist in your own schema. A versioned model is selected by its file.
  - **`--defer` is always passed.** The upstream of a modified node isn't selected, so without it those `ref()`s would resolve to a schema where they were never built.
  - **The comparison is local and a subset of dbt's.** It looks at a node's SQL (the file checksum) and its config as written (`unrendered_config`, which is what dbt compares, so an environment-dependent value isn't a change). A changed macro or contract is not found, which is why a mark is only ever a positive: a node with none has no difference *found*, not "unchanged", and dbt may select more.
  - **Without a reference, nothing changes**, and the build commands offer to choose a folder rather than run a build that would select everything.
  - **The folder is remembered per machine** (workspace state), not written to `.vscode/settings.json`, like the environment choice.
- **The versions of a model are told apart.** Two versions of `dim_customers` used to be two boxes with the same name in the lineage and two identical rows in the Parents / Children / Tests panel. They now read `dim_customers (v1)` and `dim_customers (v2)`, and the version a bare `ref()` goes to carries `· latest` on its row above the name. The lineage tab, the data preview's header and the relatives panel use the same name.
- **A schema `.yml` is read version by version.** `versions:` entries and the columns listed under each are now understood, and each version is compared against its own table in `catalog.json`:
  - **A column listed under a version** is wrong when *that* version's table lacks it.
  - **A column listed at the top** applies to every version, so it is only reported when *no* version has it — one version missing it is what `exclude:` is for. It is not judged at all while any version's table is unknown, since a version never built might be the one that has it.
  - **`include:` / `exclude:` entries** document no one column and are skipped.
  - **`dbtForge.flagUndocumentedColumns`** names the version (`"dim_customers v2" has 1 column not documented here`) and counts the shared top-level columns as documented for each.
  - **A column documented twice** under one version is caught under that version.
  - **Removing a stale column works there too**, under a version or at the top. *Adding* columns is still not offered on a versioned model: which version's table to follow is the author's to say.
- **Build, Test and Data Preview select a versioned model by its file.** `--select dim_customers` picks every version of a model, so Build Model on `dim_customers_v2.sql` also built v1, and the data preview — which dbt only runs on a single node — refused. They now pass `path:models/marts/dim_customers_v2.sql`, the selector the folder and compile commands already use.
- **Quick fixes on a schema `.yml`**, for what the column warnings point out. Both work on the text, touching only the lines they are about — comments, blank lines and quoting are left alone.
  - **Remove a documented column the table doesn't have.** The warning on it offers *Remove column "x" from this file*, which takes the whole entry — name, description, tests. When it was the only column, the `columns:` key goes too: an empty one is a null, which dbt reads as a malformed schema.
  - **Add the columns the file leaves out.** On a model's, seed's, snapshot's or source table's name, *Add the N undocumented columns from catalog.json* appends them as `- name:` stubs in table order, creating `columns:` when there is none.
  - **Neither is offered on a model that declares `versions:`.** Top-level columns apply to every version while the catalog describes one table, so a fix built on it could break another version.
  - Offered only where `catalog.json` can answer, like the warnings they follow.
- **A model, seed or snapshot that errored is in the Problems panel too**, on the first line of its file, carrying dbt's own message — `Model "dim_customers" (v2) failed — Runtime Error in model dim_customers_v2: Binder Error: Referenced column "country_code" not found…`. The version is named, so two versions of a model are not confused.
  - **A skipped node is not listed.** It was skipped because something upstream failed, and that upstream node is the entry worth having; listing both would bury the cause under its consequences.
- **Each node shows what its last `dbt build`, `run` or `test` did.** In the lineage graph a row under the name reads `✓ 4.2s`, `✗ failed` or `– skipped`, and the Parents / Children / Tests panel swaps its icon and description for the same. Hover for the command, dbt's status, the duration, when it ran and dbt's own message.
  - **A model that built fine but fails a test is shown as failing**, with the count: `3.4s · 1 test failing`. The graph hides tests by default, so without this a failing test would be invisible there. A model nothing was said about shows nothing — never a green mark.
  - **A failed test says how many rows it returned** (`failed · 3 rows`); a `warn`-severity test is a warning, not a failure.
  - **Read from `run_results.json`**, so it costs no dbt run, and an open graph updates when a run finishes without losing what you had expanded. `dbtForge.runResultsPath` moves the file.
  - **Only commands that execute nodes are read** — `build`, `run`, `test`, `seed`, `snapshot`, `retry`. `compile`, `docs generate` and `show` write the same file with every node `success`, which would read as "ran fine" when only the SQL was rendered; they, and a file that doesn't say which command wrote it, are left out.
  - **Results are kept per node across invocations.** dbt rewrites the file in full each time, so `dbt run --select a` would otherwise erase everything said about `b`; each entry keeps the time of its own run. Deleting the file (`dbt clean`) clears them.
- **A test that failed or warned appears in the Problems panel, on the line that declares it** — `Test "unique" on fct_orders.order_id failed — 3 rows returned. Last run: …`. A click opens the `.yml` on the test itself, so the failure no longer has to be found in the terminal output and looked up by name.
  - **As precise as the file allows, and no more.** The test's own entry when exactly one entry could be it, otherwise the column it is attached to, otherwise the model. Two identical `- not_null` under one column stop at the column rather than pick one.
  - **A failed test is an error, a `warn`-severity one a warning.** A singular test (a `.sql` under `tests/`) is shown on the first line of its file.
  - **Present for files nobody has opened**, and replaced as a whole on every run: a test that passes next time simply disappears.
  - Tests only. A model that errored shows on the node, not yet in the Problems panel.

### Fixed
- **A manifest with no `sources` key crashed the index on load.** dbt always writes the section, but a partial or hand-edited manifest can omit it, and tags, source resolution and the lineage all read it unguarded. A missing `sources` now means no sources, like a missing `exposures`, `macros` or `docs` already did.
- **A `ref()` to a versioned model went to whichever version the manifest listed last.** A model with versions is several nodes sharing one `name`, and the ref index was keyed by name alone, so they overwrote each other. A bare `ref('dim_orders')` now resolves to the model's `latest_version` — which is what dbt does, and not necessarily the highest version, since a newer one can be a prerelease — whatever order the manifest lists them in.
  - **A call that names a version resolves to exactly that version.** `ref('dim_orders', v=1)` and `version=1` go to v1 for Go to Definition, hover and the broken-ref warning, which now says `No version "3" of "dim_orders"` when it is the version that is missing. Hover shows the version.
  - **Find All References tells the versions apart.** From v1, a bare call counts only when v1 is the latest, and a `v=2` call is left out.
  - **A version written as an expression** (`v=var('orders_version')`) resolves to nothing — no hover, no jump, no warning — rather than to the latest: dbt reads it at compile time, and this scan can't.
  - **When a manifest doesn't write `latest_version`**, the highest version is used, numerically — the rule dbt applies itself when a `.yml` doesn't declare one.
  - Column autocomplete is unchanged: an alias after `ref('m', v=2)` is still not detected, as the README says.

## [0.19.0] - 2026-10-13

### Added
- **Column autocomplete without a prefix now reads from a CTE** ([#14](https://github.com/Y0hannH/dbtforge/issues/14)). In a final `SELECT` that reads exactly one CTE, or in a CTE body that reads exactly one other CTE, columns are suggested with nothing typed before them: `select |  from cte3` offers `cte3`'s columns. Until now only a `ref()`/`source()` could be the one table, so a model written the way a style guide without aliases writes it got nothing outside a CTE's own body.
  - **One table, unaliased, unjoined, one `SELECT`.** A join, a comma, a subquery or a `UNION` stands it down, as does an alias — `cte3.` is still the way there.
  - **A CTE can only be read by the ones written after it.** A body never resolves against itself or a later CTE.
  - **A CTE with a `*`** is answered whole or not at all, by the same rule as `my_cte.`.
  - A final `SELECT` that reads a single `ref()`/`source()` after CTEs now completes too; it used to be refused because a CTE existed somewhere in the file.

- **The lineage in the bottom panel has a way to its larger view** ([#4](https://github.com/Y0hannH/dbtforge/issues/4)). A **Full lineage** button in the toolbar opens the same graph, with the same depth and exclusion choices, in an editor tab — reusing the tab if one is already open, and taking focus, since you asked for it.
  - **The minimap now lives only in the tab.** The panel is short and wide and its toggles already say how much of the DAG is drawn; the minimap there took a corner of a graph with little height to spare. In the editor tab it behaves as before (shown from 10 nodes).
  - The two are independent once open: changing the scope in one doesn't move the other, though both still follow the active editor.
  - This is the first half of what was agreed on the issue. Running a full dbt selection (`dbt ls`) from the larger view is the second, and is not in this release.

### Fixed
- **A CTE's explicit column list was ignored** ([#36](https://github.com/Y0hannH/dbtforge/issues/36)). For `with orders_renamed (order_id, customer_id) as (select id, cust from …)`, `orders_renamed.` offered `id` and `cust` — names the CTE doesn't have. The list is now the CTE's columns, in full, and the `SELECT` list is not read: a `*` in the body no longer pulls the table's columns in under their old names either.
  - **A list that can't be read in full gives no suggestions** (a Jinja expression inside the parentheses), rather than falling back to the `SELECT` list's names.
  - No catalog needed: the list is in the file.
- **A CTE joined to a `ref()` was treated as reading only the `ref()`.** In `from {{ ref('b') }} join a on …` inside a CTE body, the unprefixed completion resolved against `b` alone, although `a` is a second table. The FROM clause is now read as a whole, so a join to a CTE, a comma join to one, a subquery, or a `pivot` after the table stands it down.
- **A file that opens with `WITH` but can't be parsed** (an unbalanced parenthesis mid-edit) is no longer read as a file with no CTEs; it gets no unprefixed suggestions until it parses again.

## [0.18.0] - 2026-10-12

### Added
- **A `downstream` dynamic table shows the shortest lag it can be held to** ([#28](https://github.com/Y0hannH/dbtforge/issues/28)). `target_lag: downstream` still shows as declared, but the lineage graph now adds the shortest lag declared by the dynamic tables that read it: `model · dynamic_table (downstream, ≤ 10 minutes)`. That is Snowflake's documented rule — a `downstream` table is refreshed as often as its most demanding consumer needs.
  - **It is an upper bound, hence the `≤`.** dbt only knows the consumers it builds; a dynamic table created elsewhere can only shorten the real lag.
  - Looks through plain tables, views and chains of `downstream` dynamic tables, and stops at the first dynamic table with a real lag: that table's own schedule is what its upstream serves.
  - No dynamic table downstream names a lag: still `unresolved`, as before.
  - **No minimum is claimed when a downstream lag can't be read** as a duration (an unrendered Jinja expression, an unknown unit): the row falls back to the bare `downstream`, because the unreadable one could be the shortest.
  - The keyword is now matched in any case, as Snowflake accepts it: `DOWNSTREAM` is treated like `downstream`.

### Fixed
- **`my_cte.` offered only the columns a CTE names, hiding the ones its `*` adds** ([#14](https://github.com/Y0hannH/dbtforge/issues/14)). For `select … as gmv_id, * from {{ ref('gmv_finalized') }}` the list was just `gmv_id`, as if that were all of them. A CTE with a `*` is now answered whole or not at all:
  - **Resolved from the catalog** when the `*` is unambiguous: the CTE's first `SELECT` (a `UNION` takes its names from it) reads exactly one `ref()`/`source()`, and a `*` or `alias.*` is not qualified by some other alias. The result is the named columns plus the table's, deduplicated ignoring case.
  - **No suggestions** when it isn't: a join or comma, a subquery, a pivot, a read from another CTE or a plain table, `* exclude (…)`, or a Jinja macro such as `dbt_utils.star()`. The same when the model was never built, since the catalog has nothing for it.
  - A CTE of a bare `select * from {{ ref('orders') }}` now completes too; it used to be skipped because it names no column.
  - Needs `dbt docs generate`, like every catalog-backed suggestion.
- **`Ctrl+K L` / `Cmd+K L` did nothing on a seed** ([#29](https://github.com/Y0hannH/dbtforge/issues/29)). The shortcut was only bound while a `.sql` file was focused, so on a seed's `.csv` VS Code swallowed the chord and answered "not a command". Show Lineage was already reachable from the CodeLens, the Explorer menu and the command palette; the shortcut now works there too. The build, test and preview shortcuts stay on `.sql`: a seed has nothing to run them on.
- **The title-bar menu was missing on a seed.** The dbt Forge icon only appeared on `.sql` files, so a seed's `.csv` had no title-bar way to reach Show Lineage. It now appears on a seed, holding that one item; build, test, preview and compile stay on `.sql`.

## [0.17.0] - 2026-10-06

### Added
- **Exposures appear in the lineage graph** ([#30](https://github.com/Y0hannH/dbtforge/issues/30)). A dashboard, notebook or app declared under `exposures:` is drawn downstream of the models it depends on, as dbt docs does: `exposure · dashboard`. Exposures are always leaves, are never hidden by the materialization filter, and can themselves be the root of a graph. Clicking one opens the `.yml` that declares it.
  - The Parents / Children / Tests panel lists them too: a model's dashboard now shows under Children.
- **The lineage follows the active editor** ([#25](https://github.com/Y0hannH/dbtforge/issues/25)). With a lineage open, switching to another model, seed or snapshot redraws it for that file, keeping your depth and exclusion choices. It never opens a lineage by itself, never takes focus, and ignores files that are not a node.
  - **`dbtForge.lineageFollowsEditor`** (on by default) turns it off, for anyone who wants the graph to stay put.

### Fixed
- **Sources were missing from the lineage graph.** The graph's edges already pointed at them, but the walk only resolved ids found in `manifest.nodes`, so they were silently dropped. They now appear upstream, labelled `source_name.table` (two sources often share a table name) with `source` as the type, and show in the Parents panel as well.

### Known limits
- `metrics`, `semantic_models` and `saved_queries` are in the manifest's `child_map` but are still not drawn in the lineage.

## [0.16.0] - 2026-09-24

### Added
- **A downstream dynamic table with nothing to inherit a lag from is flagged** ([#28](https://github.com/Y0hannH/dbtforge/issues/28)). `target_lag: downstream` still shows exactly as declared — dbt records the word, not what Snowflake resolves it to at run time — but the lineage graph now also answers the one related question it can, without guessing: is there anything downstream to defer to at all. `model · dynamic_table (downstream, unresolved)` when no dynamic table anywhere in the downstream closure states a real lag; unchanged `(downstream)` when one does.
  - Computed by walking `child_map` once per node, memoized, so a wide graph never re-walks a downstream branch shared by several nodes.
  - Looks past intervening plain tables/views and chains of `downstream` dynamic tables — only a genuine dead end is flagged.

### Fixed
- **Column autocomplete without an alias now works inside a CTE's own body** ([#23](https://github.com/Y0hannH/dbtforge/issues/23)). Any CTE in the file used to disable the unaliased-completion path everywhere, even inside a CTE that itself reads a single unaliased `ref()`/`source()` — because the final SELECT might read from the CTE rather than the table. The search is now scoped to whichever CTE's body the cursor is actually in; outside of any CTE, a CTE is still a second candidate and completion still refuses, as before.
- **A `catalog.json` missing `nodes` or `sources` could crash the lineage graph** instead of leaving the column count off as usual — an unguarded property access on a key a hand-edited or partial file can omit.

## [0.15.0] - 2026-09-09

### Added
- **A schema `.yml` is checked against the columns the table really has** ([#13](https://github.com/Y0hannH/dbtforge/issues/13)). Two warnings in the Problems panel, on the offending line of the `.yml`:
  - **A documented column the table doesn't have** — a typo, a renamed column, or a description that outlived the model. dbt says nothing about these, and the description silently applies to nothing.
  - **The same column documented twice** — invisible everywhere else, because dbt reads the columns into a mapping keyed by name: the second entry wins and the first description is dropped without a word.
  - Column names are compared case-insensitively, since warehouses report their own case (Snowflake upper, others lower) while a `.yml` is written however the author types.
  - The first check reads `catalog.json` and is therefore silent until `dbt docs generate` has run, and silent on models never built — the manifest is deliberately not used as a fallback, since its `columns` are the very ones the file under inspection declares. The duplicate check needs no catalog: the mistake is inside the file.
  - **`dbtForge.flagUndocumentedColumns`** (off by default) adds the opposite direction: one warning per entity naming the real columns the file leaves out. Off by default because documenting only the columns that need explaining is a legitimate house style, and the other reading turns a 60-column model into 55 warnings.
  - Not included: duplicate output columns in a model's SQL, also asked for on the issue. Nothing about that needs to know your dbt project — it is true of any SQL file — so it belongs to a SQL linter.

- **Lineage nodes show their target lag and their column count** ([#5](https://github.com/Y0hannH/dbtforge/issues/5)). The row above each node's name, which already carried the resource type and the materialization, now also carries what else the project can answer for itself:
  - **`target_lag`**, in parentheses after the materialization: `model · dynamic_table (3 minutes)`. Adapter-specific and shown verbatim, `downstream` included — Snowflake resolves an inherited lag at runtime, dbt records only the word, and walking the DAG to compute the inherited value would be this extension inventing a number no file states.
  - **The column count**, read from `catalog.json`: `model · table · 42 cols`. The manifest is deliberately not used for this — it only holds the columns someone documented in a `.yml`, so counting those would report 4 on a 60-column model.
  - Both are silent when unknown. A project with no dynamic tables, or one that has never run `dbt docs generate`, sees exactly the row it saw before. There is no `0 cols` and no "unknown" placeholder: an absent count means the catalog cannot say, not that the model has no columns.
  - The meta row is ellipsized at the node's width ceiling like the name already was, and now carries the same hover tooltip, so nothing becomes unreadable on a long materialization name.

### Changed
- **The panel holds two named tabs instead of one** ([#24](https://github.com/Y0hannH/dbtforge/issues/24)). The bottom panel used to carry a single **dbt Forge** tab holding both views, so dragging the lineage out gave you a second tab called *dbt Forge* too — two tabs, one name, no way to tell them apart. There are now two: **dbt Forge Preview** and **dbt Forge Lineage**, each holding its own view. Nothing about either view changes, and the `dbtForge.lineageLocation` setting works exactly as before.
  - VS Code remembers panel layout per container, so the Lineage arrives in its default spot the first time after updating, wherever you had dragged the old shared tab.

## [0.14.0] - 2026-09-04

### Added
- **Column autocomplete without an alias, in a model that reads a single table** ([#14](https://github.com/Y0hannH/dbtforge/issues/14)). A style guide that forbids a redundant alias on a one-table query no longer costs you column suggestions: type nothing before the column and the table's columns are offered directly. The rule stays all-or-nothing, because the point is that there is nothing to resolve — the file must hold exactly one `ref()`/`source()` call, written as an unaliased `FROM`/`JOIN`, and no CTEs. Add a second table and the suggestions stop; that is the alias requirement returning, not a gap.
  - Any second `ref()`/`source()` anywhere in the file counts, including a comma join and a call in a subquery — shapes the FROM-clause parser doesn't read. Counting calls rather than parsed tables means an unreadable shape makes the file ambiguous, which is the safe direction.
  - A CTE also stands the feature down, since the final SELECT may read from the CTE rather than from the table.
  - Suggestions are held back where a column isn't what is being typed: inside a `{{ … }}` tag, inside a string or a comment, and directly after `FROM`/`JOIN`.

### Fixed
- **A SQL keyword after an unaliased `ref()` was read as an alias.** `from {{ ref('orders') }}` followed by `where`, `group`, `order`, `limit` or a set operator registered an alias by that name — so `where.` offered the model's columns, and the extension believed an alias existed where the author had written none. Keywords are now excluded from alias detection, which is also what lets the unaliased path above tell "no alias" from "an alias I misread".

## [0.13.0] - 2026-08-20

### Added
- **`Ctrl+Enter` previews the CTE the cursor is in** ([#16](https://github.com/Y0hannH/dbtforge/issues/16)). Put the cursor anywhere inside a CTE and the shortcut previews that CTE; leave it in the final SELECT, above the WITH clause, or in a model with no CTEs, and it previews the whole model as before. It is the keyboard equivalent of the Preview CTE button that was already on each CTE — the point of a shortcut being that you don't have to go and find the button.
  - Only the shortcut and the command palette follow the cursor. Every menu item and CodeLens passes the file it was drawn on, and that is what tells them apart: a button says which scope it means, so **Preview Data** in the title-bar menu or the CodeLens row stays the whole model. The panel header names what actually ran (`model › cte`), so the two are never confused after the fact.
  - A cursor in a nested CTE resolves to the top-level CTE containing it, which is the innermost thing dbt can actually be asked to run. A model whose SQL can't be parsed previews whole rather than guessing.

## [0.12.0] - 2026-08-20

Five issues from the same reporter, and three of them turned out to be things that were simply wrong.

### Added
- **The lineage graph has a scope, and you set it** ([#4](https://github.com/Y0hannH/dbtforge/issues/4)). A toolbar above the graph carries two depth controls — how many hops of parents, how many of children — plus what to leave out. `3+model+1` is now two dropdowns, and *All* in both draws the model's whole DAG in one go. Everything is answered from `manifest.json`'s `parent_map`/`child_map`, so the graph redraws instantly and no `dbt ls` is ever run; deliberately not a selector text field, which would have made the whole control as slow as its slowest case.
  - **Tests** are a checkbox, off by default (see below).
  - **Materializations** are chips: click `ephemeral` to drop every ephemeral node from the graph. A hidden node is not traversed through either, matching what dbt's own `--exclude` does. Excluded chips stay visible and struck through, so an empty graph is never mistaken for a broken one.
  - The model you have open is always drawn, even when a filter would hide it.
- **`{{ doc('...') }}` is resolved against the project** ([#7](https://github.com/Y0hannH/dbtforge/issues/7)) — the half of that issue that needs to know your dbt project.
  - **Autocomplete** inside `{{ doc('` lists the `{% docs %}` blocks the project declares, each with a preview of its markdown read from the manifest. Offered in `.yml` as well as `.sql`, since that is where doc() is actually written.
  - **Go to Definition** on a `doc('x')` lands on the `{% docs x %}` line, not the top of the file — a `.md` usually holds many blocks.
  - **A diagnostic** when a `doc()` doesn't resolve, worded like the existing `ref()`/`source()` ones, and checked in `.yml` and `.sql` alike.
  - **A `docs` snippet** in markdown files, expanding to a full `{% docs %} … {% enddocs %}` block.
  - Doc names collide across packages the way macro names do (not the way model names do), so resolution is explicit: the root project wins, a `doc('package', 'block')` call is matched exactly with no fallback, and your own blocks lead the completion list.
- **The lineage graph can live in the bottom panel** ([#15](https://github.com/Y0hannH/dbtforge/issues/15)). `dbtForge.lineageLocation` switches it between an editor tab (default, unchanged) and a tab in the bottom panel beside Data Preview and Terminal. The graph itself is identical in both — only the frame differs.
  - **Switch Lineage Placement** — a button in the Lineage view's own title bar, which flips the setting and immediately draws the open model. The Lineage view is registered regardless of the setting, so it is possible to find it sitting empty in the panel while lineages keep opening in the editor; its empty state now says which of the two is happening instead of promising a graph that would never arrive.
- **The build actions are in the editor title bar, and on keyboard shortcuts** ([#16](https://github.com/Y0hannH/dbtforge/issues/16)). A single dbt Forge icon in the editor's title bar opens a menu with all eight actions, grouped: preview (Data, Compiled SQL, Lineage), build (Model, Upstream, Downstream, Test), then Compile This File. One icon rather than several, because `editor/title` sorts every extension's contributions into one shared `navigation` group — separate icons get interleaved with whatever else is installed, and there is no way to pin them together. A submenu is the only grouping the API actually offers. The title bar doesn't scroll away, which the CodeLens row at line 1 does on a long model.
  - New shortcuts, all scoped to a dbt model in the editor and the zero-click path: `Ctrl+K B` build, `Ctrl+K U` build upstream, `Ctrl+K D` build downstream, `Ctrl+K T` test, `Ctrl+K L` lineage.

### Fixed
- **Tests are no longer drawn as nodes in the lineage graph** ([#4](https://github.com/Y0hannH/dbtforge/issues/4)). `child_map` lists a model's tests among its children, and nothing filtered on resource type — so a model with six tests rendered as a model with six extra children, and the expand button counted them in its badge. Tests are now hidden by default and the counts only ever promise what a click will actually reveal. The checkbox brings them back.
- **One lineage tab, not one per model** ([#15](https://github.com/Y0hannH/dbtforge/issues/15)). Every Show Lineage created a new webview panel, so looking at three models in a row left three `Lineage: …` tabs behind. The tab is now reused and retargeted.
- **The lineage minimap follows your theme** ([#17](https://github.com/Y0hannH/dbtforge/issues/17)). It was rendering with React Flow's stock light-theme colours, which ignore VS Code entirely — hence a washed-out copy of the graph and a viewport box you could barely find. Node fills now come from the theme (and from the project's own `node_color` where one is declared), the dimming mask is derived from the editor background, and the viewport box is outlined in the focus colour. Colours are re-read when you switch theme.
  - The minimap now only appears once the graph passes 10 nodes. Below that it was a smaller copy of something already fully on screen — which is exactly the state the initial one-hop view is in.

### Changed
- The bottom panel container is now titled **dbt Forge** rather than *dbt Preview*, since it holds both Data Preview and Lineage.

## [0.11.0] - 2026-08-14

The first release driven by user reports: two bugs found in real projects, and the lineage graph starting to say more about what it draws.

### Added
- **Lineage nodes show what they materialize as, and wear the colour the project gave them** ([#5](https://github.com/Y0hannH/dbtforge/issues/5)). The row above a node's name now reads `model · incremental` (or `· view`, `· ephemeral`, `· materialized_view`…), so the graph answers what a node *is* and not only what it is called. Seeds and snapshots keep their single-word label, since their materialization only repeats their resource type.
  - A node's `node_color` — declared in `dbt_project.yml` under `+docs:` or via `config(docs={'node_color': ...})` — paints a stripe down the left edge of its box. It is read from both places dbt records it, and validated before it reaches the webview: a hex code or a CSS colour keyword is used, anything else is ignored and the node keeps its default border. The stripe deliberately isn't the border itself, which already carries the "this is the node you opened" highlight.
  - Both are read straight from `manifest.json`, so they cost no extra dbt run.

### Fixed
- **Lineage nodes no longer collide when model names are long.** Every node was laid out as if it were 170px wide while the box itself grew to fit its text, so a long name overflowed the slot dagre had reserved for it and landed on top of the next rank — over its neighbour's expand button, and often over the neighbour itself ([#3](https://github.com/Y0hannH/dbtforge/issues/3)). Each node is now measured from its own name and that single width drives both the layout and the rendered box, so they can't disagree. Widths are clamped: short names keep the previous 170px floor, and anything past 340px ellipsizes with the full name in the node's tooltip rather than pushing the rest of the graph off-screen.
  - Nodes in the same column are aligned on their left edge instead of on their centres, which is what dagre does by default and what made a column of mixed-width boxes look ragged.
- **`ref()` on a seed or a snapshot resolves like any other ref.** The index only ever held `model` nodes, so `{{ ref('my_seed') }}` was reported in the Problems panel as a model that doesn't exist, Ctrl+click did nothing, and hover showed nothing — even though the seed was right there in the manifest and showed up in the lineage of the model referencing it. Models, seeds and snapshots are now indexed together, matching what dbt itself lets `ref()` target ([#6](https://github.com/Y0hannH/dbtforge/issues/6)).
  - Autocomplete inside `{{ ref('...` suggests seeds and snapshots too, each labelled with its resource type rather than all of them as "model".
  - The diagnostic's wording follows: *No model, seed or snapshot named "x" in the manifest*.
- **Lineage opens on a seed.** A seed's `.csv` is now mapped to its manifest node, so the Lineage action is available on one (CodeLens at the top of the file, or the editor's right-click menu) and the Parents/Children/Tests panel fills in — previously only `.sql` files were matched to a node, which left a seed with no way to be the root of its own graph. Snapshots get the same Lineage action.
- **Find All References works from inside a snapshot's file**, the same whole-file way it already did from a model's.

## [0.10.0] - 2026-08-13

Data preview, the one thing the extension was most often asked for.

### Added
- **Preview Data** — runs `dbt show` through your venv and selected environment, and shows the rows in a **Data Preview tab in the bottom panel**, next to Terminal and Problems. Available from the CodeLens row, the editor's right-click menu, the palette, and `Ctrl+Enter` (`Cmd+Enter` on macOS). Because it goes through `dbt show`, it works on models that have never been materialized and on `ephemeral` ones — though their upstream `ref()`s still have to exist in the warehouse. The run is cancellable, and a second preview supersedes the first rather than racing it.
  - Unlike every other dbt command in the extension, this one does **not** go to the integrated terminal: a preview has to read what dbt printed, so it spawns dbt directly and parses its JSON output. Errors are reported in the panel and the full dbt output goes to the dbt Forge output channel.
  - A preview runs a real query against whichever warehouse your selected target points at.
- **Preview CTE** — a preview action on every CTE in the file, on the line where it is declared. The model is truncated just after the chosen CTE and given a `select * from <cte>`, so an intermediate step can be inspected without commenting out the rest of the query. Earlier CTEs are kept (the chosen one may depend on them) along with anything preceding the `WITH` clause; later ones are dropped, which is safe since a non-recursive CTE can only reference those declared before it.
- **Re-run Data Preview** — refresh button in the Data Preview title bar.

### Added (settings)
- `dbtForge.previewRowLimit` — rows a preview asks dbt for (`dbt show --limit`). Defaults to 100; `-1` fetches every row.

### Fixed
- **Preview works on `SELECT DISTINCT` models on Fabric / SQL Server / Synapse.** `dbt-fabric`'s `get_limit_sql` appends `order by (select null) offset 0 rows fetch first N rows only` to the model's own SQL rather than wrapping it, which SQL Server rejects on a `SELECT DISTINCT` (error 145: ORDER BY items must appear in the select list). Those models are now previewed by carrying the limit ourselves — `select top N * from ( <final select> ) as dbtforge_preview`, with any CTEs left at the top level where T-SQL requires them — and asking dbt for no limit at all. The deviation is entered only for models that would otherwise fail, on those adapters only, since `--inline` doesn't apply the model's config; everything else keeps the ordinary path. When the SQL can't be rewritten with certainty, the preview runs unchanged so dbt reports the real error, rather than sending a query whose row limit isn't guaranteed.

## [0.9.0] - 2026-08-12

### Added
- **Tags view** in the dbt Forge sidebar — lists every tag declared in the project (models, tests, seeds, snapshots and sources), each expandable to the resources carrying it, with inline Build / Build Upstream (`+tag:`) / Build Downstream (`tag:+`) / Test buttons. Tags are read from both a node's top-level `tags` and its `config.tags`, unioned, since manifests don't populate the two identically. Every tag command carries the environment selected in the status bar.
- **Build Tag / Build Tag Upstream / Build Tag Downstream / Test Tag** commands — also available from the palette, where they prompt with a quick pick of the project's tags.

## [0.8.0] - 2026-08-12

Faster feedback loop on files dbt hasn't parsed yet.

### Added
- **Compile This File** command (`dbt compile --select path:<file>`) — compiles only the open model instead of the whole project, so a file that was just created gets into the manifest without waiting on a full `dbt compile`. Available from the editor's right-click menu, the sidebar's title bar, and the panel's welcome view. Works on files dbt doesn't know yet: the selector is derived from the file path, not from the manifest. Like every other dbt invocation, it carries the environment selected in the status bar.
- **Refresh Manifest (dbt parse)** command — regenerates `manifest.json` without compiling any SQL or touching the warehouse, the fastest way to get newly added models recognized.
- **Welcome view on the Parents/Children/Tests panel** — instead of an empty panel, an unindexed `.sql` file now explains why and offers Compile This File / Refresh Manifest inline.

### Fixed
- The Parents/Children/Tests panel and the CodeLens row no longer wait for an editor switch to pick up a manifest reload — they refresh as soon as the index reloads, so a model appears in the panel right after the dbt run that indexed it finishes.

## [0.7.0] - 2026-08-12

### Added
- **Hover documentation** on `ref()`/`source()`/macro calls (and macro definition lines) — shows the model/source/macro's manifest description, and a macro's argument signature when documented.
- **Diagnostics** for `ref()`/`source()` calls that don't resolve against the loaded manifest — surfaced as warnings in the editor and the Problems panel, refreshed on edit, file open/close, and manifest reload. Scoped to `ref()`/`source()` only (unambiguous call syntax); macro calls are excluded to avoid false positives against built-in Jinja functions.

## [0.6.0] - 2026-08-11

### Added
- **Generate Docs** command and title-bar button — runs `dbt docs generate` through your venv and selected environment. `catalog.json` is what column autocomplete reads, and only `dbt docs generate` writes it: neither `compile` nor `build` produces or refreshes it, so until now the extension had no way to produce the one file its column suggestions depend on. The index watches `catalog.json`, so suggestions light up as soon as dbt finishes.

### Changed
- Renamed **Refresh Manifest/Catalog Index** to **Reload Manifest/Catalog from Disk**. It never ran dbt — it re-reads the files dbt produced — and the old name read as "refresh my catalog", which is exactly the confusion the new Generate Docs button resolves.
- README now documents what column autocomplete actually requires: the two independent paths (same-file CTEs need nothing; model/source aliases need `dbt docs generate`), that the alias is mandatory, and that only single-argument `ref()`/`source()` calls are detected.

## [0.5.0] - 2026-08-11

### Added
- **Environment switching.** A status bar item shows which dbt profile/target dbt Forge runs against; clicking it lists the profiles found in your `profiles.yml` (and their targets, when a profile has several). Every dbt command the extension launches — Build Model, Build Folder, Test, Compile, Build Project — then carries the matching `--profile`/`--target`, so a dev branch can point at a different Fabric workspace than main without editing `profiles.yml`.
  - The choice is stored per dbt project in the workspace state, not in settings: it's a per-checkout, per-machine decision and has no business in a committed `.vscode/settings.json`.
  - `profiles.yml` is looked up the way dbt looks it up: the new `dbtForge.profilesDir` setting, then `DBT_PROFILES_DIR`, then the project root, then `~/.dbt`.
  - Switching offers to run `dbt compile`, since the indexed `manifest.json` still describes the previous environment.
  - Nothing is ever written to `profiles.yml`; only command-line flags change.

### Added (settings)
- `dbtForge.profilesDir` — directory holding `profiles.yml`. Empty by default (search where dbt does); when set, it's also passed to dbt as `--profiles-dir`.

## [0.4.1] - 2026-08-11

### Fixed
- **Go to Definition no longer hijacks plain SQL.** dbt ships macros named after SQL functions (`replace`, `length`, `concat`, `left`, `position`, ...), so Ctrl+click on an ordinary `replace(col, 'a', 'b')` jumped into dbt's internals. A macro call is now only recognised inside a Jinja tag (`{{ ... }}` / `{% ... %}`).
- **Definitions in installed packages open the right file.** A package's `original_file_path` is relative to the package root, not the project root, so every macro from `dbt_utils` & co resolved to a path that doesn't exist. Package entities now resolve under `dbt_packages/<package>/`, and navigation falls back to "no result" instead of opening a broken editor when the file isn't in the project (dbt's built-in macros ship with the Python package).
- **Macro name collisions resolve deterministically.** Macro names are not unique across packages (`dbt_utils.star` vs `spark_utils.star`, a project macro shadowing a package one). The root project now wins over any package, a namespaced call (`dbt_utils.star(...)`) resolves to that exact package, and manifest ordering no longer decides.
- **Go to Definition on a macro jumps to its `{% macro %}` line** instead of the top of a file that may define a dozen macros. Same for the declaration entry in Find All References.
- **Find All References no longer drops call sites it can't pin down.** `ref('package', 'model')` and `ref('model', version=2)` are now parsed, and a caller whose call site can't be located on a single line is reported at the file level rather than silently omitted.
- **Cross-package false positives removed** from Find All References: `ref('other_package', 'x')` and `other_package.my_macro()` are no longer reported as call sites for a same-named entity in a different package.

### Changed
- Find All References honours cancellation, reads caller files directly instead of opening a `TextDocument` per file, and reads them in parallel batches — noticeably cheaper on a source with hundreds of children. Generic tests declared in a `schema.yml` are skipped, since they contain no call site to find.
## [0.4.0] - 2026-07-13

### Added
- **Find All References** (`Shift+F12` / right-click) for models, sources, and macros — lists every `ref()`/`source()`/macro call site across the project, resolved from the manifest's dependency graph (no full-project text scan).
- **Go to Definition** for macro calls (`{{ my_macro(...) }}` or namespaced `{{ dbt_utils.my_macro(...) }}`) — jumps straight to the macro's `.sql` file, same as the existing ref()/source() Go to Definition.

## [0.3.0] - 2026-07-10

### Added
- **Build Folder**, **Build Folder Upstream (+folder)**, and **Build Folder Downstream (folder+)** commands, available from the right-click context menu on any folder in the Explorer. Builds every model under that folder (via dbt's `path:` selector) without having to select models one by one.

## [0.2.0] - 2026-07-08

### Added
- **Build Model** command/CodeLens — builds just the currently open model (`dbt build --select model`), without pulling in upstream or downstream dependencies.
- **Compile Project** command/button in the sidebar's view title bar — runs `dbt compile` directly from the Parents/Children/Tests panel, so newly created models get picked up without dropping to a terminal.

### Changed
- Activity bar icon now matches the marketplace hammer/anvil branding instead of the placeholder bar-chart icon.
- `dbtForge.pythonPath`, `projectDir`, `manifestPath`, `catalogPath`, and `compiledDir` settings are now `"scope": "resource"`, so a multi-root workspace with several dbt projects can configure a different value per folder instead of sharing a single value across the whole window.

## [0.1.0] - 2026-07-07

Initial release: ref()/source() autocomplete, snippet expansion, Go to Definition, column autocomplete (aliases + CTEs), Parents/Children/Tests panel, build/test shortcuts, compiled SQL preview, and the interactive lineage graph.
