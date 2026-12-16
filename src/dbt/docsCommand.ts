// Which dbt command refreshes catalog.json depends on the dbt major version: dbt 1.x writes it with
// `docs generate`, while dbt 2 runs `docs generate` successfully without writing it — there the
// catalog comes from `--write-catalog` on `compile` (issue #78).

/**
 * Major version out of `dbt --version`, or undefined when the output is not recognised. dbt 1.x
 * prints `installed: 1.8.0` under "Core:"; the other patterns cover a one-line `dbt 2.0.15`.
 */
export function parseDbtMajorVersion(output: string): number | undefined {
  const patterns = [
    /installed:\s*v?(\d+)\.\d+/i,
    /\bdbt[\w-]*\s+v?(\d+)\.\d+/i,
    /\bv?(\d+)\.\d+\.\d+/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(output);
    if (match) return Number(match[1]);
  }
  return undefined;
}

/** An unknown version keeps the historical command: it is right for every dbt 1.x. */
export function buildCatalogArgs(majorVersion: number | undefined): string[] {
  return majorVersion !== undefined && majorVersion >= 2
    ? ['compile', '--write-catalog']
    : ['docs', 'generate'];
}
