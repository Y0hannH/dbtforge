import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';

import type { DbtForgeConfig } from '../config';
import type { SearchEntry } from '../search/projectSearch';
import { buildSearchEntries } from '../search/projectSearch';
import type { DbtCatalog, DbtCatalogColumn } from './catalogTypes';
import type { DocIndex, DocRef } from './docIndex';
import { buildDocIndex } from './docIndex';
import type { ManifestEntity } from './entityPaths';
import { isOneNodePerFilePath, PACKAGES_DIR, resolveEntityPath } from './entityPaths';
import { watchFile } from './fileWatcher';
import type { FunctionIndex } from './functionIndex';
import { buildFunctionIndex } from './functionIndex';
import type { DependencyGraph } from './graph';
import { buildDependencyGraph } from './graph';
import type { MacroIndex, MacroRef } from './macroIndex';
import { buildMacroIndex } from './macroIndex';
import type {
  DbtDocNode,
  DbtFunctionNode,
  DbtMacroNode,
  DbtManifest,
  DbtNode,
  DbtSourceNode,
  LineageEntity,
} from './manifestTypes';
import type { ModelRef } from './refIndex';
import {
  buildPackageRefIndex,
  buildRefIndex,
  buildVersionedRefIndex,
  packageKey,
  versionKey,
} from './refIndex';
import type { NodeRunResult } from './runResults';
import { parseRunResults } from './runResults';
import type { StateChange } from './stateComparison';
import { compareToReference } from './stateComparison';
import type { TagRef } from './tags';
import { collectTags } from './tags';

export interface SourceRef {
  uniqueId: string;
  sourceName: string; // first arg to source()
  tableName: string; // second arg to source()
  node: DbtSourceNode;
}

export type { DocRef, MacroRef, ModelRef };

/**
 * Central, per-workspace-folder index over manifest.json / catalog.json.
 * Loads once, then reloads on file change. Every feature provider reads from this
 * instance instead of parsing the JSON itself.
 */
export class DbtProjectIndex implements vscode.Disposable {
  private manifest: DbtManifest | undefined;
  private catalog: DbtCatalog | undefined;
  // The latest result of each node, across invocations: dbt rewrites run_results.json in full on
  // every command, so `dbt run --select a` would otherwise erase everything said about `b`. Each
  // entry keeps the time of the invocation it came from, so what is shown says how old it is.
  private runResults = new Map<string, NodeRunResult>();
  private graph: DependencyGraph | undefined;

  // The manifest state-aware builds compare against, and what that comparison found. Both are
  // empty until a reference folder is set — the feature is off, not failing.
  private stateDir: string;
  private referenceManifest: DbtManifest | undefined;
  private stateChanges = new Map<string, StateChange>();
  private referenceWatcher: vscode.Disposable | undefined;

  // name -> node, for ref() resolution — models, seeds and snapshots alike. See refIndex.
  private refsByName = new Map<string, ModelRef>();
  private refsByVersion = new Map<string, ModelRef>();
  private refsByPackage = new Map<string, ModelRef>();
  // "source_name.table_name" -> node, for source() resolution.
  private sourcesByKey = new Map<string, SourceRef>();
  // Macro names collide across packages, so this one needs real resolution rules — see macroIndex.
  private macros: MacroIndex | undefined;
  // Doc block names collide the same way macros do — see docIndex.
  private docs: DocIndex | undefined;
  // name -> user-defined function, for function() resolution.
  private functions: FunctionIndex | undefined;
  // normalized absolute file path -> unique_id, to map the active editor to a manifest node.
  private uniqueIdByFilePath = new Map<string, string>();
  // Every tag declared in the project, for the Tags view and `--select tag:x` shortcuts.
  private tags: TagRef[] = [];

  private readonly disposables: vscode.Disposable[] = [];
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  private manifestMissingWarned = false;
  private catalogMissingWarned = false;

  constructor(private readonly config: DbtForgeConfig) {
    this.stateDir = config.stateDir;
    this.disposables.push(
      watchFile(this.config.manifestPath, () => this.reloadManifest()),
      watchFile(this.config.catalogPath, () => this.reloadCatalog()),
      watchFile(this.config.runResultsPath, () => this.reloadRunResults()),
    );
  }

