import * as fs from 'fs';
import * as path from 'path';

export interface DbtLocation {
  /** `dbtForge.dbtPath` once resolved: an absolute path, a bare command name, or empty. */
  dbtPath: string;
  /** `dbtForge.pythonPath`: the Python of the project's venv, or empty. */
  pythonPath: string;
}

export type DbtExecutableResolution =
  | { ok: true; executable: string }
  /** `reason` names the setting that led nowhere, and is written to be shown as it is. */
  | { ok: false; reason: string };

/**
 * Which dbt to run: the one `dbtForge.dbtPath` names, else the one installed in the venv of
 * `dbtForge.pythonPath`, else `dbt` on PATH.
 *
 * A setting that points at nothing is an error rather than a reason to try the next one: falling
 * through to PATH would run another dbt than the one configured, possibly another major version,
 * against the user's warehouse and without saying so.
 */
export function resolveDbtExecutable(location: DbtLocation): DbtExecutableResolution {
  const { dbtPath, pythonPath } = location;

  if (dbtPath) {
    // A bare name (`dbtf`) is for the OS to find on PATH, when the process is started.
    if (isBareCommand(dbtPath) || isFile(dbtPath)) return { ok: true, executable: dbtPath };
    return {
      ok: false,
      reason:
        `"dbtForge.dbtPath" points to ${dbtPath}, which is not a file. Set it to the dbt ` +
        'executable itself, or clear it.',
    };
  }

  if (!pythonPath) return { ok: true, executable: 'dbt' };

  // dbt-core 1.x has no `__main__.py`, so `python -m dbt` fails: the venv's own `dbt` script,
  // installed next to python, has to be invoked directly.
  const candidate = path.join(
    path.dirname(pythonPath),
    process.platform === 'win32' ? 'dbt.exe' : 'dbt',
  );
  if (isFile(candidate)) return { ok: true, executable: candidate };
  return {
    ok: false,
    reason:
      `no "dbt" executable found next to the configured "dbtForge.pythonPath" (${pythonPath}). ` +
      'Install dbt in that venv, or point "dbtForge.dbtPath" at your dbt executable.',
  };
}

/**
 * The `dbtForge.dbtPath` setting as the rest of the extension uses it. A bare name is left alone,
 * so it is still looked up on PATH; anything written as a path is made absolute from the project.
 */
export function resolveDbtPathSetting(projectDir: string, setting: string): string {
  const value = setting.trim();
  if (!value || isBareCommand(value) || path.isAbsolute(value)) return value;
  return path.join(projectDir, value);
}

function isBareCommand(value: string): boolean {
  return !/[\\/]/.test(value);
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}
