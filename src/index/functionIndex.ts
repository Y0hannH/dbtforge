import type { DbtFunctionNode, DbtManifest } from './manifestTypes';

export interface FunctionIndex {
  /** Resolves the argument of a `function()` call. */
  resolve(name: string): DbtFunctionNode | undefined;
  /** Every function `resolve()` answers for, by name — what completion offers. */
  all(): DbtFunctionNode[];
}

/**
 * Index over `manifest.functions` — the user-defined functions of dbt 1.11 and later — for
 * resolving `{{ function('...') }}` calls.
 *
 * The root project's function wins over a same-named one from a package. Between two packages
 * there is nothing to decide on, so the name resolves to neither rather than to whichever the
 * manifest happens to list first.
 */
export function buildFunctionIndex(manifest: DbtManifest): FunctionIndex {
  const projectName = manifest.metadata.project_name;
  const byName = new Map<string, DbtFunctionNode[]>();
  for (const node of Object.values(manifest.functions ?? {})) {
    byName.set(node.name, [...(byName.get(node.name) ?? []), node]);
  }

  const resolved = new Map<string, DbtFunctionNode>();
  for (const [name, candidates] of byName) {
    const own = candidates.filter((node) => node.package_name === projectName);
    const eligible = own.length > 0 ? own : candidates;
    if (eligible.length === 1) resolved.set(name, eligible[0]);
  }

  const sorted = [...resolved.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    resolve: (name) => resolved.get(name),
    all: () => sorted,
  };
}

/** `double_it(amount: integer) -> integer`, with whatever parts the .yml declared. */
export function functionSignature(node: DbtFunctionNode): string {
  const args = (node.arguments ?? [])
    .map((arg) => (arg.data_type ? `${arg.name}: ${arg.data_type}` : arg.name))
    .join(', ');
  const returns = node.returns?.data_type;
  return `${node.name}(${args})${returns ? ` -> ${returns}` : ''}`;
}
