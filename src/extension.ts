import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import {
  COMPILED_SQL_SCHEME,
  compiledSqlContentProvider,
  previewCompiledSql,
} from './commands/compiledSqlPreview';
import {
  disposeLineagePanel,
  followActiveEditor,
  showLineage,
  showLineageInEditor,
} from './commands/lineageFlow';
import {
  disposeSharedTerminal,
  handleTerminalClosed,
  runDbtCommand,
} from './commands/runDbtCommand';
import { searchProject } from './commands/search';
import { selectProfile } from './commands/selectProfile';
import type { DbtForgeConfig } from './config';
import { resolveConfig } from './config';
import { buildCatalogArgs, parseDbtMajorVersion } from './dbt/docsCommand';
import { resolveDbtExecutable } from './dbt/executable';
import { DbtLsError, runDbtLs } from './dbt/lsRunner';
import { execDbt } from './dbt/showRunner';
import { buildDeferredArgs, buildModifiedArgs, resolveStateDir } from './dbt/stateArgs';
import { DbtProjectIndex } from './index/dbtProjectIndex';
import type { DbtNode } from './index/manifestTypes';
import { nodeSelector } from './index/modelVersions';
import { isReferenceable } from './index/refIndex';
import { toggleLineageLocation } from './lineage/lineagePlacement';
import type { SelectionRunner } from './lineage/lineageSession';
import { LineageViewProvider } from './lineage/lineageViewProvider';
import { PreviewController } from './preview/previewController';
import { PreviewViewProvider } from './preview/previewViewProvider';
import { ProfileStore } from './profiles/profileStore';
import { BuildCodeLensProvider } from './providers/buildCodeLens';
import { ColumnCompletionProvider } from './providers/columnCompletion';
import { RefSourceDefinitionProvider } from './providers/definitionProvider';
import { DbtDiagnosticsController } from './providers/diagnostics';
import { DocBlockSnippetProvider } from './providers/docBlockSnippet';
import { DocCompletionProvider } from './providers/docCompletion';
import { DocDefinitionProvider } from './providers/docDefinitionProvider';
import { DbtHoverProvider } from './providers/hoverProvider';
import { JinjaSnippetCompletionProvider } from './providers/jinjaSnippetCompletion';
import { ProfileStatusBar } from './providers/profileStatusBar';
import { DbtReferenceProvider } from './providers/referenceProvider';
import { RefSourceCompletionProvider } from './providers/refSourceCompletion';
import { RelativesTreeProvider } from './providers/relativesTreeView';
import { RuntimesTreeProvider } from './providers/runtimesTreeView';
import { SchemaQuickFixProvider } from './providers/schemaQuickFixes';
import { StarExpansionProvider } from './providers/starExpansionAction';
import type { TagItem } from './providers/tagsTreeView';
import { TagsTreeProvider } from './providers/tagsTreeView';
import { TestResultDiagnostics } from './providers/testResultDiagnostics';
import { cteNameAtOffset } from './sql/ctePreview';
import { savedReferenceDir, StateFolderStore } from './state/stateFolderStore';

// One DbtProjectIndex per workspace folder that actually contains a dbt project.
const indexes = new Map<string, DbtProjectIndex>();

// dbt models are plain .sql files with embedded Jinja — we don't require a dedicated
// language id, just scope providers to .sql files inside a workspace folder that has an index.
const DBT_SQL_SELECTOR: vscode.DocumentSelector = { scheme: 'file', pattern: '**/*.sql' };

// Seeds are .csv, and the only editor feature that applies to one is its lineage — the CodeLens
// provider returns nothing for a .csv that isn't a seed in the manifest.
const DBT_NODE_SELECTOR: vscode.DocumentSelector = [
  { scheme: 'file', pattern: '**/*.sql' },
  { scheme: 'file', pattern: '**/*.csv' },
];

// doc() is written in schema .yml descriptions far more than in SQL, so the doc block features
// are scoped to both rather than to models only. The blocks themselves are declared in .md.
const DBT_DOC_SELECTOR: vscode.DocumentSelector = [
  { scheme: 'file', pattern: '**/*.sql' },
  { scheme: 'file', pattern: '**/*.yml' },
  { scheme: 'file', pattern: '**/*.yaml' },
];

// Quick fixes for a schema file's columns, so .yml only.
const DBT_YAML_SELECTOR: vscode.DocumentSelector = [
  { scheme: 'file', pattern: '**/*.yml' },
  { scheme: 'file', pattern: '**/*.yaml' },
];