  async initialize(): Promise<void> {
    await Promise.all([
      this.reloadManifest(),
      this.reloadCatalog(),
      this.reloadRunResults(),
      this.reloadReference(),
    ]);
  }

  private async reloadManifest(): Promise<void> {
    let parsed: DbtManifest | undefined;
    try {
      parsed = await readJsonIfExists<DbtManifest>(this.config.manifestPath);
    } catch {
      // Most likely a partial read while `dbt` is mid-write (manifest.json is rewritten in
      // full, non-atomically). Keep the last good manifest and let the next debounced
      // file-change event retry, rather than blowing away a working index over a race.
      return;
    }
    if (!parsed) {
      if (!this.manifestMissingWarned) {
        this.manifestMissingWarned = true;
        vscode.window.showWarningMessage(
          `dbt Forge: no manifest.json found at ${this.config.manifestPath}. Run "dbt compile" or "dbt build" to generate it.`,
        );
      }
      this.manifest = undefined;
      this.graph = undefined;
      this.refsByName.clear();
      this.refsByVersion.clear();
      this.refsByPackage.clear();
      this.sourcesByKey.clear();
      this.macros = undefined;
      this.docs = undefined;
      this.functions = undefined;
      this.tags = [];
      this.changeEmitter.fire();
      return;
    }

    this.manifestMissingWarned = false;
    this.manifest = parsed;
    this.graph = buildDependencyGraph(parsed);
    this.indexModelsAndSources(parsed);
    this.recomputeStateChanges();
    this.changeEmitter.fire();
  }

  private async reloadCatalog(): Promise<void> {
    let parsed: DbtCatalog | undefined;
    try {
      parsed = await readJsonIfExists<DbtCatalog>(this.config.catalogPath);
    } catch {
      // Same partial-write race as reloadManifest(): keep the last good catalog and retry
      // on the next file-change event.
      return;
    }
    if (!parsed && !this.catalogMissingWarned) {
      this.catalogMissingWarned = true;
      // Not an error: catalog.json only exists once it has been asked for, and column completion
      // degrading gracefully without it is expected behavior, not a bug. The message names the
      // command rather than a dbt invocation, which differs between dbt 1.x and 2.
      vscode.window.showInformationMessage(
        `dbt Forge: no catalog.json found at ${this.config.catalogPath}. Column autocomplete will be limited until you run "dbt Forge: Generate Docs".`,
      );
    } else if (parsed) {
      this.catalogMissingWarned = false;
    }
    this.catalog = parsed ?? undefined;
    this.changeEmitter.fire();
  }

  /** Points state-aware builds at another reference folder, or at none (empty). */
  async setStateDir(stateDir: string): Promise<void> {
    this.stateDir = stateDir;
    await this.reloadReference();
  }

  getStateDir(): string {
    return this.stateDir;
  }

  /** What differs from the reference for a node, when a reference is set and something does. */
  getStateChange(uniqueId: string): StateChange | undefined {
    return this.stateChanges.get(uniqueId);
  }

  /** How many nodes the comparison found in each state — for telling the user what it found. */
  getStateSummary(): Record<'new' | 'modified' | 'impacted', number> {
    const summary = { new: 0, modified: 0, impacted: 0 };
    for (const change of this.stateChanges.values()) summary[change.kind] += 1;
    return summary;
  }

  /** Whether a reference manifest is loaded — the folder may be set and still hold nothing. */
  hasReferenceManifest(): boolean {
    return this.referenceManifest !== undefined;
  }

  private async reloadReference(): Promise<void> {
    this.referenceWatcher?.dispose();
    this.referenceWatcher = undefined;

    if (!this.stateDir) {
      this.referenceManifest = undefined;
      this.recomputeStateChanges();
      this.changeEmitter.fire();
      return;
    }

    const file = path.join(this.stateDir, 'manifest.json');
    this.referenceWatcher = watchFile(file, () => this.reloadReference());

    try {
      this.referenceManifest = await readJsonIfExists<DbtManifest>(file);
    } catch {
      // Mid-write, like the project's own manifest: keep what was loaded and retry on the next
      // change event.
      return;
    }
    this.recomputeStateChanges();
    this.changeEmitter.fire();
  }

