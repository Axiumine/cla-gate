// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni

// The fewest removed and added lines that turn one list of lines into another: the greedy algorithm of Eugene W. Myers, "An
// O(ND) Difference Algorithm and Its Variations" (1986). It is written here, and not taken from a package, because the screen
// needs nothing else of one (docs/toolchain.md).
//
// The picture behind it is a grid with the older lines across and the newer lines down. A step to the right removes an older line,
// a step down adds a newer one, and a diagonal step, free, keeps a line that both have. The diagonal of a place is its column minus
// its row. After `n` edits a path stands on one of the n + 1 diagonals -n, -n + 2 ... n, so a round of the search is a list of n + 1
// columns: entry `i` is the furthest column that n edits reach on diagonal 2i - n. Entry `i` of a round follows from two entries of
// the round before: from `i` by adding a line, from `i - 1` by removing one.

/** How a line stands between the two lists: it is in both, only in the older one (removed) or only in the newer one (added). */
export type LineKind = 'same' | 'removed' | 'added';

export interface Edit {
  readonly kind: LineKind;
  readonly line: string;
}

interface Lists {
  readonly older: readonly string[];
  readonly newer: readonly string[];
}

type Round = readonly number[];

interface Place {
  readonly column: number;
  readonly row: number;
}

/** The last edit of a path: whether it added a line (else it removed one), and the column the path stands on right after it. */
interface LastEdit {
  readonly adds: boolean;
  readonly column: number;
}

/** The better of the two ways to entry `i` of the round after `before`. The way that is not there counts as column -1, so the other one wins. */
function lastEdit(before: Round, i: number): LastEdit {
  const byRemoving = before[i - 1] ?? -1;
  const byAdding = before.at(i) ?? -1;
  return byRemoving < byAdding ? { adds: true, column: byAdding } : { adds: false, column: byRemoving + 1 };
}

/** The column at the end of the lines that both lists have from `column` on, on this diagonal. */
function slide({ older, newer }: Lists, column: number, diagonal: number): number {
  let end = column;
  while (end < older.length && older.at(end) === newer[end - diagonal]) {
    end += 1;
  }
  return end;
}

/** The rounds of the search up to the one that reaches the end of both lists, or `undefined` when `maxEdits` edits do not. */
function search(lists: Lists, maxEdits: number): Round[] | undefined {
  const { length } = lists.older;
  const rounds: Round[] = [];
  let before: Round = [];
  for (let edits = 0; edits <= maxEdits; edits += 1) {
    const from = before;
    const round = Array.from({ length: edits + 1 }, (_, i) => slide(lists, lastEdit(from, i).column, 2 * i - edits));
    rounds.push(round);
    // The end of both lists is on the diagonal (older lines minus newer lines), which only every other round has an entry for.
    const atEnd = round[(length - lists.newer.length + edits) / 2] ?? -1;
    if (atEnd >= length) {
      return rounds;
    }
    before = round;
  }
  return undefined;
}

/** What the last edit did, on the row the path stands on right after it. The start of the path has no edit before it. */
function changeOf({ older, newer }: Lists, last: LastEdit, row: number): Edit[] {
  const kind = last.adds ? 'added' : 'removed';
  const line = last.adds ? newer[row - 1] : older[last.column - 1];
  return line === undefined ? [] : [{ kind, line }];
}

/** The end of a path, from its last edit on: that edit, the lines kept after it, and the place the path stood on before it. */
function lastStretch(lists: Lists, before: Round, edits: number, end: Place): { edits: Edit[]; start: Place } {
  const last = lastEdit(before, (end.column - end.row + edits) / 2);
  const row = end.row - (end.column - last.column);
  const kept = lists.older.slice(last.column, end.column).map((line): Edit => ({ kind: 'same', line }));
  return {
    edits: [...changeOf(lists, last, row), ...kept],
    start: last.adds ? { column: last.column, row: row - 1 } : { column: last.column - 1, row },
  };
}

/**
 * The lines of the two lists in reading order with the fewest lines removed and added, or `undefined` when that takes more than
 * `maxEdits` of them. The search takes about `maxEdits` squared steps at most, besides reading the lines both lists have.
 */
export function shortestEdit(older: readonly string[], newer: readonly string[], maxEdits: number): Edit[] | undefined {
  const lists = { older, newer };
  const rounds = search(lists, maxEdits);
  if (rounds === undefined) {
    return undefined;
  }
  const backwards: Edit[][] = [];
  let end: Place = { column: older.length, row: newer.length };
  for (let edits = rounds.length - 1; edits >= 0; edits -= 1) {
    const stretch = lastStretch(lists, rounds[edits - 1] ?? [], edits, end);
    backwards.push(stretch.edits);
    end = stretch.start;
  }
  return backwards.toReversed().flat();
}