const DBT_MARKDOWN_SELECTOR: vscode.DocumentSelector = { scheme: 'file', pattern: '**/*.md' };

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('dbt Forge');
  context.subscriptions.push(output);

  stateFolders = new StateFolderStore(context.workspaceState);
  extensionContext = context;

  const diagnostics = new DbtDiagnosticsController(getIndexForResource);
  context.subscriptions.push(diagnostics);

  const testResults = new TestResultDiagnostics();
  context.subscriptions.push(testResults);

  const relativesTree = new RelativesTreeProvider(getIndexForResource);
  const tagsTree = new TagsTreeProvider(getActiveIndex);
  const runtimesTree = new RuntimesTreeProvider(getActiveIndex);
  const codeLensProvider = new BuildCodeLensProvider(getIndexForResource);

  // A manifest reload can turn an unknown file into a known model (typically right after
  // "Compile This File" on a freshly created one). Every view derived from the index has to
  // be re-driven from that event, not just from the active-editor change — otherwise the
  // panel stays empty until the user switches tabs and comes back.
  const onIndexChanged = (): void => {
    diagnostics.revalidateOpenDocuments();
    codeLensProvider.refresh();
    refreshActiveEditorViews(relativesTree);
    tagsTree.refresh();
    runtimesTree.refresh();
    // Cheap when nothing failed, and the one place that hears of a finished run.
    for (const index of indexes.values()) void testResults.update(index);
  };

  await setupWorkspaceFolders(context, output, onIndexChanged);

  // The only setting worth watching here: it decides what the .yml column diagnostics say, and a
  // user who turns it on is looking at the file while doing so. Everything else in dbtForge.* is
  // read at call time or would need a re-index, which is a window reload's job, not a listener's.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('dbtForge.flagUndocumentedColumns')) {
        diagnostics.revalidateOpenDocuments();
      }
    }),
  );

  const profileStore = new ProfileStore(context.workspaceState);
  const profileStatusBar = new ProfileStatusBar(profileStore, activeProjectConfig);
  context.subscriptions.push(profileStore, profileStatusBar);

  // The lineage can be hosted in an editor tab or in the bottom panel (dbtForge.lineageLocation).
  // The view is registered either way: registration only declares where it *could* render, and a
  // user flipping the setting shouldn't have to reload the window for the panel to exist.
  const lineageView = new LineageViewProvider(context.extensionUri);
  // What the larger view's selector field runs. dbt's own words go to the output channel; the view
  // gets the short message, as with the data preview.
  const runLineageSelection: SelectionRunner = async (index, select, exclude, signal) => {
    const config = index.getConfig();
    try {
      return await runDbtLs({
        dbtPath: config.dbtPath,
        pythonPath: config.pythonPath,
        projectDir: config.projectDir,
        profilesDir: config.profilesDir,
        profileArgs: profileStore.toCliArgs(config.projectDir),
        select,
        exclude,
        signal,
        log: (text) => output.appendLine(`dbt Forge: ${text}`),
      });
    } catch (error) {
      if (error instanceof DbtLsError && error.details) {
        output.appendLine(`dbt Forge: dbt ls failed:\n${error.details}`);
      }
      throw error;
    }
  };
  context.subscriptions.push(
    lineageView,
    lineageView.onDidRequestFullView((session) => showLineageInEditor(context, session)),
    vscode.window.registerWebviewViewProvider(LineageViewProvider.viewType, lineageView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  const previewView = new PreviewViewProvider();
  const previewController = new PreviewController(previewView, profileStore, output);
  context.subscriptions.push(
    previewView,
    previewController,
    previewView.onDidRequestCancel(() => previewController.cancel()),
    // Retaining the context keeps a result (and its scroll position) alive while the user switches
    // to the Terminal tab and back — the panel is shared real estate, so that happens constantly.
    vscode.window.registerWebviewViewProvider(PreviewViewProvider.viewType, previewView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      disposeAllIndexes();
      testResults.clear();
      await setupWorkspaceFolders(context, output, onIndexChanged);
      onIndexChanged();
      profileStatusBar.refresh();
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => diagnostics.validate(doc)),
    vscode.workspace.onDidChangeTextDocument((e) => diagnostics.validateDebounced(e.document)),
    vscode.workspace.onDidCloseTextDocument((doc) => diagnostics.clear(doc.uri)),
  );
  for (const doc of vscode.workspace.textDocuments) diagnostics.validate(doc);

  // Every dbt invocation carries the project's selected environment, so a build launched from a
  // CodeLens can't quietly run against a different workspace than the status bar advertises.
  const runDbt = (index: DbtProjectIndex, args: string[]): void => {
    const config = index.getConfig();
    runDbtCommand(config, [...args, ...profileStore.toCliArgs(config.projectDir)]);
  };

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('dbtForge.relatives', relativesTree),
    vscode.window.registerTreeDataProvider('dbtForge.tags', tagsTree),
    vscode.window.registerTreeDataProvider('dbtForge.runtimes', runtimesTree),
    vscode.window.onDidChangeActiveTextEditor(() => {
      refreshActiveEditorViews(relativesTree);
      // Which project the tags view describes follows the active editor in a multi-root
      // workspace, so it has to re-read on editor change too, not just on manifest reload.
      tagsTree.refresh();
      runtimesTree.refresh();
      followLineage(context, lineageView, runLineageSelection);
    }),
    // The Columns section falls back to the open file's final SELECT, and points into it: both
    // go stale as the file is edited, so a save re-reads them.
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (document === vscode.window.activeTextEditor?.document) {
        relativesTree.refresh(vscode.window.activeTextEditor);
      }
    }),
  );
  refreshActiveEditorViews(relativesTree);

  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      DBT_SQL_SELECTOR,
      new RefSourceCompletionProvider(getIndexForResource),
      "'",
      '"',
      ',',
    ),
    vscode.languages.registerCompletionItemProvider(
      DBT_SQL_SELECTOR,
      new ColumnCompletionProvider(getIndexForResource),
      '.',
    ),
    vscode.languages.registerCompletionItemProvider(
      DBT_SQL_SELECTOR,
      new JinjaSnippetCompletionProvider(),
    ),
    vscode.languages.registerCompletionItemProvider(
      DBT_DOC_SELECTOR,
      new DocCompletionProvider(getIndexForResource),
      "'",
      '"',
    ),
    vscode.languages.registerCompletionItemProvider(
      DBT_MARKDOWN_SELECTOR,
      new DocBlockSnippetProvider(),
    ),
    vscode.languages.registerDefinitionProvider(
      DBT_DOC_SELECTOR,
      new DocDefinitionProvider(getIndexForResource),
    ),
    vscode.languages.registerDefinitionProvider(
      DBT_SQL_SELECTOR,
      new RefSourceDefinitionProvider(getIndexForResource),
    ),
    vscode.languages.registerReferenceProvider(
      DBT_SQL_SELECTOR,
      new DbtReferenceProvider(getIndexForResource),
    ),
    vscode.languages.registerHoverProvider(
      DBT_SQL_SELECTOR,
      new DbtHoverProvider(getIndexForResource),
    ),
    vscode.languages.registerCodeLensProvider(DBT_NODE_SELECTOR, codeLensProvider),
    vscode.languages.registerCodeActionsProvider(
      DBT_YAML_SELECTOR,
      new SchemaQuickFixProvider(getIndexForResource),
      SchemaQuickFixProvider.metadata,
    ),
    vscode.languages.registerCodeActionsProvider(
      DBT_SQL_SELECTOR,
      new StarExpansionProvider(getIndexForResource),
      StarExpansionProvider.metadata,
    ),
    vscode.workspace.registerTextDocumentContentProvider(
      COMPILED_SQL_SCHEME,
      compiledSqlContentProvider,
    ),
  );

  context.subscriptions.push(
    // Still `searchModels` as an id: it searches more than models now, but a keybinding someone
    // wrote against it should keep working.
    vscode.commands.registerCommand('dbtForge.searchModels', async () => {
      const index = await resolveAnyIndex();
      if (index) await searchProject(index);
    }),
    vscode.commands.registerCommand('dbtForge.refreshIndex', async () => {
      for (const index of indexes.values()) {
        await index.initialize();
      }
      onIndexChanged();
      vscode.window.showInformationMessage('dbt Forge: index refreshed.');
    }),
    vscode.commands.registerCommand('dbtForge.buildModel', (uri?: vscode.Uri) =>
      withModelNode(uri, (index, node) => runDbt(index, ['build', '--select', nodeSelector(node)])),
    ),
    vscode.commands.registerCommand('dbtForge.buildUpstream', (uri?: vscode.Uri) =>
      withModelNode(uri, (index, node) =>
        runDbt(index, ['build', '--select', `+${nodeSelector(node)}`]),
      ),
    ),
    vscode.commands.registerCommand('dbtForge.buildDownstream', (uri?: vscode.Uri) =>
      withModelNode(uri, (index, node) =>
        runDbt(index, ['build', '--select', `${nodeSelector(node)}+`]),
      ),
    ),
    vscode.commands.registerCommand('dbtForge.testModel', (uri?: vscode.Uri) =>
      withModelNode(uri, (index, node) => runDbt(index, ['test', '--select', nodeSelector(node)])),
    ),
    vscode.commands.registerCommand('dbtForge.previewCompiledSql', (uri?: vscode.Uri) =>
      withModelNode(uri, (index, node) => previewCompiledSql(index.getConfig(), node)),
    ),
    vscode.commands.registerCommand('dbtForge.showLineage', (uri?: vscode.Uri) =>
      withRefTargetNode(uri, (index, node) =>
        showLineage(context, index, node.unique_id, lineageView, runLineageSelection),
      ),
    ),
    vscode.commands.registerCommand('dbtForge.previewData', (uri?: vscode.Uri) => {
      // Called with no file, this is the keyboard shortcut or the palette — the two entry points
      // that have a cursor, and no way to say which part of the model they mean. So the cursor
      // says it. Every menu item and CodeLens passes the file it was drawn on, and the one at the
      // top of the file means the whole model, so those keep previewing the whole model.
      const cteName = uri ? undefined : cteUnderCursor();
      withModelNode(
        uri,
        (index, node) =>
          void (cteName
            ? previewController.previewCte(index, node, cteName)
            : previewController.previewModel(index, node)),
      );
    }),
    vscode.commands.registerCommand('dbtForge.previewCte', (uri: vscode.Uri, cteName: string) =>
      withModelNode(uri, (index, node) => void previewController.previewCte(index, node, cteName)),
    ),
    vscode.commands.registerCommand('dbtForge.rerunPreview', () => previewController.rerun()),
    vscode.commands.registerCommand('dbtForge.setReferenceState', async () => {
      const index = await resolveAnyIndex();
      if (index) await chooseReferenceFolder(index);
    }),
    vscode.commands.registerCommand('dbtForge.useCurrentAsReference', async () => {
      const index = await resolveAnyIndex();
      if (index) await useCurrentManifestAsReference(context, index);
    }),
    vscode.commands.registerCommand('dbtForge.clearReferenceState', async () => {
      const index = await resolveAnyIndex();
      if (!index) return;
      const projectDir = index.getConfig().projectDir;
      await stateFolders?.set(projectDir, undefined);
      // Back to whatever the setting says, which may be nothing.
      const setting = vscode.workspace
        .getConfiguration('dbtForge', vscode.Uri.file(projectDir))
        .get<string>('stateDir', '');
      await index.setStateDir(resolveStateDir(projectDir, setting));
      vscode.window.showInformationMessage('dbt Forge: reference manifest cleared.');
    }),
    vscode.commands.registerCommand('dbtForge.buildModified', async () => {
      const index = await resolveAnyIndex();
      if (!index) return;
      const stateDir = await ensureReferenceFolder(index);
      if (stateDir) runDbt(index, buildModifiedArgs(stateDir));
    }),
    vscode.commands.registerCommand('dbtForge.buildDeferred', (uri?: vscode.Uri) =>
      withModelNode(uri, async (index, node) => {
        const stateDir = await ensureReferenceFolder(index);
        if (stateDir) runDbt(index, buildDeferredArgs(nodeSelector(node), stateDir));
      }),
    ),
    vscode.commands.registerCommand('dbtForge.buildProject', async () => {
      const index = await resolveAnyIndex();
      if (!index) return;
      runDbt(index, ['build']);
    }),
    vscode.commands.registerCommand('dbtForge.buildFolder', (uri?: vscode.Uri) =>
      withProjectFolder(uri, (index, selectorPath) =>
        runDbt(index, ['build', '--select', `path:${selectorPath}`]),
      ),
    ),
    vscode.commands.registerCommand('dbtForge.buildFolderUpstream', (uri?: vscode.Uri) =>
      withProjectFolder(uri, (index, selectorPath) =>
        runDbt(index, ['build', '--select', `+path:${selectorPath}`]),
      ),
    ),
    vscode.commands.registerCommand('dbtForge.buildFolderDownstream', (uri?: vscode.Uri) =>
      withProjectFolder(uri, (index, selectorPath) =>
        runDbt(index, ['build', '--select', `path:${selectorPath}+`]),
      ),
    ),
    vscode.commands.registerCommand('dbtForge.compileProject', async () => {
      const index = await resolveAnyIndex();
      if (!index) return;
      runDbt(index, ['compile']);
    }),
    // catalog.json is what column autocomplete reads, and compile/build don't write it on dbt 1.x —
    // without this command the extension had no way to produce the one file its column
    // suggestions depend on. dbt 2 runs `docs generate` without writing it, so the command is
    // picked from the installed major version (issue #78). No explicit reload afterwards: the
    // index watches catalog.json and picks the new one up on its own.
    vscode.commands.registerCommand('dbtForge.generateDocs', async () => {
      const index = await resolveAnyIndex();
      if (!index) return;
      const config = index.getConfig();
      // An unresolved dbt is not reported here: runDbt() below says so.
      const resolved = resolveDbtExecutable(config);
      let major: number | undefined;
      if (resolved.ok) {
        const result = await execDbt(resolved.executable, ['--version'], {
          cwd: config.projectDir,
          timeoutMs: 30_000,
        });
        major = parseDbtMajorVersion(`${result.stdout}\n${result.stderr}`);
      }
      runDbt(index, buildCatalogArgs(major));
    }),
    vscode.commands.registerCommand('dbtForge.selectProfile', async () => {
      const index = await resolveAnyIndex();
      if (!index) return;
      if (!(await selectProfile(index.getConfig(), profileStore))) return;

      // The manifest on disk was compiled against the previous environment, so everything read
      // from it (lineage, columns, compiled SQL) is stale until dbt runs again.
      const action = await vscode.window.showInformationMessage(
        `dbt Forge: dbt commands now run with ${describeSelection(profileStore, index)}. ` +
          'The indexed manifest still reflects the previous environment.',
        'Compile project',
      );
      if (action) runDbt(index, ['compile']);
    }),
    vscode.commands.registerCommand('dbtForge.compileFile', (uri?: vscode.Uri) =>
      withSqlFileSelector(uri, (index, selectorPath) =>
        runDbt(index, ['compile', '--select', `path:${selectorPath}`]),
      ),
    ),
    vscode.commands.registerCommand('dbtForge.parseProject', async () => {
      const index = await resolveAnyIndex();
      if (!index) return;
      runDbt(index, ['parse']);
    }),
    vscode.commands.registerCommand('dbtForge.buildTag', (item?: TagItem) =>
      withTag(item, (index, tag) => runDbt(index, ['build', '--select', `tag:${tag}`])),
    ),
    vscode.commands.registerCommand('dbtForge.buildTagUpstream', (item?: TagItem) =>
      withTag(item, (index, tag) => runDbt(index, ['build', '--select', `+tag:${tag}`])),
    ),
    vscode.commands.registerCommand('dbtForge.buildTagDownstream', (item?: TagItem) =>
      withTag(item, (index, tag) => runDbt(index, ['build', '--select', `tag:${tag}+`])),
    ),
    vscode.commands.registerCommand('dbtForge.testTag', (item?: TagItem) =>
      withTag(item, (index, tag) => runDbt(index, ['test', '--select', `tag:${tag}`])),
    ),
    vscode.commands.registerCommand('dbtForge.refreshTags', () => tagsTree.refresh()),
    // Flipping the setting is only half the job: the button lives in an empty Lineage view, so it
    // has to leave a graph behind rather than the same empty view with different placeholder text.
    vscode.commands.registerCommand('dbtForge.toggleLineageLocation', async () => {
      const location = await toggleLineageLocation();
      if (location === 'editor') {
        vscode.window.showInformationMessage('dbt Forge: lineage now opens in an editor tab.');
        return;
      }

      const uri = vscode.window.activeTextEditor?.document.uri;
      const index = uri ? getIndexForResource(uri) : undefined;
      const node = index?.getNodeByFileUri(uri!);
      if (index && node && isReferenceable(node)) {
        showLineage(context, index, node.unique_id, lineageView, runLineageSelection);
        return;
      }
      vscode.window.showInformationMessage(
        'dbt Forge: lineage now opens in the bottom panel. Run Show Lineage on a model to draw one.',
      );
    }),
  );

  context.subscriptions.push(
    vscode.window.onDidCloseTerminal(handleTerminalClosed),
    { dispose: disposeSharedTerminal },
    { dispose: disposeAllIndexes },
  );
}

