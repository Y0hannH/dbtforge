import * as vscode from 'vscode';

import type { DbtProjectIndex } from '../index/dbtProjectIndex';
import type { DbtNode, LineageEntity } from '../index/manifestTypes';
import { isBuiltNode } from '../index/manifestTypes';
import { versionedName } from '../index/modelVersions';
import type { RunOutcome } from '../index/runResults';
import type { StateChange } from '../index/stateComparison';
import type { RunStatusView } from '../lineage/runStatus';
import { runStatusOf } from '../lineage/runStatus';
import { locateOutputColumns, sqlOutputColumns } from '../sql/modelColumns';
import { catalogColumns } from './starExpansionAction';

type TreeElement = CategoryItem | NodeItem | ColumnsCategory | ColumnItem;

class CategoryItem extends vscode.TreeItem {
  constructor(
    public readonly label: string,
    public readonly nodeIds: string[],
  ) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = 'dbtForge.category';
  }
}

class NodeItem extends vscode.TreeItem {
  constructor(
    public readonly node: LineageEntity,
    uri: vscode.Uri,
    run?: RunStatusView,
    change?: StateChange,
  ) {
    super(
      isBuiltNode(node) ? versionedName(node) : node.name,
      vscode.TreeItemCollapsibleState.None,
    );
    const kind = node.resource_type === 'model' ? node.package_name : node.resource_type;
    // The last run, when there is one, replaces the kind of node as the description: the icon
    // already says which kind it is, and the run is the news.
    this.description = [run ? run.label : kind, change?.kind].filter(Boolean).join(' · ');
    this.iconPath = run ? statusIcon(run.outcome) : new vscode.ThemeIcon(iconFor(node));
    const lines = [node.name];
    if (run) lines.push(run.title);
    if (change) lines.push(`${change.kind}: ${change.reasons.join(', ')}`);
    if (lines.length > 1) this.tooltip = lines.join(String.fromCharCode(10));
    this.command = {
      command: 'vscode.open',
      title: 'Open',
      arguments: [uri],
    };
    this.contextValue = 'dbtForge.node';
  }
}

interface ModelColumn {
  name: string;
  type?: string;
  description?: string;
}

/**
 * The model's final columns. Collapsed: a wide model would push nothing out of sight below it,
 * since it comes last, but it would turn the panel into a column list on every model opened.
 */
class ColumnsCategory extends vscode.TreeItem {
  constructor(
    public readonly columns: ModelColumn[] | undefined,
    origin: string | undefined,
    public readonly document: vscode.TextDocument | undefined,
  ) {
    super('Columns', vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'dbtForge.columns';
    if (columns) this.description = `${columns.length} · ${origin}`;
  }
}

class ColumnItem extends vscode.TreeItem {
  constructor(column: ModelColumn, uri?: vscode.Uri, at?: vscode.Range) {
    super(column.name, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('symbol-field');
    if (column.type) this.description = column.type;
    const lines = [column.type ? `${column.name}: ${column.type}` : column.name];
    if (column.description) lines.push(column.description);
    this.tooltip = lines.join(String.fromCharCode(10));
    // Where the final SELECT writes it, or the CTE it passes through on a `select *`. A column
    // only the catalog knows (a macro wrote it) has nowhere to go, so it opens nothing.
    if (uri && at) {
      this.command = {
        command: 'vscode.open',
        title: 'Go to Column',
        arguments: [uri, { selection: at }],
      };
    }
    this.contextValue = 'dbtForge.column';
  }
}

// Theme colours the Testing view already uses for the same four states, so a failed test reads
// the same here as it does there.
function statusIcon(outcome: RunOutcome): vscode.ThemeIcon {
  switch (outcome) {
    case 'passed':
      return new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
    case 'failed':
      return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
    case 'warned':
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
    case 'skipped':
      return new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('testing.iconSkipped'));
  }
}

// Besides other dbt nodes, a model's neighbours can be the table it reads from, the dashboard or app
// that reads it, and what the semantic layer and unit tests declare on top of it.
function iconFor(node: LineageEntity): string {
  switch (node.resource_type) {
    case 'test':
    case 'unit_test':
      return 'beaker';
    case 'semantic_model':
      return 'symbol-class';
    case 'metric':
      return 'graph';
    case 'saved_query':
      return 'bookmark';
    case 'source':
      return 'database';
    case 'exposure':
      return 'dashboard';
    case 'function':
      return 'symbol-method';
    default:
      return 'symbol-file';
  }
}

/**
 * Shows Parents / Children / Tests for whichever dbt model is open in the active editor.
 * Scope limited to direct (one-hop) relationships, matching manifest depends_on/child_map —
 * no transitive closure, no visualization beyond a flat list.
 */
export class RelativesTreeProvider implements vscode.TreeDataProvider<TreeElement> {
  private readonly treeDataEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.treeDataEmitter.event;

