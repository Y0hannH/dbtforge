// Rewriting a `*` as the columns it stands for. Unlike column completion, this writes SQL that will
// be built: a list that is one column short, or in another order, changes the model's output
// without any error to point at it. So every step here answers in full or not at all, and the only
// column lists accepted are the ones whose order is known — the catalog's, or a CTE's own SELECT
// list when every item in it has a readable name.

import type { SourceRef } from './aliasParser';
import type { CteColumn } from './cteColumns';
import { describeOutput, selectListStart, stripDelimiters } from './cteParser';
import { findTopLevelKeyword, skipIgnorable, splitTopLevel } from './scanner';
import type { UnqualifiedOrigin } from './unqualifiedSource';
import { enclosingStatement, singleOrigin } from './unqualifiedSource';

export interface ExpandableStar {
  /** Document offsets of the `*` or `alias.*` token. */
  start: number;
  end: number;
  /** The `alias` of `alias.*`, as written, to qualify each column with. */
  qualifier?: string;
  /** The one table the star reads. */
  origin: UnqualifiedOrigin;
}

export type CommaStyle = 'trailing' | 'leading';

const IDENT = `(?:\\[[^\\]]+\\]|"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)`;
const STAR_TOKEN = new RegExp(`^(?:(${IDENT})\\.)?\\*`);

// Quoting a name is the adapter's business (`"x"`, `` `x` ``, `[x]`), and the wrong quotes are a
// build error at best. Only names that need none are written out.
const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/**
 * The `*` at `offset`, when it is an item of its statement's SELECT list on its own (no
 * `exclude (…)` or `replace (…)` after it) and the one table it reads can be told.
 */
export function findExpandableStar(
  documentText: string,
  offset: number,
): ExpandableStar | undefined {
  const star = findStar(documentText, offset);
  return star?.origin ? { ...star, origin: star.origin } : undefined;
}

/** A `*` under the cursor, whether or not the table it reads could be told. */
export interface StarAtCursor {
  start: number;
  end: number;
  qualifier?: string;
  /** Absent when the star reads more than one table, or a table this can't name. */
  origin?: UnqualifiedOrigin;
}

/**
 * The `*` at `offset`, even when what it reads can't be told — so that the editor can say why
 * there is nothing to offer, rather than "no code actions" on a star that is plainly there.
 */
export function findStar(documentText: string, offset: number): StarAtCursor | undefined {
  const statement = enclosingStatement(documentText, offset);
  if (!statement) return undefined;
  const { text } = statement;
  const cursor = offset - statement.start;

  const items = selectListItems(text);
  const item = items?.find((candidate) => cursor >= candidate.start && cursor <= candidate.end);
  if (!item) return undefined;

  const token = starToken(item.text);
  if (!token) return undefined;
  const start = item.start + token.start;
  const end = item.start + token.end;
  if (cursor < start || cursor > end) return undefined;

  const origin = starOrigin(text, statement.earlierCtes, token.qualifier);
  return {
    start: statement.start + start,
    end: statement.start + end,
    ...(token.qualifier ? { qualifier: token.qualifier } : {}),
    ...(origin ? { origin } : {}),
  };
}

export interface SelectListItem {
  /** Offsets in the statement, the surrounding whitespace and comments included. */
  start: number;
  end: number;
  text: string;
}

/**
 * The items of a statement's first SELECT list, with where each sits. The first SELECT only: a
 * UNION's later branches take their names from it, and a subquery's list is another statement.
 */
export function selectListItems(statement: string): SelectListItem[] | undefined {
  const selectIndex = findTopLevelKeyword(statement, 'select', 0);
  if (selectIndex === -1) return undefined;
  const listStart = selectListStart(statement, selectIndex);
  const fromIndex = findTopLevelKeyword(statement, 'from', listStart);
  if (fromIndex === -1) return undefined;

  const items: SelectListItem[] = [];
  let itemStart = listStart;
  for (const text of splitTopLevel(statement.slice(listStart, fromIndex), ',')) {
    items.push({ start: itemStart, end: itemStart + text.length, text });
    itemStart += text.length + 1;
  }
  return items;
}