/** Resolves the dbt model backing `uri` (or the active editor if omitted) and runs `action`. */
function withModelNode(
  uri: vscode.Uri | undefined,
  action: (index: DbtProjectIndex, node: DbtNode) => void,
): void {
  withNode(
    uri,
    (node) => node.resource_type === 'model',
    'this file is not a known dbt model.',
    action,
  );
}

/**
 * Same, but for the actions that make sense on anything `ref()` can point at. Lineage is the
 * case in point: a seed is a real node in the graph, so opening the lineage *of* one has to work
 * the same way opening it from the model downstream of it does.
 */
function withRefTargetNode(
  uri: vscode.Uri | undefined,
  action: (index: DbtProjectIndex, node: DbtNode) => void,
): void {
  withNode(uri, isReferenceable, 'this file is not a known dbt model, seed or snapshot.', action);
}

/**
 * The CTE the cursor sits in, or undefined when it is anywhere else — in the final SELECT, above
 * the WITH clause, or in a model with no CTEs at all. Undefined is the ordinary case, and means
 * the whole model.
 *
 * The editor's buffer is read rather than the file on disk, so the answer matches what the user
 * has in front of them. The preview itself still runs from the saved file, as it always has: a CTE
 * that only exists in unsaved text fails to build, with the message that already says to save.
 */
