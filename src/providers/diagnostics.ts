import * as vscode from 'vscode';

import type { DbtProjectIndex } from '../index/dbtProjectIndex';
import { catalogColumnNames } from '../index/entityColumns';
import { privateRefWarning } from '../index/modelAccess';
import {
  findAllDocCalls,
  findAllFunctionCalls,
  findAllRefCalls,
  findAllSourceCalls,
} from '../sql/jinjaRefParser';
import { reconcileColumns } from '../yaml/columnReconciliation';
import { parseSchemaEntities } from '../yaml/schemaColumns';

const VALIDATE_DEBOUNCE_MS = 400;

/**
 * Which calls are worth looking for in a file.
 *
 * ref()/source() only ever appear in models, so scanning YAML for them would be wasted work;
 * doc() is the opposite — it is written almost exclusively in schema .yml descriptions, and is
 * checked in .sql too only because the same call syntax is legal there.
 */
type ValidatableKind = 'sql' | 'yaml';

function validatableKind(uri: vscode.Uri): ValidatableKind | undefined {
  const path = uri.fsPath.toLowerCase();
  if (path.endsWith('.sql')) return 'sql';
  if (path.endsWith('.yml') || path.endsWith('.yaml')) return 'yaml';
  return undefined;
}

/**
 * Flags ref()/source() calls that don't resolve against the loaded manifest, as warnings in the
 * Problems panel. Scoped to ref()/source() only (not macros): their call syntax is unambiguous,
 * whereas a bare `name(...)` in Jinja could be a macro call or a built-in (config(), var(),
 * is_incremental(), a plain SQL function...) — flagging those would produce too many false
 * positives. A model/source not resolving can also mean "just added, not yet compiled", not
 * necessarily a real error, hence Warning rather than Error severity.
 *
 * Schema .yml files are checked for a second thing: the columns they document against the columns
 * the warehouse reports. That half is the only part of this controller that reads catalog.json,
 * and it is silent whenever the catalog cannot answer — see columnDiagnostics.
 */
export class DbtDiagnosticsController implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('dbtForge');
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly getIndex: (uri: vscode.Uri) => DbtProjectIndex | undefined) {}

  validate(document: vscode.TextDocument): void {
    const kind = validatableKind(document.uri);
    if (!kind) return;

    const index = this.getIndex(document.uri);
    if (!index || !index.isManifestLoaded()) {
      this.collection.delete(document.uri);
      return;
    }

    // The model this file defines, for the access rule on its ref() calls. Only a .sql file can be
    // one, and a model not yet in the manifest is simply not checked.
    const caller = kind === 'sql' ? index.getNodeByFileUri(document.uri) : undefined;

    const diagnostics: vscode.Diagnostic[] = [];
    for (let line = 0; line < document.lineCount; line++) {
      const lineText = document.lineAt(line).text;

      for (const call of findAllDocCalls(lineText)) {
        if (index.resolveDoc(call.name, call.packageName)) continue;
        diagnostics.push(
          this.makeDiagnostic(
            line,
            call.start,
            call.end,
            `No {% docs %} block named "${call.name}" in the manifest. Run dbt compile if it was just added.`,
          ),
        );
      }

      if (kind !== 'sql') continue;

      for (const call of findAllRefCalls(lineText)) {
        // A version given as an expression is resolved by dbt at compile time; saying the model
        // doesn't exist would be a claim this scan has no way to back.
        if (call.versionUnreadable) continue;
        const target = index.resolveRef(call.name, call.version, call.packageName);
        if (target) {
          const warning = privateRefWarning(target.node, caller);
          if (warning) diagnostics.push(this.makeDiagnostic(line, call.start, call.end, warning));
          continue;
        }
        // `package.model` for the two-argument form, so the message names what was looked up.
        const label = call.packageName ? `${call.packageName}.${call.name}` : call.name;
        const message =
          call.version === undefined
            ? `No model, seed or snapshot named "${label}" in the manifest. Run dbt compile if it was just added.`
            : `No version "${call.version}" of "${label}" in the manifest. Run dbt compile if it was just added.`;
        diagnostics.push(this.makeDiagnostic(line, call.start, call.end, message));
      }

      for (const call of index.knowsFunctions() ? findAllFunctionCalls(lineText) : []) {
        if (index.resolveFunction(call.name)) continue;
        diagnostics.push(
          this.makeDiagnostic(
            line,
            call.start,
            call.end,
            `No function named "${call.name}" in the manifest. Run dbt compile if it was just added.`,
          ),
        );
      }

      for (const call of findAllSourceCalls(lineText)) {
        if (index.resolveSource(call.sourceName, call.tableName)) continue;
        diagnostics.push(
          this.makeDiagnostic(
            line,
            call.start,
            call.end,
            `Source "${call.sourceName}.${call.tableName}" not found in the manifest. Run dbt compile if it was just added.`,
          ),
        );
      }
    }

    if (kind === 'yaml') diagnostics.push(...this.columnDiagnostics(document, index));

    this.collection.set(document.uri, diagnostics);
  }

  /**
   * Warnings about the columns a schema .yml documents: one that the table doesn't have, one
   * documented twice, and — only when asked for — the real columns the file leaves out.
   *
   * Everything here needs catalog.json, which exists only after `dbt docs generate` and only for
   * entities that have been built. Absent, this says nothing at all rather than falling back to
   * the manifest's `columns`, which holds what this very file documents and would agree with
   * itself every time.
   */
  private columnDiagnostics(
    document: vscode.TextDocument,
    index: DbtProjectIndex,
  ): vscode.Diagnostic[] {
    const entities = parseSchemaEntities(document.getText());
    if (entities.length === 0) return [];

    const flagUndocumented = vscode.workspace
      .getConfiguration('dbtForge', document.uri)
      .get<boolean>('flagUndocumentedColumns', false);

    const findings = reconcileColumns(
      entities,
      (entity, version) => catalogColumnNames(index, entity, version),
      { flagUndocumented },
    );

    return findings.map((finding) => {
      const range = new vscode.Range(
        document.positionAt(finding.offset),
        document.positionAt(finding.offset + finding.length),
      );
      const diagnostic = new vscode.Diagnostic(
        range,
        finding.message,
        vscode.DiagnosticSeverity.Warning,
      );
      diagnostic.source = 'dbt Forge';
      // What the quick fixes key on — see schemaQuickFixes.
      diagnostic.code = finding.kind;
      return diagnostic;
    });
  }

  /** Debounced re-validation while typing, so a call mid-edit doesn't flash a warning. */
  validateDebounced(document: vscode.TextDocument): void {
    const key = document.uri.toString();
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.validate(document);
      }, VALIDATE_DEBOUNCE_MS),
    );
  }

  /** Re-checks every currently open document — used when a project's manifest reloads. */
  revalidateOpenDocuments(): void {
    for (const document of vscode.workspace.textDocuments) this.validate(document);
  }

  clear(uri: vscode.Uri): void {
    const key = uri.toString();
    const timer = this.timers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(key);
    }
    this.collection.delete(uri);
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.collection.dispose();
  }

  private makeDiagnostic(
    line: number,
    start: number,
    end: number,
    message: string,
  ): vscode.Diagnostic {
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(line, start, line, end),
      message,
      vscode.DiagnosticSeverity.Warning,
    );
    diagnostic.source = 'dbt Forge';
    return diagnostic;
  }
}