  private recomputeStateChanges(): void {
    this.stateChanges =
      this.manifest && this.referenceManifest
        ? compareToReference(this.manifest, this.referenceManifest)
        : new Map();
  }

  private async reloadRunResults(): Promise<void> {
    let raw: unknown;
    try {
      raw = await readJsonIfExists<unknown>(this.config.runResultsPath);
    } catch {
      // The same partial-write race as the manifest: keep what is known and retry on the next
      // change event.
      return;
    }

    if (raw === undefined) {
      // The file is gone — a `dbt clean`. Whatever was remembered described a run nobody can
      // look at any more.
      if (this.runResults.size === 0) return;
      this.runResults.clear();
      this.changeEmitter.fire();
      return;
    }

    // An invocation that executed nothing (a compile) parses to nothing and leaves what was
    // known as it was.
    const parsed = parseRunResults(raw);
    if (parsed.size === 0) return;
    for (const [uniqueId, result] of parsed) this.runResults.set(uniqueId, result);
    this.changeEmitter.fire();
  }

  private indexModelsAndSources(manifest: DbtManifest): void {
    this.sourcesByKey.clear();
    this.refsByName = buildRefIndex(manifest);
    this.refsByVersion = buildVersionedRefIndex(manifest);
    this.refsByPackage = buildPackageRefIndex(manifest);
    this.macros = buildMacroIndex(manifest);
    this.docs = buildDocIndex(manifest);
    this.functions = buildFunctionIndex(manifest);
    this.uniqueIdByFilePath.clear();
    this.tags = collectTags(manifest);

    for (const node of Object.values(manifest.nodes)) {
      // Only nodes that own their file get a path entry — a seed's .csv does, a schema test
      // sharing a schema.yml doesn't, and mapping that .yml back would hand getNodeByFileUri()
      // an arbitrary one of the tests declared in it.
      if (isOneNodePerFilePath(node.original_file_path)) {
        this.uniqueIdByFilePath.set(
          this.normalizeFilePath(
            resolveEntityPath(this.config.projectDir, manifest.metadata.project_name, node),
          ),
          node.unique_id,
        );
      }
    }

    for (const node of Object.values(manifest.sources ?? {})) {
      const key = sourceKey(node.source_name, node.name);
      this.sourcesByKey.set(key, {
        uniqueId: node.unique_id,
        sourceName: node.source_name,
        tableName: node.name,
        node,
      });
    }
  }

  private normalizeFilePath(relativeOrAbsolute: string): string {
    const abs = path.isAbsolute(relativeOrAbsolute)
      ? relativeOrAbsolute
      : path.join(this.config.projectDir, relativeOrAbsolute);
    // Windows paths are case-insensitive; normalize so lookups from vscode.Uri (which
    // preserves the on-disk casing of the opened file) still match the manifest's casing.
    return path.normalize(abs).toLowerCase();
  }

  /** Resolves the manifest node (model/test/seed/...) backing an open file, if any. */
  getNodeByFileUri(uri: vscode.Uri): DbtNode | undefined {
    const uniqueId = this.uniqueIdByFilePath.get(this.normalizeFilePath(uri.fsPath));
    return uniqueId ? this.manifest?.nodes[uniqueId] : undefined;
  }

  getConfig(): DbtForgeConfig {
    return this.config;
  }

  isManifestLoaded(): boolean {
    return this.manifest !== undefined;
  }

  isCatalogLoaded(): boolean {
    return this.catalog !== undefined;
  }

  /** Everything `ref()` can point at: models, seeds and snapshots. */
  getAllRefTargets(): ModelRef[] {
    return [...this.refsByName.values()];
  }