function cteUnderCursor(): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return undefined;

  const offset = editor.document.offsetAt(editor.selection.active);
  return cteNameAtOffset(editor.document.getText(), offset);
}

/**
 * Keeps an already-open lineage on the file in front of the user (dbtForge.lineageFollowsEditor).
 * Only retargets: it never opens a lineage, and files that aren't a node (a yml, a CSV that isn't
 * a seed, focus moving to a webview) leave the graph where it was.
 */
function followLineage(
  context: vscode.ExtensionContext,
  lineageView: LineageViewProvider,
  runSelection: SelectionRunner,
): void {
  const uri = vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== 'file') return;
  if (
    !vscode.workspace.getConfiguration('dbtForge', uri).get<boolean>('lineageFollowsEditor', true)
  )
    return;

  const index = getIndexForResource(uri);
  const node = index?.getNodeByFileUri(uri);
  if (!index || !node || !isReferenceable(node)) return;

  followActiveEditor(context, index, node.unique_id, lineageView, runSelection);
}

function withNode(
  uri: vscode.Uri | undefined,
  accepts: (node: DbtNode) => boolean,
  rejectionMessage: string,
  action: (index: DbtProjectIndex, node: DbtNode) => void,
): void {
  const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (!targetUri) {
    vscode.window.showWarningMessage('dbt Forge: no active file.');
    return;
  }

  const index = getIndexForResource(targetUri);
  const node = index?.getNodeByFileUri(targetUri);
  if (!index || !node || !accepts(node)) {
    vscode.window.showWarningMessage(`dbt Forge: ${rejectionMessage}`);
    return;
  }

  action(index, node);
}

