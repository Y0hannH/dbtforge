// Minimal subset of dbt's manifest.json schema — only the fields dbt Forge actually reads.
// Deliberately not exhaustive: dbt's manifest schema is large and versioned; we only model
// what the features in scope need.

export interface DbtManifest {
  metadata: {
    dbt_schema_version: string;
    project_name: string;
  };
  nodes: Record<string, DbtNode>;
  // dbt always writes it, but a partial or hand-edited manifest can omit it — read like the
  // other sections below, so a missing one means "none" rather than a crash on load.
  sources?: Record<string, DbtSourceNode>;
  // Downstream consumers declared in a .yml (dashboards, notebooks, apps). Kept apart from `nodes`
  // by dbt, and optional here because older manifests do not have the section.
  exposures?: Record<string, DbtExposureNode>;
  // The semantic layer and unit tests, each in a section of its own and each optional: older
  // manifests have none of them. Their ids also sit in `parent_map`/`child_map`.
  unit_tests?: Record<string, DbtSemanticNode>;
  semantic_models?: Record<string, DbtSemanticNode>;
  metrics?: Record<string, DbtSemanticNode>;
  saved_queries?: Record<string, DbtSemanticNode>;
  // User-defined functions, in a section of their own since dbt 1.11. Their ids sit in
  // `parent_map`/`child_map` like any node's.
  functions?: Record<string, DbtFunctionNode>;
  macros?: Record<string, DbtMacroNode>;
  // `{% docs %}` blocks, keyed by unique_id. Present since the manifest schema versions dbt Forge
  // targets; optional here for the same reason macros are — a partial manifest may omit it.
  docs?: Record<string, DbtDocNode>;
  child_map?: Record<string, string[]>;
  parent_map?: Record<string, string[]>;
}

export interface DbtNode {
  unique_id: string;
  resource_type: 'model' | 'test' | 'seed' | 'snapshot' | 'analysis' | string;
  name: string;
  package_name: string;
  path: string; // relative to the package's models dir
  original_file_path: string; // relative to project root
  description?: string;
  // Where dbt builds the relation, as of the target of the last compile — change the target and
  // they change. Absent from a partial manifest, and an ephemeral model has the fields without
  // having a relation at all (its `config.materialized` says so).
  database?: string | null;
  schema?: string | null;
  // Only on a test. `attached_node` is what a generic test is declared on, `file_key_name` the
  // yml section and name it sits under (`models.fct_orders`), and `test_metadata.name` the test as
  // written (`unique`). A singular test — a .sql under tests/ — has none of them.
  attached_node?: string | null;
  file_key_name?: string | null;
  column_name?: string | null;
  test_metadata?: { name?: string; namespace?: string | null } | null;
  // What dbt compares to decide a node is `state:modified`. The checksum is of the file's content;
  // `unrendered_config` is the config as written, before Jinja — see stateComparison.
  checksum?: { name?: string; checksum?: string } | null;
  unrendered_config?: Record<string, unknown> | null;
  // Who may `ref()` a model: `group` names the team it belongs to, `access` is 'private' (that
  // group only), 'protected' (the project, dbt's default) or 'public'. Both are null on a node
  // that declares neither, and absent from older manifests.
  group?: string | null;
  access?: string | null;
  // Model versions share a `name` and differ by `version` (the unique_id ends in `.v<version>`).
  // `latest_version` is what a bare `ref('name')` resolves to; dbt writes it on every version.
  // Both are int, float or string in a yml, hence the union — and null on an unversioned model.
  version?: string | number | null;
  latest_version?: string | number | null;
  // dbt resolves tags from dbt_project.yml, the schema .yml, and in-model config() into the
  // top-level `tags`, but older/partial manifests only carry them under `config.tags` —
  // both are read and unioned rather than trusting one.
  tags?: string[];
  config?: {
    tags?: string[];
    /** 'table' | 'view' | 'incremental' | 'ephemeral' | adapter-specific ones. */
    materialized?: string;
    // Adapter-specific, and read as the free text it is: Snowflake dynamic tables carry either a
    // duration ('3 minutes') or the literal 'downstream', which means "inherit from whatever reads
    // me". dbt records the word, not the inherited value, so the word is what gets shown.
    target_lag?: string;
    // `docs` appears both here and at the top level of the node; which one carries node_color
    // depends on where it was declared, so both are read — see nodeDisplay.
    docs?: DbtDocsConfig;
  };
  docs?: DbtDocsConfig;
  depends_on?: {
    nodes: string[];
    macros?: string[];
  };
  columns?: Record<string, { name: string; description?: string }>;
}

