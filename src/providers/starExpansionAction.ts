import * as vscode from 'vscode';

import type { DbtProjectIndex } from '../index/dbtProjectIndex';
import type { SourceRef } from '../sql/aliasParser';
import type { CteColumn } from '../sql/cteColumns';
import type { CommaStyle } from '../sql/starExpansion';
import { findExpandableStar, formatExpansion, starColumns } from '../sql/starExpansion';

/**
 * "Expand `*` into its columns", offered on a `*` whose columns are known in full and in order.
 * Anywhere that isn't so — two tables, a model never built, a CTE with an unnamed expression —
 * the lightbulb simply doesn't appear: a short list written into the model would be a silent change
 * to its output.
 */
export class StarExpansionProvider implements vscode.CodeActionProvider {
  static readonly metadata: vscode.CodeActionProviderMetadata = {
    providedCodeActionKinds: [vscode.CodeActionKind.RefactorRewrite],
  };

  constructor(private readonly getIndex: (uri: vscode.Uri) => DbtProjectIndex | undefined) {}

  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection,
  ): vscode.CodeAction[] | undefined {
    const index = this.getIndex(document.uri);
    if (!index || !index.isManifestLoaded()) return undefined;

    const star = findExpandableStar(document.getText(), document.offsetAt(range.start));
    if (!star) return undefined;

    const columns = starColumns(star.origin, (source) => catalogColumns(index, source));
    if (!columns) return undefined;

    const start = document.positionAt(star.start);
    const linePrefix = document.lineAt(start.line).text.slice(0, start.character);
    const commas = vscode.workspace
      .getConfiguration('dbtForge', document.uri)
      .get<CommaStyle>('expandStarCommas', 'trailing');
    const text = formatExpansion(columns, star.qualifier, linePrefix, commas);
    if (!text) return undefined;

    const written = star.qualifier ? `${star.qualifier}.*` : '*';
    const action = new vscode.CodeAction(
      `Expand ${written} into ${columns.length} column${columns.length === 1 ? '' : 's'}`,
      vscode.CodeActionKind.RefactorRewrite,
    );
    action.edit = new vscode.WorkspaceEdit();
    action.edit.replace(document.uri, new vscode.Range(start, document.positionAt(star.end)), text);
    return [action];
  }
}

/** Columns of a model or source as catalog.json knows them, in the table's own order. */
export function catalogColumns(index: DbtProjectIndex, source: SourceRef): CteColumn[] | undefined {
  // A version pinned by an expression could be any of them.
  if (source.kind === 'ref' && source.versionUnreadable) return undefined;
  const uniqueId =
    source.kind === 'ref'
      ? index.resolveRef(source.modelName, source.version, source.packageName)?.uniqueId
      : index.resolveSource(source.sourceName, source.tableName)?.uniqueId;
  if (!uniqueId) return undefined;
  return index.getCatalogColumns(uniqueId)?.map((column) => ({ name: column.name }));
}