/**
 * Resolves the dbt project a right-clicked explorer folder belongs to, and the `path:`
 * selector (relative to the project root, forward-slashed for dbt's selector matching)
 * that scopes a build to every model under that folder.
 */
function withProjectFolder(
  uri: vscode.Uri | undefined,
  action: (index: DbtProjectIndex, selectorPath: string) => void,
): void {
  if (!uri) {
    vscode.window.showWarningMessage('dbt Forge: no folder selected.');
    return;
  }

  const index = getIndexForResource(uri);
  if (!index) {
    vscode.window.showWarningMessage(
      'dbt Forge: this folder is not part of an indexed dbt project.',
    );
    return;
  }

  const selectorPath = toSelectorPath(index, uri);
  if (!selectorPath) {
    vscode.window.showWarningMessage('dbt Forge: this folder is outside the dbt project.');
    return;
  }

  action(index, selectorPath);
}

/**
 * Same `path:` selector resolution as withProjectFolder(), but for a single .sql file — and,
 * unlike withModelNode(), deliberately *without* requiring the file to exist in the manifest.
 * That's the point of "Compile This File": a model that was just created or renamed isn't
 * indexed yet, so a selector has to be derivable from the file path alone (`path:` also avoids
 * guessing the model name from the filename).
 */
function withSqlFileSelector(
  uri: vscode.Uri | undefined,
  action: (index: DbtProjectIndex, selectorPath: string) => void,
): void {
  const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (!targetUri || !isDbtSqlFile(targetUri)) {
    vscode.window.showWarningMessage('dbt Forge: no active SQL file.');
    return;
  }

  const index = getIndexForResource(targetUri);
  if (!index) {
    vscode.window.showWarningMessage('dbt Forge: this file is not part of an indexed dbt project.');
    return;
  }

  const selectorPath = toSelectorPath(index, targetUri);
  if (!selectorPath) {
    vscode.window.showWarningMessage('dbt Forge: this file is outside the dbt project.');
    return;
  }

  action(index, selectorPath);
}