  /**
   * What the search offers: resources, schemas, macros and columns — see buildSearchEntries.
   * Async because which packages are installed is a question for the disk: `manifest.macros` also
   * lists dbt-core's own macros, which have no file to open.
   */
  async getSearchEntries(): Promise<SearchEntry[]> {
    if (!this.manifest) return [];
    return buildSearchEntries({
      manifest: this.manifest,
      ...(this.catalog ? { catalog: this.catalog } : {}),
      vendoredPackages: await listVendoredPackages(this.config.projectDir),
    });
  }

  getAllSources(): SourceRef[] {
    return [...this.sourcesByKey.values()];
  }

  /** Every tag declared anywhere in the project, alphabetically. */
  getAllTags(): TagRef[] {
    return this.tags;
  }

  /**
   * Every materialization declared on a node, alphabetically — the choices the lineage scope
   * filter offers. Derived on demand rather than indexed: it is read once when a lineage view
   * opens, not on every keystroke like the ref/source maps.
   */
  getAllMaterializations(): string[] {
    const found = new Set<string>();
    for (const node of Object.values(this.manifest?.nodes ?? {})) {
      const materialized = node.config?.materialized;
      if (materialized) found.add(materialized);
    }
    return [...found].sort();
  }

  /**
   * Resolves the argument of a `ref()` — a model, seed or snapshot name. Without a `version` a
   * versioned model resolves to its latest; with one, to exactly that version and no other.
   */
  resolveRef(name: string, version?: string, packageName?: string): ModelRef | undefined {
    if (packageName === undefined) {
      return version === undefined
        ? this.refsByName.get(name)
        : this.refsByVersion.get(versionKey(name, version));
    }
    // A named package is looked up as that package or not at all: falling back to the bare name
    // would answer with a same-named model from a different package.
    return version === undefined
      ? this.refsByPackage.get(packageKey(packageName, name))
      : this.refsByVersion.get(versionKey(name, version, packageName));
  }

  resolveSource(sourceName: string, tableName: string): SourceRef | undefined {
    return this.sourcesByKey.get(sourceKey(sourceName, tableName));
  }

  /** Resolves the argument of a `doc()` — the name of a `{% docs %}` block. */
  resolveDoc(name: string, packageName?: string): DocRef | undefined {
    return this.docs?.resolve(name, packageName);
  }

  /** Every `{% docs %}` block in the project, the root project's first. */
  getAllDocs(): DocRef[] {
    return this.docs?.all() ?? [];
  }

  getDocNode(uniqueId: string): DbtDocNode | undefined {
    return this.manifest?.docs?.[uniqueId];
  }

  /** Resolves the argument of a `function()` — the name of a user-defined function. */
  resolveFunction(name: string): DbtFunctionNode | undefined {
    return this.functions?.resolve(name);
  }

  getAllFunctions(): DbtFunctionNode[] {
    return this.functions?.all() ?? [];
  }

  /**
   * Whether the manifest has a `functions` section at all. Without one, a `function()` that
   * resolves to nothing says nothing about the call: the manifest just can't answer.
   */
  knowsFunctions(): boolean {
    return this.manifest?.functions !== undefined;
  }

  /** `packageName` is the namespace of a `dbt_utils.star(...)`-style call, when there is one. */
  resolveMacro(name: string, packageName?: string): MacroRef | undefined {
    return this.macros?.resolve(name, packageName);
  }

  /**
   * The macro named `name` defined in `uri`, if any. Used when the starting point is a macro's own
   * `{% macro %}` line: the file identifies the package exactly, where a by-name lookup could
   * resolve to a same-named macro from a different package.
   */
  resolveMacroInFile(uri: vscode.Uri, name: string): MacroRef | undefined {
    const target = this.normalizeFilePath(uri.fsPath);
    return this.macros
      ?.findAllByName(name)
      .find((macro) => this.normalizeFilePath(this.getFileUri(macro.node).fsPath) === target);
  }

  getNode(uniqueId: string): DbtNode | undefined {
    return this.manifest?.nodes[uniqueId];
  }

