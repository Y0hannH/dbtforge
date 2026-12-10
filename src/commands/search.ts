import * as path from 'path';
import * as vscode from 'vscode';

import type { DbtProjectIndex } from '../index/dbtProjectIndex';
import type { ManifestEntity } from '../index/entityPaths';
import type { SearchEntry, SearchKind } from '../search/projectSearch';
import { locateOutputColumns } from '../sql/modelColumns';
import { parseSchemaEntities } from '../yaml/schemaColumns';

const ICONS: Record<SearchKind, string> = {
  model: 'symbol-file',
  seed: 'table',
  snapshot: 'history',
  source: 'database',
  schema: 'symbol-namespace',
  macro: 'symbol-function',
  exposure: 'dashboard',
  semantic_model: 'symbol-class',
  metric: 'graph',
  saved_query: 'bookmark',
  column: 'symbol-field',
};

interface SearchPickItem extends vscode.QuickPickItem {
  entry?: SearchEntry;
}

/**
 * Quick Pick over what the project is made of — models, seeds, snapshots, sources, schemas, macros,
 * exposures and the semantic layer, and columns — opening the file of the one chosen.
 *
 * Matching on the description as well as the label is the point on a large project: typing
 * `marts/fin` narrows to a folder, and `dbt_utils` to a package, which the name alone can't.
 */
export async function searchProject(index: DbtProjectIndex): Promise<void> {
  if (!index.isManifestLoaded()) {
    void vscode.window.showWarningMessage(
      'dbt Forge: no manifest loaded yet. Run "dbt compile" or "dbt build" to generate it.',
    );
    return;
  }

  const picked = await pickEntry({
    placeHolder: 'Search models, sources, columns, schemas, macros…',
    entries: await index.getSearchEntries(),
  });
  if (picked) await open(index, picked);
}

interface PickOptions {
  title?: string;
  placeHolder: string;
  entries: readonly SearchEntry[];
}

/**
 * A Quick Pick that lists columns only once something is typed. A project's columns outnumber
 * everything else by an order of magnitude, so offering them on an empty box would bury the models
 * under rows nobody asked for and make the picker slow to open; typed, they are what you came for.
 * The items are swapped only when the box goes from empty to non-empty or back, not on every key.
 */
function pickEntry(options: PickOptions): Promise<SearchEntry | undefined> {
  return new Promise((resolve) => {
    const quickPick = vscode.window.createQuickPick<SearchPickItem>();
    if (options.title) quickPick.title = options.title;
    quickPick.placeholder = options.placeHolder;
    quickPick.matchOnDescription = true;

    const withoutColumns = toPickItems(options.entries.filter((entry) => entry.kind !== 'column'));
    let withColumns: SearchPickItem[] | undefined;
    let showingColumns = false;
    const hasColumns = options.entries.some((entry) => entry.kind === 'column');
    quickPick.items = withoutColumns;

    quickPick.onDidChangeValue((value) => {
      const wantColumns = hasColumns && value.trim() !== '';
      if (wantColumns === showingColumns) return;
      showingColumns = wantColumns;
      withColumns ??= toPickItems(options.entries);
      quickPick.items = wantColumns ? withColumns : withoutColumns;
    });

    let picked: SearchEntry | undefined;
    quickPick.onDidAccept(() => {
      picked = quickPick.selectedItems[0]?.entry;
      quickPick.hide();
    });
    quickPick.onDidHide(() => {
      quickPick.dispose();
      resolve(picked);
    });
    quickPick.show();
  });
}

/** The entries as rows, under a heading per section — which the picker hides while filtering. */
function toPickItems(entries: readonly SearchEntry[]): SearchPickItem[] {
  const items: SearchPickItem[] = [];
  let section: string | undefined;
  for (const entry of entries) {
    if (entry.section !== section) {
      section = entry.section;
      items.push({ label: section, kind: vscode.QuickPickItemKind.Separator });
    }
    items.push({
      label: `$(${ICONS[entry.kind]}) ${entry.label}`,
      description: entry.description,
      entry,
    });
  }
  return items;
}

