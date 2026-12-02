// A model's output columns read off its own SQL, for when catalog.json doesn't have it yet (never
// built, or ephemeral), and where each column is written, for jumping to it from the Columns list.
//
// The list follows the same rule as expanding a `*`: complete and in order, or nothing. A panel
// headed "Columns" that leaves one out would be read as the whole list.

import type { SourceRef } from './aliasParser';
import type { CteColumn } from './cteColumns';
import { describeOutput, extractColumnAlias } from './cteParser';
import { skipIgnorable } from './scanner';
import { findExpandableStar, isStarItem, selectListItems, starColumns } from './starExpansion';
import type { EnclosingStatement } from './unqualifiedSource';
import { enclosingStatement } from './unqualifiedSource';

/** The statement whose SELECT list is the model's output: the final SELECT. */
function finalStatement(documentText: string): EnclosingStatement | undefined {
  return enclosingStatement(documentText, documentText.length);
}

/**
 * The model's output columns as its final SELECT writes them, or undefined when any of them can't
 * be named: an expression with no alias, a macro, a `*` over a join.
 */
export function sqlOutputColumns(
  documentText: string,
  catalogColumns: (source: SourceRef) => CteColumn[] | undefined,
): string[] | undefined {
  const statement = finalStatement(documentText);
  if (!statement) return undefined;

  const output = describeOutput(statement.text);
  if (output.unnamed) return undefined;
  if (!output.expansion) return output.columns.length > 0 ? output.columns : undefined;

  // A `*` beside named columns interleaves two lists in an order only the warehouse knows; a list
  // that is nothing but the `*` is the list of what it reads — typically `select * from final`.
  const items = selectListItems(statement.text);
  if (output.columns.length > 0 || items?.length !== 1) return undefined;
  const star = findExpandableStar(documentText, statement.start + tokenStart(items[0]));
  return star && starColumns(star.origin, catalogColumns);
}

/**
 * Where each output column is written: its item in the final SELECT list, or — when that list is a
 * `*` over a CTE of the file — in that CTE's list, and so on down. Keyed by lower-case name, since
 * the catalog reports the warehouse's casing and the text has the author's.
 */
export function locateOutputColumns(documentText: string): Map<string, number> {
  const located = new Map<string, number>();
  const visited = new Set<number>();
  let statement = finalStatement(documentText);

  while (statement && !visited.has(statement.start)) {
    visited.add(statement.start);
    let next: EnclosingStatement | undefined;

    for (const item of selectListItems(statement.text) ?? []) {
      const offset = statement.start + tokenStart(item);
      const name = extractColumnAlias(item.text);
      if (name !== undefined) {
        // The outer-most mention wins: it is the one that decides the model's output.
        if (!located.has(name.toLowerCase())) located.set(name.toLowerCase(), offset);
      } else if (!next && isStarItem(item.text)) {
        const star = findExpandableStar(documentText, offset);
        if (star?.origin.kind === 'cte') {
          next = enclosingStatement(documentText, star.origin.cte.bodyStart);
        }
      }
    }
    statement = next;
  }

  return located;
}

/** Offset of an item's first token, past the whitespace and comments around the comma. */
function tokenStart(item: { start: number; text: string }): number {
  return item.start + skipIgnorable(item.text, 0);
}