  private currentNode: DbtNode | undefined;
  private currentIndex: DbtProjectIndex | undefined;
  private currentDocument: vscode.TextDocument | undefined;

  constructor(private readonly getIndex: (uri: vscode.Uri) => DbtProjectIndex | undefined) {}

  refresh(editor: vscode.TextEditor | undefined): void {
    if (!editor) {
      this.currentNode = undefined;
      this.currentIndex = undefined;
      this.currentDocument = undefined;
      this.treeDataEmitter.fire();
      return;
    }

    const index = this.getIndex(editor.document.uri);
    this.currentIndex = index;
    this.currentNode = index?.getNodeByFileUri(editor.document.uri);
    this.currentDocument = editor.document;
    this.treeDataEmitter.fire();
  }

  getTreeItem(element: TreeElement): vscode.TreeItem {
    return element;
  }

  getChildren(element?: TreeElement): TreeElement[] {
    const index = this.currentIndex;
    const node = this.currentNode;
    if (!index || !node) return [];

    if (!element) {
      const graph = index.getGraph();
      if (!graph) return [];
      return [
        new CategoryItem('Parents', graph.getParents(node.unique_id)),
        new CategoryItem('Children', graph.getChildren(node.unique_id)),
        new CategoryItem(
          'Tests',
          graph.getTests(node.unique_id).map((t) => t.unique_id),
        ),
        this.columnsCategory(index, node),
      ];
    }

    if (element instanceof ColumnsCategory) {
      if (!element.columns) {
        const hint = new vscode.TreeItem('Not in catalog.json — Generate Docs to list them');
        hint.iconPath = new vscode.ThemeIcon('info');
        hint.command = { command: 'dbtForge.generateDocs', title: 'Generate Docs' };
        return [hint];
      }
      const document = element.document;
      const located = document
        ? locateOutputColumns(document.getText())
        : new Map<string, number>();
      return element.columns.map((column) => {
        const offset = located.get(column.name.toLowerCase());
        const at =
          document && offset !== undefined
            ? new vscode.Range(document.positionAt(offset), document.positionAt(offset))
            : undefined;
        return new ColumnItem(column, document?.uri, at);
      });
    }

    if (element instanceof CategoryItem) {
      return element.nodeIds
        .map((id) => index.getLineageEntity(id))
        .filter((n): n is LineageEntity => n !== undefined)
        .map(
          (n) =>
            new NodeItem(
              n,
              index.getFileUri(n),
              runStatusOf(index, n.unique_id),
              index.getStateChange(n.unique_id),
            ),
        );
    }

    return [];
  }

  /**
   * The table as built, from catalog.json, when there is one: it is what downstream models read,
   * and it has the types. Otherwise the final SELECT of the open file, read the way a `*` is
   * expanded — in full or not at all.
   */
  private columnsCategory(index: DbtProjectIndex, node: DbtNode): ColumnsCategory {
    const sqlDocument =
      this.currentDocument?.uri.fsPath.toLowerCase().endsWith('.sql') === true
        ? this.currentDocument
        : undefined;
    const documented = new Map(
      Object.values(node.columns ?? {}).map((column) => [
        column.name.toLowerCase(),
        column.description || undefined,
      ]),
    );
    const describe = (name: string): string | undefined => documented.get(name.toLowerCase());

    const built = index.getCatalogColumns(node.unique_id);
    if (built && built.length > 0) {
      const columns = built.map((column) => ({
        name: column.name,
        type: column.type,
        description: describe(column.name),
      }));
      return new ColumnsCategory(columns, 'catalog.json', sqlDocument);
    }

    const written =
      sqlDocument &&
      sqlOutputColumns(sqlDocument.getText(), (source) => catalogColumns(index, source));
    if (written) {
      const columns = written.map((name) => ({ name, description: describe(name) }));
      return new ColumnsCategory(columns, 'from the SQL', sqlDocument);
    }
    return new ColumnsCategory(undefined, undefined, sqlDocument);
  }
}