export interface DbtDocsConfig {
  show?: boolean;
  /** Colour declared via `+docs: node_color:` or `config(docs={'node_color': ...})`. */
  node_color?: string | null;
}

export interface DbtMacroNode {
  unique_id: string;
  resource_type: 'macro';
  name: string;
  package_name: string;
  path: string;
  original_file_path: string;
  description?: string;
  arguments?: Array<{ name: string; type?: string; description?: string }>;
  depends_on?: {
    macros?: string[];
  };
}

/** A `{% docs name %} ... {% enddocs %}` block, declared in a .md file. */
export interface DbtDocNode {
  unique_id: string;
  resource_type: 'doc';
  name: string;
  package_name: string;
  path: string;
  original_file_path: string;
  /** The markdown between the tags — what dbt substitutes wherever `doc('name')` appears. */
  block_contents?: string;
}

/** A declared consumer of the project — always a leaf, since nothing can depend on it. */
export interface DbtExposureNode {
  unique_id: string;
  resource_type: 'exposure';
  name: string;
  package_name: string;
  path: string;
  original_file_path: string; // the .yml that declares it
  description?: string;
  /** 'dashboard' | 'notebook' | 'analysis' | 'ml' | 'application'. */
  type?: string;
  maturity?: string;
  url?: string;
  depends_on?: { nodes: string[] };
}

export type SemanticResourceType = 'unit_test' | 'semantic_model' | 'metric' | 'saved_query';

/** The resource types of `DbtSemanticNode`, for telling them from the rest by `resource_type`. */
export const SEMANTIC_RESOURCE_TYPES: ReadonlySet<string> = new Set<SemanticResourceType>([
  'unit_test',
  'semantic_model',
  'metric',
  'saved_query',
]);

/**
 * A unit test, semantic model, metric or saved query. They share one shape because the lineage
 * reads the same few fields from each: where it is declared (always a .yml) and what it depends on.
 * Like an exposure none of them is built, so there is no materialization to read.
 */
export interface DbtSemanticNode {
  unique_id: string;
  resource_type: SemanticResourceType;
  name: string;
  package_name: string;
  path: string;
  original_file_path: string; // the .yml that declares it
  description?: string;
  /** A metric's kind: 'simple' | 'ratio' | 'derived' | 'cumulative' | 'conversion'. */
  type?: string;
  depends_on?: { nodes: string[] };
}

/**
 * A user-defined function. dbt creates it in the warehouse, but it is not a relation: it has no
 * materialization, no columns and no catalog entry, which is why it is not a `DbtNode`.
 */
export interface DbtFunctionNode {
  unique_id: string;
  resource_type: 'function';
  name: string;
  package_name: string;
  path: string; // relative to the package's functions dir
  original_file_path: string; // the .sql, .py or .js holding the body
  description?: string;
  language?: string;
  arguments?: Array<{ name: string; data_type?: string | null; description?: string }> | null;
  returns?: { data_type?: string | null } | null;
  config?: {
    /** 'scalar', 'aggregate'… */
    type?: string | null;
  };
  depends_on?: {
    nodes: string[];
    macros?: string[];
  };
}

/** Anything the lineage graph can draw: `parent_map`/`child_map` carry all of these kinds. */
export type LineageEntity =
  DbtNode | DbtSourceNode | DbtExposureNode | DbtSemanticNode | DbtFunctionNode;

/**
 * Whether it is one of `manifest.nodes`, built by dbt: a model, seed, snapshot, test or analysis. A
 * source, an exposure and the semantic layer are declarations, and a function has a section and a
 * shape of its own. `DbtNode.resource_type` is an open string, so a plain
 * `=== 'source'` check does not narrow the union and this guard does.
 */
export function isBuiltNode(entity: LineageEntity): entity is DbtNode {
  return (
    entity.resource_type !== 'source' &&
    entity.resource_type !== 'exposure' &&
    entity.resource_type !== 'function' &&
    !SEMANTIC_RESOURCE_TYPES.has(entity.resource_type)
  );
}

export interface DbtSourceNode {
  unique_id: string;
  resource_type: 'source';
  name: string; // table name
  // The source's name as written in the .yml, i.e. first arg to source(). It is what the project
  // calls the source, not where the table lives: the warehouse schema is `schema`, and the two
  // differ as soon as a source sets its own `schema:`.
  source_name: string;
  package_name: string;
  original_file_path: string;
  description?: string;
  database?: string | null;
  schema?: string | null;
  tags?: string[];
  config?: { tags?: string[] };
  columns?: Record<string, { name: string; description?: string }>;
}
