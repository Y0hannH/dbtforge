import * as path from 'path';
import * as vscode from 'vscode';

import { resolveDbtPathSetting } from './dbt/executable';
import { DEFAULT_ROW_LIMIT, normalizeRowLimit } from './dbt/showCommand';
import { resolveStateDir } from './dbt/stateArgs';

export interface DbtForgeConfig {
  projectDir: string; // absolute
  pythonPath: string; // absolute or empty (fallback to PATH `dbt`)
  // The dbt executable itself, for an install that is not in a venv. Wins over pythonPath.
  dbtPath: string; // absolute, a bare command name, or empty
  manifestPath: string; // absolute
  catalogPath: string; // absolute
  runResultsPath: string; // absolute
  // Directory holding the reference manifest.json (a `main` build, a CI artefact) that state-aware
  // builds compare against, or empty when none is set. The feature is off until it is.
  stateDir: string; // absolute or empty
  compiledDir: string; // absolute
  // Directory holding profiles.yml, or empty to search where dbt itself would (DBT_PROFILES_DIR,
  // the project dir, then ~/.dbt). Kept as the configured value, not a resolved location, so a
  // profiles.yml created after activation is still picked up.
  profilesDir: string; // absolute or empty
  previewRowLimit: number; // rows requested by a data preview; -1 means every row
}

const NESTED_PROJECT_SEARCH_EXCLUDE = '**/{node_modules,target,dbt_packages,.venv,venv}/**';

/**
 * Locates the dbt project root for a workspace folder and builds its config from there.
 * Returns undefined if no dbt_project.yml can be found — directly at the folder root (the
 * common case), or nested inside it (e.g. a larger Fabric workspace with the dbt project a
 * level or two down, alongside notebooks/pipelines).
 */
export async function resolveConfig(
  workspaceFolder: vscode.WorkspaceFolder,
  output: vscode.OutputChannel,
): Promise<DbtForgeConfig | undefined> {
  const projectDir = await resolveProjectDir(workspaceFolder, output);
  if (!projectDir) return undefined;

  const cfg = vscode.workspace.getConfiguration('dbtForge', workspaceFolder.uri);
  const manifestPathSetting = cfg.get<string>('manifestPath', 'target/manifest.json');
  const catalogPathSetting = cfg.get<string>('catalogPath', 'target/catalog.json');
  const runResultsPathSetting = cfg.get<string>('runResultsPath', 'target/run_results.json');
  const stateDirSetting = cfg.get<string>('stateDir', '');
  const compiledDirSetting = cfg.get<string>('compiledDir', 'target/compiled');
  const profilesDirSetting = cfg.get<string>('profilesDir', '');
  const previewRowLimitSetting = cfg.get<number>('previewRowLimit', DEFAULT_ROW_LIMIT);

  return {
    projectDir,
    pythonPath: cfg.get<string>('pythonPath', ''), // empty string means "fall back to `dbt` on PATH"
    dbtPath: resolveDbtPathSetting(projectDir, cfg.get<string>('dbtPath', '')),
    manifestPath: path.join(projectDir, manifestPathSetting),
    catalogPath: path.join(projectDir, catalogPathSetting),
    runResultsPath: path.join(projectDir, runResultsPathSetting),
    stateDir: resolveStateDir(projectDir, stateDirSetting),
    compiledDir: path.join(projectDir, compiledDirSetting),
    profilesDir: profilesDirSetting
      ? path.isAbsolute(profilesDirSetting)
        ? profilesDirSetting
        : path.join(projectDir, profilesDirSetting)
      : '',
    previewRowLimit: normalizeRowLimit(previewRowLimitSetting),
  };
}

async function resolveProjectDir(
  workspaceFolder: vscode.WorkspaceFolder,
  output: vscode.OutputChannel,
): Promise<string | undefined> {
  const configured = vscode.workspace
    .getConfiguration('dbtForge', workspaceFolder.uri)
    .get<string>('projectDir', '');
  if (configured) {
    return path.isAbsolute(configured)
      ? configured
      : path.join(workspaceFolder.uri.fsPath, configured);
  }

  const rootMatch = await vscode.workspace.findFiles(
    new vscode.RelativePattern(workspaceFolder, 'dbt_project.yml'),
    null,
    1,
  );
  if (rootMatch.length > 0) return workspaceFolder.uri.fsPath;

  const nestedMatches = await vscode.workspace.findFiles(
    new vscode.RelativePattern(workspaceFolder, '**/dbt_project.yml'),
    NESTED_PROJECT_SEARCH_EXCLUDE,
    5,
  );
  if (nestedMatches.length === 0) return undefined;
  if (nestedMatches.length > 1) {
    output.appendLine(
      `dbt Forge: found multiple dbt_project.yml under ${workspaceFolder.uri.fsPath}; using ` +
        `${nestedMatches[0].fsPath}. Set "dbtForge.projectDir" to pick a specific one.`,
    );
  }
  return path.dirname(nestedMatches[0].fsPath);
}
