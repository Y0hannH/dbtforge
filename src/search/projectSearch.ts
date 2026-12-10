import type { DbtCatalog } from '../index/catalogTypes';
import type { DbtManifest, DbtNode, DbtSourceNode } from '../index/manifestTypes';
import { versionedName } from '../index/modelVersions';
import { isReferenceable } from '../index/refIndex';
import { buildModelSearchItems, describeLocation } from './modelSearch';

export type SearchKind =
  | 'model'
  | 'seed'
  | 'snapshot'
  | 'source'
  | 'schema'
  | 'macro'
  | 'exposure'
  | 'semantic_model'
  | 'metric'
  | 'saved_query'
  | 'column';

/** The heading a kind is listed under while nothing is typed; the picker hides them once it is. */
export type SearchSection =
  | 'Models, seeds and snapshots'
  | 'Sources'
  | 'Schemas'
  | 'Macros'
  | 'Exposures and semantic layer'
  | 'Columns';

export type SearchTarget =
  /** Opens the file that declares it: a model's .sql, a source's or an exposure's .yml. */
  | { type: 'entity'; uniqueId: string }
  /** Opens the owner's file, on the column when the file says where it is. */
  | { type: 'column'; ownerId: string; column: string }
  /** Has no file of its own: choosing it lists the relations built in it. */
  | { type: 'schema'; members: SearchEntry[] };

export interface SearchEntry {
  kind: SearchKind;
  section: SearchSection;
  label: string;
  description: string;
  target: SearchTarget;
}

export interface SearchInput {
  manifest: DbtManifest;
  /** Without one, columns come from the `.yml` alone — the ones nobody documented are missing. */
  catalog?: DbtCatalog;
  /**
   * Packages whose files are installed under `dbt_packages/`. `manifest.macros` is dominated by
   * dbt-core's and the adapter's own macros, which ship with the Python package and have no file
   * to open, so a macro is offered only when it is the project's or one of these.
   */
  vendoredPackages: ReadonlySet<string>;
}

const SECTION_OF_KIND: Record<SearchKind, SearchSection> = {
  model: 'Models, seeds and snapshots',
  seed: 'Models, seeds and snapshots',
  snapshot: 'Models, seeds and snapshots',
  source: 'Sources',
  schema: 'Schemas',
  macro: 'Macros',
  exposure: 'Exposures and semantic layer',
  semantic_model: 'Exposures and semantic layer',
  metric: 'Exposures and semantic layer',
  saved_query: 'Exposures and semantic layer',
  column: 'Columns',
};

/**
 * Everything the search offers, in the order it is listed while nothing is typed: the project's
 * models, seeds and snapshots, then its sources, the schemas they are built in, macros, and the
 * declarations on top (exposures, semantic models, metrics, saved queries), and the columns last.
 *
 * Tests, unit tests and analyses are left out: a generated test name is noise, and nobody opens a
 * `not_null_orders_id` to read it.
 *
 * Everything here is read from the manifest and the catalog, so it only says what dbt said at the
 * last compile — the schema in particular is the one of that run's target.
 */
export function buildSearchEntries(input: SearchInput): SearchEntry[] {
  const { manifest, catalog, vendoredPackages } = input;
  const projectName = manifest.metadata.project_name;
  const nodes = Object.values(manifest.nodes);
  const sources = Object.values(manifest.sources ?? {});

  // What a schema lists when it is chosen: the very entries the search shows for them.
  const entryByUniqueId = new Map<string, SearchEntry>();

  const models: SearchEntry[] = [];
  for (const item of buildModelSearchItems(nodes, projectName)) {
    // buildModelSearchItems keeps only what isReferenceable() accepts: a model, seed or snapshot.
    const kind = item.resourceType as SearchKind;
    const entry: SearchEntry = {
      kind,
      section: SECTION_OF_KIND[kind],
      label: item.label,
      description: item.description,
      target: { type: 'entity', uniqueId: item.uniqueId },
    };
    models.push(entry);
    entryByUniqueId.set(item.uniqueId, entry);
  }

  const sourceEntries: SearchEntry[] = [];
  for (const source of sources) {
    const entry: SearchEntry = {
      kind: 'source',
      section: SECTION_OF_KIND.source,
      label: sourceLabel(source),
      description: `source · ${describeLocation(source, projectName)}`,
      target: { type: 'entity', uniqueId: source.unique_id },
    };
    sourceEntries.push(entry);
    entryByUniqueId.set(source.unique_id, entry);
  }
  sourceEntries.sort(byLabel);

  return [
    ...models,
    ...sourceEntries,
    ...schemaEntries(nodes, sources, entryByUniqueId),
    ...macroEntries(manifest, vendoredPackages),
    ...declarationEntries(manifest, projectName),
    ...columnEntries(nodes, sources, catalog),
  ];
}

function sourceLabel(source: DbtSourceNode): string {
  return `${source.source_name}.${source.name}`;
}

function byLabel(a: SearchEntry, b: SearchEntry): number {
  return a.label.localeCompare(b.label) || a.description.localeCompare(b.description);
}

/**
 * One entry per database + schema, holding what is built in it. Grouped on the node's `schema`,
 * never on a source's `source_name`: the two are different things and only the first is where the
 * table lives.
 *
 * An ephemeral model is a CTE inlined into whatever reads it and has no relation to list, and a
 * node whose manifest carries no schema says nothing about where it is built — both are skipped
 * rather than filed under an empty name.
 */