async function open(index: DbtProjectIndex, entry: SearchEntry): Promise<void> {
  const { target } = entry;
  switch (target.type) {
    case 'entity':
      await openEntity(index, target.uniqueId);
      return;
    case 'column':
      await openColumn(index, target.ownerId, target.column);
      return;
    case 'schema': {
      // A schema is not a file: what it has to offer is the relations built in it.
      const member = await pickEntry({
        title: `Schema ${entry.label}`,
        placeHolder: `Relations built in ${entry.label}`,
        entries: target.members,
      });
      if (member) await open(index, member);
      return;
    }
  }
}

function resolveEntity(index: DbtProjectIndex, uniqueId: string): ManifestEntity | undefined {
  // getLineageEntity() knows nodes, sources, exposures and the semantic layer, but not macros.
  return index.getLineageEntity(uniqueId) ?? index.getMacroNode(uniqueId);
}

/** The entity's file, or undefined after saying why there isn't one. */
async function existingFile(
  index: DbtProjectIndex,
  entity: ManifestEntity,
): Promise<vscode.Uri | undefined> {
  const uri = await index.getExistingFileUri(entity);
  if (!uri) {
    // A model whose file moved since the last compile is in the manifest and not on disk: say so
    // instead of opening an empty untitled document.
    void vscode.window.showWarningMessage(
      `dbt Forge: ${entity.original_file_path} doesn't exist — the manifest is older than your files. Run "dbt compile".`,
    );
  }
  return uri;
}

async function openEntity(index: DbtProjectIndex, uniqueId: string): Promise<void> {
  const entity = resolveEntity(index, uniqueId);
  if (!entity) return;
  const uri = await existingFile(index, entity);
  if (uri) await vscode.window.showTextDocument(uri);
}

/**
 * Opens the file of the table that owns the column, on the column when the file says where it is:
 * in the final SELECT of a model — the Columns panel's own rule — or under the table in a source's
 * .yml. When it can't say, the file opens without a selection and a line in the status bar says so,
 * rather than landing the cursor on the first place the name happens to appear.
 */
async function openColumn(index: DbtProjectIndex, ownerId: string, column: string): Promise<void> {
  const owner = resolveEntity(index, ownerId);
  if (!owner) return;
  const uri = await existingFile(index, owner);
  if (!uri) return;

  const document = await vscode.workspace.openTextDocument(uri);
  const at = locateColumn(owner, document, column);
  await vscode.window.showTextDocument(document, at ? { selection: at.range } : undefined);
  if (!at?.exact) {
    void vscode.window.setStatusBarMessage(
      `dbt Forge: "${column}" is not written in ${path.basename(uri.fsPath)} — opened the file instead.`,
      6000,
    );
  }
}

/**
 * Where the column is declared — `exact` unless all that could be placed is the table it belongs
 * to (a source column nobody documented).
 */
function locateColumn(
  owner: ManifestEntity,
  document: vscode.TextDocument,
  column: string,
): { range: vscode.Range; exact: boolean } | undefined {
  const wanted = column.toLowerCase();
  const range = (
    start: number,
    end: number,
    exact: boolean,
  ): { range: vscode.Range; exact: boolean } => ({
    range: new vscode.Range(document.positionAt(start), document.positionAt(end)),
    exact,
  });

  if ('source_name' in owner) {
    const table = parseSchemaEntities(document.getText()).find(
      (entity) =>
        entity.kind === 'source' &&
        entity.sourceName === owner.source_name &&
        entity.name === owner.name,
    );
    if (!table) return undefined;
    const declared = table.columns.find((c) => c.name.toLowerCase() === wanted);
    return declared
      ? range(declared.offset, declared.offset + declared.length, true)
      : range(table.offset, table.offset + table.length, false);
  }

  if (!document.uri.fsPath.toLowerCase().endsWith('.sql')) return undefined;
  const offset = locateOutputColumns(document.getText()).get(wanted);
  return offset === undefined ? undefined : range(offset, offset, true);
}