/** Whether a SELECT list item is a bare `*` or `alias.*`. */
export function isStarItem(item: string): boolean {
  return starToken(item) !== undefined;
}

/** The star token of a SELECT list item, when the item is nothing else. */
function starToken(item: string): { start: number; end: number; qualifier?: string } | undefined {
  const start = skipIgnorable(item, 0);
  const match = STAR_TOKEN.exec(item.slice(start));
  if (!match) return undefined;
  const end = start + match[0].length;
  // `* exclude (a)`, `* replace (…)`, `* ilike '…'`: not every column survives as itself.
  if (skipIgnorable(item, end) !== item.length) return undefined;
  return { start, end, ...(match[1] ? { qualifier: match[1] } : {}) };
}

function starOrigin(
  statement: string,
  earlierCtes: Parameters<typeof singleOrigin>[1],
  qualifier: string | undefined,
): UnqualifiedOrigin | undefined {
  // A ref()/source(), aliased or not, in the first branch of a UNION or not: the reading the
  // column completion of `my_cte.` already relies on, qualifier included.
  const source = describeOutput(statement).expansion?.source;
  if (source) return source;

  // A CTE of this file, or a table that describeOutput turned down because of another item in the
  // list (a macro, a `* exclude`): neither changes what this `*` reads, so the single-table rule
  // decides.
  const origin = singleOrigin(statement, earlierCtes);
  if (!origin || !qualifier) return origin;
  // Unaliased, a table can only be qualified by its own name — which for a ref() is the relation
  // dbt renders, not anything in the text.
  if (origin.kind !== 'cte') return undefined;
  return stripDelimiters(qualifier).toLowerCase() === origin.cte.name.toLowerCase()
    ? origin
    : undefined;
}

/**
 * The columns a star over `origin` stands for, in order, or undefined when that can't be said
 * in full.
 */
export function starColumns(
  origin: UnqualifiedOrigin,
  catalogColumns: (source: SourceRef) => CteColumn[] | undefined,
): string[] | undefined {
  if (origin.kind !== 'cte') return nonEmpty(catalogColumns(origin)?.map((column) => column.name));

  const { cte } = origin;
  if (cte.unnamed) return undefined;
  if (cte.expansion) {
    // `select *, x` interleaves the catalog's columns with the text's, and where each lands is
    // the warehouse's to say. A CTE that is nothing but the star is the catalog's list as is.
    if (cte.columns.length > 0 || !cte.expansion.source) return undefined;
    return nonEmpty(catalogColumns(cte.expansion.source)?.map((column) => column.name));
  }
  return nonEmpty(cte.columns);
}

function nonEmpty(columns: string[] | undefined): string[] | undefined {
  return columns && columns.length > 0 ? columns : undefined;
}

/**
 * The text replacing the star: one column per line, aligned on the column where the star stood.
 *
 * @param linePrefix the text of the star's line before it, for the indentation
 */
export function formatExpansion(
  columns: string[],
  qualifier: string | undefined,
  linePrefix: string,
  commas: CommaStyle,
): string | undefined {
  if (columns.length === 0 || !columns.every((name) => PLAIN_NAME.test(name))) return undefined;

  const names = columns.map((name) => (qualifier ? `${qualifier}.${name}` : name));
  // Tabs kept as tabs, everything else as a space, so the alignment survives either.
  const indent = linePrefix.replace(/[^\t]/g, ' ');

  if (commas === 'trailing') return names.join(`,\n${indent}`);

  // `, ` sits in the two columns before the names when there is room, so they stay aligned.
  const lead = indent.endsWith('  ') ? `${indent.slice(0, -2)}, ` : `${indent}, `;
  return (
    names[0] +
    names
      .slice(1)
      .map((name) => `\n${lead}${name}`)
      .join('')
  );
}