function schemaEntries(
  nodes: readonly DbtNode[],
  sources: readonly DbtSourceNode[],
  entryByUniqueId: ReadonlyMap<string, SearchEntry>,
): SearchEntry[] {
  const groups = new Map<string, { database?: string; schema: string; members: SearchEntry[] }>();

  const add = (
    uniqueId: string,
    database: string | null | undefined,
    schema: string | null | undefined,
  ): void => {
    const member = entryByUniqueId.get(uniqueId);
    if (!member || !schema) return;
    const key = `${database ?? ''}\u0000${schema}`;
    const group = groups.get(key) ?? {
      ...(database ? { database } : {}),
      schema,
      members: [],
    };
    group.members.push(member);
    groups.set(key, group);
  };

  for (const node of nodes) {
    if (!isReferenceable(node) || node.config?.materialized === 'ephemeral') continue;
    add(node.unique_id, node.database, node.schema);
  }
  for (const source of sources) add(source.unique_id, source.database, source.schema);

  return [...groups.values()]
    .map((group): SearchEntry => ({
      kind: 'schema',
      section: SECTION_OF_KIND.schema,
      label: group.schema,
      description: [
        'schema',
        group.database,
        `${group.members.length} ${group.members.length === 1 ? 'relation' : 'relations'}`,
      ]
        .filter(Boolean)
        .join(' · '),
      target: { type: 'schema', members: [...group.members].sort(byLabel) },
    }))
    .sort(byLabel);
}

/**
 * A call is written `dbt_utils.star(...)` for a package's macro and bare for the project's own,
 * so the label is written the same way: typing what the call looks like finds it.
 */
function macroEntries(manifest: DbtManifest, vendoredPackages: ReadonlySet<string>): SearchEntry[] {
  const projectName = manifest.metadata.project_name;
  return Object.values(manifest.macros ?? {})
    .filter(
      (macro) => macro.package_name === projectName || vendoredPackages.has(macro.package_name),
    )
    .map((macro): SearchEntry => ({
      kind: 'macro',
      section: SECTION_OF_KIND.macro,
      label:
        macro.package_name === projectName ? macro.name : `${macro.package_name}.${macro.name}`,
      description: `macro · ${describeLocation(macro, projectName)}`,
      target: { type: 'entity', uniqueId: macro.unique_id },
    }))
    .sort(byLabel);
}

/** What the .yml declares on top of the models. Each one is opened at its file, not at a line. */
function declarationEntries(manifest: DbtManifest, projectName: string): SearchEntry[] {
  const sections: Array<[SearchKind, Record<string, DeclaredEntity> | undefined]> = [
    ['exposure', manifest.exposures],
    ['semantic_model', manifest.semantic_models],
    ['metric', manifest.metrics],
    ['saved_query', manifest.saved_queries],
  ];

  return sections
    .flatMap(([kind, declared]) =>
      Object.values(declared ?? {}).map((entity): SearchEntry => ({
        kind,
        section: SECTION_OF_KIND[kind],
        label: entity.name,
        // The exposure's type (dashboard, …) or the metric's (ratio, …) tells two same-named
        // things apart better than the folder does, so it comes before it.
        description: [kind.replace('_', ' '), entity.type, describeLocation(entity, projectName)]
          .filter(Boolean)
          .join(' · '),
        target: { type: 'entity', uniqueId: entity.unique_id },
      })),
    )
    .sort(byLabel);
}

interface DeclaredEntity {
  unique_id: string;
  name: string;
  package_name: string;
  original_file_path: string;
  type?: string;
}

/**
 * One entry per column of each model, seed, snapshot and source — the same name on a hundred
 * tables is a hundred entries, which is what answers "where does `customer_id` appear".
 *
 * A table's columns are the union of what the catalog saw in the warehouse and what the .yml
 * documents, matched ignoring case: the catalog's spelling and type win, since that is the table
 * as downstream models read it, and a column only the .yml knows (not built yet) is still listed.
 */
function columnEntries(
  nodes: readonly DbtNode[],
  sources: readonly DbtSourceNode[],
  catalog: DbtCatalog | undefined,
): SearchEntry[] {
  const owners: Array<{
    uniqueId: string;
    label: string;
    documented: ReadonlyArray<{ name: string }>;
    built: ReadonlyArray<{ name: string; type?: string }>;
  }> = [];

  for (const node of nodes) {
    if (!isReferenceable(node)) continue;
    owners.push({
      uniqueId: node.unique_id,
      label: versionedName(node),
      documented: Object.values(node.columns ?? {}),
      built: Object.values(catalog?.nodes?.[node.unique_id]?.columns ?? {}),
    });
  }
  for (const source of sources) {
    owners.push({
      uniqueId: source.unique_id,
      label: sourceLabel(source),
      documented: Object.values(source.columns ?? {}),
      built: Object.values(catalog?.sources?.[source.unique_id]?.columns ?? {}),
    });
  }

  const entries: SearchEntry[] = [];
  for (const owner of owners) {
    const columns = new Map<string, { name: string; type?: string }>();
    for (const column of owner.built) columns.set(column.name.toLowerCase(), column);
    for (const column of owner.documented) {
      if (!columns.has(column.name.toLowerCase())) columns.set(column.name.toLowerCase(), column);
    }
    for (const column of columns.values()) {
      entries.push({
        kind: 'column',
        section: SECTION_OF_KIND.column,
        label: column.name,
        description: ['column', owner.label, column.type].filter(Boolean).join(' · '),
        target: { type: 'column', ownerId: owner.uniqueId, column: column.name },
      });
    }
  }
  return entries.sort(byLabel);
}
