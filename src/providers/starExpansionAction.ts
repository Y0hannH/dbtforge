import * as vscode from 'vscode';

import type { DbtProjectIndex } from '../index/dbtProjectIndex';
import type { SourceRef } from '../sql/aliasParser';
import type { CteColumn } from '../sql/cteColumns';
import type { CommaStyle } from '../sql/starExpansion';
import { findStar, formatExpansion, starColumns } from '../sql/starExpansion';
import type { UnqualifiedOrigin } from '../sql/unqualifiedSource';

/**
 * "Expand `*` into its columns", offered on a `*` whose columns are known in full and in order.
 *
 * Anywhere that isn't so — two tables, a model never built, a CTE with an unnamed expression — the
 * action is still listed, disabled, with the reason: the lightbulb doesn't appear, but Ctrl+. or
 * the Refactor menu says why, instead of a bare "no code actions" on a star that is plainly there.
 * What it never does is write a short list, which would silently change the model's output.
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

    const star = findStar(document.getText(), document.offsetAt(range.start));
    if (!star) return undefined;
    const written = star.qualifier ? `${star.qualifier}.*` : '*';

    if (!star.origin) {
      return [
        disabled(
          written,
          `The ${written} reads more than one table (a join, a comma, a subquery), or one dbt Forge can't identify.`,
        ),
      ];
    }

    const columns = starColumns(star.origin, (source) => catalogColumns(index, source));
    if (!columns) return [disabled(written, whyUnknown(index, star.origin))];

    const start = document.positionAt(star.start);
    const linePrefix = document.lineAt(start.line).text.slice(0, start.character);
    const commas = vscode.workspace
      .getConfiguration('dbtForge', document.uri)
      .get<CommaStyle>('expandStarCommas', 'trailing');
    const text = formatExpansion(columns, star.qualifier, linePrefix, commas);
    if (!text) {
      return [
        disabled(
          written,
          'A column name needs quotes, and how to quote it depends on the warehouse.',
        ),
      ];
    }

    const action = new vscode.CodeAction(
      `Expand ${written} into ${columns.length} column${columns.length === 1 ? '' : 's'}`,
      vscode.CodeActionKind.RefactorRewrite,
    );
    action.edit = new vscode.WorkspaceEdit();
    action.edit.replace(document.uri, new vscode.Range(start, document.positionAt(star.end)), text);
    return [action];
  }
}

function disabled(written: string, reason: string): vscode.CodeAction {
  const action = new vscode.CodeAction(
    `Expand ${written} into its columns`,
    vscode.CodeActionKind.RefactorRewrite,
  );
  action.disabled = { reason };
  return action;
}

/** Why the columns behind a resolved star are unknown, in the terms of what to do about it. */
function whyUnknown(index: DbtProjectIndex, origin: UnqualifiedOrigin): string {
  if (origin.kind === 'cte') {
    const { cte } = origin;
    if (cte.expansion?.source && cte.columns.length === 0 && !cte.unnamed) {
      return whyNotInCatalog(index, cte.expansion.source);
    }
    return `The columns of CTE ${cte.name} aren't known in full: one has no name (count(*), x::int), or it mixes * with other columns.`;
  }
  return whyNotInCatalog(index, origin);
}

function whyNotInCatalog(index: DbtProjectIndex, source: SourceRef): string {
  if (source.kind === 'ref' && source.versionUnreadable) {
    return "The ref() pins its version with an expression, so which table it reads isn't known.";
  }
  const name =
    source.kind === 'ref' ? source.modelName : `${source.sourceName}.${source.tableName}`;
  const uniqueId =
    source.kind === 'ref'
      ? index.resolveRef(source.modelName, source.version, source.packageName)?.uniqueId
      : index.resolveSource(source.sourceName, source.tableName)?.uniqueId;
  if (!uniqueId) return `${name} isn't in the manifest. Compile the project, then try again.`;
  return `${name} isn't in catalog.json. Build it, then run Generate Docs: dbt only writes columns there.`;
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
