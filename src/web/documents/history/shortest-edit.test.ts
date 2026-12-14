// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { type Edit, shortestEdit } from './shortest-edit.ts';

// E18-S11: the search for the fewest removed and added lines, against answers that were worked out another way.

const ENOUGH = 1000;
const MARK = new Map([
  ['same', ' '],
  ['removed', '-'],
  ['added', '+'],
]);

/** The edits as one string each: ` line`, `-line` or `+line`. */
const marks = (edits: readonly Edit[] | undefined) => edits?.map(({ kind, line }) => `${MARK.get(kind) ?? '?'}${line}`);

/** The lines of one side: what the edits keep, with what they remove (the older list) or add (the newer one). */
const side = (edits: readonly Edit[], changed: 'removed' | 'added') =>
  edits.filter(({ kind }) => kind === 'same' || kind === changed).map(({ line }) => line);

/** How many lines the longest common subsequence has, by the textbook table: the most lines any diff can keep. */
function mostKept(older: readonly string[], newer: readonly string[]): number {
  let above = newer.map(() => 0);
  for (const line of older) {
    const row: number[] = [];
    for (const [at, other] of newer.entries()) {
      const diagonal = above[at - 1] ?? 0;
      row.push(line === other ? diagonal + 1 : Math.max(above.at(at) ?? 0, row[at - 1] ?? 0));
    }
    above = row;
  }
  return above.at(-1) ?? 0;
}

/** Every list of at most `length` lines out of `a` and `b`. */
function everyList(length: number): string[][] {
  if (length === 0) {
    return [[]];
  }
  const shorter = everyList(length - 1);
  const longest = shorter.filter((list) => list.length === length - 1);
  return [
    ...shorter,
    ...longest.flatMap((list) => [
      [...list, 'a'],
      [...list, 'b'],
    ]),
  ];
}

test('the example of the paper, ABCABBA to CBABAC, takes five edits and these are they', () => {
  expect(marks(shortestEdit('A B C A B B A'.split(' '), 'C B A B A C'.split(' '), ENOUGH))).toEqual([
    '-A',
    '-B',
    ' C',
    '+B',
    ' A',
    ' B',
    '-B',
    ' A',
    '+C',
  ]);
});

test('a line that changes is removed first and added after', () => {
  expect(marks(shortestEdit(['a', 'b', 'c'], ['a', 'x', 'c'], ENOUGH))).toEqual([' a', '-b', '+x', ' c']);
});

test('an empty list is all added or all removed, and two empty lists have no edit', () => {
  expect(marks(shortestEdit([], ['a', 'b'], ENOUGH))).toEqual(['+a', '+b']);
  expect(marks(shortestEdit(['a', 'b'], [], ENOUGH))).toEqual(['-a', '-b']);
  expect(shortestEdit([], [], ENOUGH)).toEqual([]);
});

test('every pair of short lists gives back both lists, and keeps as many lines as any diff can', () => {
  const lists = everyList(5);
  expect(lists).toHaveLength(63);
  for (const older of lists) {
    for (const newer of lists) {
      const edits = shortestEdit(older, newer, ENOUGH) ?? [];
      expect(side(edits, 'removed')).toEqual(older);
      expect(side(edits, 'added')).toEqual(newer);
      expect(edits.filter(({ kind }) => kind === 'same')).toHaveLength(mostKept(older, newer));
    }
  }
});

test('the limit counts removed and added lines together: as many as the limit are found, one more is given up', () => {
  expect(marks(shortestEdit(['a', 'b'], ['a', 'x'], 2))).toEqual([' a', '-b', '+x']);
  expect(shortestEdit(['a', 'b'], ['a', 'x'], 1)).toBeUndefined();
  expect(marks(shortestEdit(['a'], ['a'], 0))).toEqual([' a']);
  expect(shortestEdit(['a'], [], 0)).toBeUndefined();
});