  /**
   * Resolves an id from `parent_map`/`child_map` to whatever it names: a node, a source, an
   * exposure, a user-defined function, or a unit test, semantic model, metric or saved query. getNode() only knows
   * `manifest.nodes`, which is why the lineage used to lose the sources and exposures its own
   * graph edges pointed at.
   */
  getLineageEntity(uniqueId: string): LineageEntity | undefined {
    return (
      this.manifest?.nodes[uniqueId] ??
      this.manifest?.sources?.[uniqueId] ??
      this.manifest?.exposures?.[uniqueId] ??
      this.manifest?.semantic_models?.[uniqueId] ??
      this.manifest?.metrics?.[uniqueId] ??
      this.manifest?.saved_queries?.[uniqueId] ??
      this.manifest?.unit_tests?.[uniqueId] ??
      this.manifest?.functions?.[uniqueId]
    );
  }

  getMacroNode(uniqueId: string): DbtMacroNode | undefined {
    return this.manifest?.macros?.[uniqueId];
  }

  getSourceNode(uniqueId: string): DbtSourceNode | undefined {
    return this.manifest?.sources?.[uniqueId];
  }

  /** Resolves a caller unique_id from getChildren()/getMacroCallers() to its node or macro. */
  getAnyEntity(uniqueId: string): DbtNode | DbtMacroNode | DbtFunctionNode | undefined {
    return (
      this.manifest?.nodes[uniqueId] ??
      this.manifest?.macros?.[uniqueId] ??
      this.manifest?.functions?.[uniqueId]
    );
  }

  getCatalogColumns(uniqueId: string): DbtCatalogColumn[] | undefined {
    const entry = this.catalog?.nodes?.[uniqueId] ?? this.catalog?.sources?.[uniqueId];
    if (!entry) return undefined;
    return Object.values(entry.columns).sort((a, b) => a.index - b.index);
  }

  /** What the last invocation that executed this node said about it, if one ever did. */
  getRunResult(uniqueId: string): NodeRunResult | undefined {
    return this.runResults.get(uniqueId);
  }

  getAllRunResults(): ReadonlyMap<string, NodeRunResult> {
    return this.runResults;
  }

  getGraph(): DependencyGraph | undefined {
    return this.graph;
  }

  /**
   * Absolute file URI for a model/source/macro node. Package-aware: an entity from an installed
   * package resolves under dbt_packages/, since its original_file_path is relative to the package
   * root. The file is not guaranteed to exist (dbt-core's built-in macros ship with the Python
   * package) — use getExistingFileUri() before navigating to it.
   */
  getFileUri(node: ManifestEntity): vscode.Uri {
    return vscode.Uri.file(
      resolveEntityPath(this.config.projectDir, this.manifest?.metadata.project_name ?? '', node),
    );
  }

  /**
   * getFileUri(), but undefined when the file isn't on disk — the case for dbt-core's built-in
   * macros (installed with the Python package, not vendored under dbt_packages/). Navigation
   * features use this so they degrade to "no result" instead of opening a nonexistent file.
   */
  async getExistingFileUri(node: ManifestEntity): Promise<vscode.Uri | undefined> {
    const uri = this.getFileUri(node);
    try {
      await fs.access(uri.fsPath);
      return uri;
    } catch {
      return undefined;
    }
  }

  dispose(): void {
    this.referenceWatcher?.dispose();
    this.changeEmitter.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

function sourceKey(sourceName: string, tableName: string): string {
  return `${sourceName}.${tableName}`;
}

/** The packages installed under `dbt_packages/`, by folder name — which is the package's name. */
async function listVendoredPackages(projectDir: string): Promise<Set<string>> {
  try {
    const entries = await fs.readdir(path.join(projectDir, PACKAGES_DIR), { withFileTypes: true });
    return new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
  } catch {
    // No `dbt deps` yet, or a project that installs elsewhere: nothing is vendored as far as the
    // search can tell, so only the project's own macros are offered.
    return new Set();
  }
}

async function readJsonIfExists<T>(absolutePath: string): Promise<T | undefined> {
  try {
    const raw = await fs.readFile(absolutePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (err: any) {
    if (err?.code === 'ENOENT') return undefined;
    throw err;
  }
}