/**
 * Resolves the tag to act on. Clicking an inline button in the Tags view passes the TagItem
 * (which already knows its project); invoking the same command from the palette passes
 * nothing, so the tag is picked from a quick pick instead.
 */
async function withTag(
  item: TagItem | undefined,
  action: (index: DbtProjectIndex, tag: string) => void,
): Promise<void> {
  if (item) {
    action(item.index, item.tag);
    return;
  }

  const index = await resolveAnyIndex();
  if (!index) return;

  const tags = index.getAllTags();
  if (tags.length === 0) {
    vscode.window.showWarningMessage(
      'dbt Forge: no tags declared in this project (or the manifest predates them — try Compile Project).',
    );
    return;
  }

  const picked = await vscode.window.showQuickPick(
    tags.map((t) => ({
      label: t.tag,
      description: `${t.modelCount} model${t.modelCount === 1 ? '' : 's'}`,
      tag: t.tag,
    })),
    { placeHolder: 'Select a tag' },
  );
  if (picked) action(index, picked.tag);
}

/** Project-relative, forward-slashed path for dbt's `path:` selector; undefined if outside. */
function toSelectorPath(index: DbtProjectIndex, uri: vscode.Uri): string | undefined {
  const relativePath = path.relative(index.getConfig().projectDir, uri.fsPath);
  if (!relativePath || relativePath.startsWith('..')) return undefined;
  return relativePath.split(path.sep).join('/');
}

function isDbtSqlFile(uri: vscode.Uri): boolean {
  return uri.scheme === 'file' && uri.fsPath.toLowerCase().endsWith('.sql');
}

/**
 * Re-drives everything keyed off "which file is in front of the user": the relatives panel,
 * and the `dbtForge.activeFileCompilable` context key that decides which welcome view the
 * panel shows when it's empty (offer to compile this file vs. "open a model").
 *
 * `dbtForge.activeFileIsSeed` is separate because a seed's .csv is a node in the graph without
 * being SQL to compile: it must not turn the build/preview items of the title-bar menu on, only
 * the one action that applies to it, Show Lineage.
 */
function refreshActiveEditorViews(relativesTree: RelativesTreeProvider): void {
  const editor = vscode.window.activeTextEditor;
  relativesTree.refresh(editor);

  const uri = editor?.document.uri;
  const index = uri ? getIndexForResource(uri) : undefined;
  const compilable = uri !== undefined && isDbtSqlFile(uri) && index !== undefined;
  const isSeed = uri !== undefined && index?.getNodeByFileUri(uri)?.resource_type === 'seed';
  void vscode.commands.executeCommand('setContext', 'dbtForge.activeFileCompilable', compilable);
  void vscode.commands.executeCommand('setContext', 'dbtForge.activeFileIsSeed', isSeed);
}

/**
 * Resolves which dbt project to run a project-wide command against, since (unlike the
 * per-model commands) there's no file to derive it from. Prefers the active editor's
 * project; falls back to the only indexed project if there's just one; prompts if there
 * are several (e.g. a Fabric workspace with multiple dbt projects).
 */
async function resolveAnyIndex(): Promise<DbtProjectIndex | undefined> {
  const active = vscode.window.activeTextEditor;
  if (active) {
    const index = getIndexForResource(active.document.uri);
    if (index) return index;
  }

  const all = [...indexes.values()];
  if (all.length === 0) {
    vscode.window.showWarningMessage('dbt Forge: no dbt project detected in this workspace.');
    return undefined;
  }
  if (all.length === 1) return all[0];

  const picked = await vscode.window.showQuickPick(
    all.map((index) => ({ label: index.getConfig().projectDir, index })),
    { placeHolder: 'Select a dbt project' },
  );
  return picked?.index;
}

/**
 * Asks for the reference folder, remembers it for this project, and says what the comparison
 * found against it — so the user sees at once whether the folder they picked is the right one.
 */
async function chooseReferenceFolder(index: DbtProjectIndex): Promise<boolean> {
  const projectDir = index.getConfig().projectDir;
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    defaultUri: vscode.Uri.file(index.getStateDir() || projectDir),
    openLabel: 'Use as reference',
    title: 'Folder holding the reference manifest.json (a build of main, or a CI artefact)',
  });
  const folder = picked?.[0]?.fsPath;
  if (!folder) return false;

  await stateFolders?.set(projectDir, folder);
  await index.setStateDir(folder);

  if (!index.hasReferenceManifest()) {
    vscode.window.showWarningMessage(
      `dbt Forge: no manifest.json in ${folder}. Pick the folder that holds it — dbt's target/ of the reference build, or the downloaded CI artefact.`,
    );
    return false;
  }

  const found = index.getStateSummary();
  vscode.window.showInformationMessage(
    `dbt Forge: reference set. ${found.modified} modified, ${found.new} new, ` +
      `${found.impacted} downstream of a change.`,
  );
  return true;
}

/**
 * Keeps a copy of the project's own manifest as the reference — for the common case where there is
 * no CI artefact: be on main, compile, run this, switch to a branch, and what changes is marked.
 *
 * The copy matters: target/manifest.json is rewritten by every compile, so pointing at it would
 * compare the project with itself. The copy is the one fixed thing.
 */
async function useCurrentManifestAsReference(
  context: vscode.ExtensionContext,
  index: DbtProjectIndex,
): Promise<boolean> {
  const { projectDir, manifestPath } = index.getConfig();

  let written: Date;
  try {
    written = (await fs.stat(manifestPath)).mtime;
  } catch {
    vscode.window.showWarningMessage(
      `dbt Forge: no manifest.json at ${manifestPath}. Run dbt compile first, on the code you want ` +
        `to compare against.`,
    );
    return false;
  }

  // Not undoable by looking at the result, and the mistake that matters — saving the manifest of
  // a branch that already has the changes — makes every comparison afterwards come out empty. So
  // it is asked, with the one fact that lets the user check: when the file was written.
  const confirmed = await vscode.window.showWarningMessage(
    'Use the current manifest as the reference?',
    {
      modal: true,
      detail:
        `target/manifest.json was written ${written.toLocaleString()}.\n\n` +
        `It should come from a compile of the code you want to compare against — main — made with ` +
        `the environment you want --defer to read from. Everything you change from now on is marked ` +
        `as modified once you compile.`,
    },
    'Use as reference',
  );
  if (confirmed !== 'Use as reference') return false;

  const root = (context.storageUri ?? context.globalStorageUri).fsPath;
  const folder = savedReferenceDir(root, projectDir);
  try {
    await fs.mkdir(folder, { recursive: true });
    await fs.copyFile(manifestPath, path.join(folder, 'manifest.json'));
  } catch (error) {
    vscode.window.showErrorMessage(
      `dbt Forge: could not save the reference (${(error as Error).message}).`,
    );
    return false;
  }

  await stateFolders?.set(projectDir, folder);
  await index.setStateDir(folder);

  vscode.window.showInformationMessage(
    `dbt Forge: reference saved from the manifest written ${written.toLocaleString()}. ` +
      `Switch branch and compile: what you changed will be marked modified.`,
  );
  return true;
}

/**
 * The reference folder, ready to hand to `--state`, or undefined after telling the user what is
 * missing. A state-aware build against nothing would either fail or — worse — select everything.
 */
async function ensureReferenceFolder(index: DbtProjectIndex): Promise<string | undefined> {
  if (!index.getStateDir()) {
    const choice = await vscode.window.showInformationMessage(
      'dbt Forge: no reference manifest is set. State-aware builds compare the project against ' +
        'a build of main, or a CI artefact.',
      'Use current manifest',
      'Choose folder…',
    );
    if (!choice) return undefined;
    const done =
      choice === 'Use current manifest'
        ? await useCurrentManifestAsReference(extensionContext, index)
        : await chooseReferenceFolder(index);
    if (!done) return undefined;
  }

  if (!index.hasReferenceManifest()) {
    vscode.window.showWarningMessage(
      `dbt Forge: no manifest.json in ${index.getStateDir()}. Choose the reference folder again ` +
        `with "dbt Forge: Set Reference Manifest Folder…".`,
    );
    return undefined;
  }
  return index.getStateDir();
}

function describeSelection(store: ProfileStore, index: DbtProjectIndex): string {
  const args = store.toCliArgs(index.getConfig().projectDir);
  return args.length > 0 ? args.join(' ') : 'the profiles.yml default (no --profile/--target)';
}

/**
 * The project the status bar speaks for: the active editor's, or the only indexed one. Undefined
 * (status bar hidden) when there's no dbt project, or when several are indexed and nothing in the
 * editor says which one is meant.
 */
function activeProjectConfig(): DbtForgeConfig | undefined {
  const active = vscode.window.activeTextEditor;
  const fromActiveEditor = active ? getIndexForResource(active.document.uri) : undefined;
  if (fromActiveEditor) return fromActiveEditor.getConfig();

  const all = [...indexes.values()];
  return all.length === 1 ? all[0].getConfig() : undefined;
}

// Needed by the prompt of a build command, which is not registered inside activate().
let extensionContext: vscode.ExtensionContext;

// Set in activate(), before any index exists. Module-level like `indexes`, since the workspace
// folders can change after activation and the indexes are rebuilt then.
let stateFolders: StateFolderStore | undefined;

async function setupWorkspaceFolders(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
  onIndexChanged: () => void,
): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const folder of folders) {
    const resolved = await resolveConfig(folder, output);
    if (!resolved) continue;

    // A folder chosen from the command palette wins over the setting: it is this machine's.
    const chosen = stateFolders?.get(resolved.projectDir);
    const config = chosen ? { ...resolved, stateDir: chosen } : resolved;

    const index = new DbtProjectIndex(config);
    indexes.set(folder.uri.toString(), index);
    context.subscriptions.push(index, index.onDidChange(onIndexChanged));

    output.appendLine(`dbt Forge: indexing project at ${config.projectDir}`);
    await index.initialize();
  }
}

function disposeAllIndexes(): void {
  for (const index of indexes.values()) index.dispose();
  indexes.clear();
}

/**
 * Synchronous counterpart to resolveAnyIndex() for views that have to render right now and
 * can't await a quick pick. Deliberately gives up (rather than guessing) when a multi-root
 * workspace has several dbt projects and no active editor says which one is meant.
 */
function getActiveIndex(): DbtProjectIndex | undefined {
  const active = vscode.window.activeTextEditor;
  if (active) {
    const index = getIndexForResource(active.document.uri);
    if (index) return index;
  }
  return indexes.size === 1 ? [...indexes.values()][0] : undefined;
}

export function getIndexForResource(uri: vscode.Uri): DbtProjectIndex | undefined {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) return undefined;
  return indexes.get(folder.uri.toString());
}

export function deactivate(): void {
  disposeAllIndexes();
  disposeSharedTerminal();
  disposeLineagePanel();
}
