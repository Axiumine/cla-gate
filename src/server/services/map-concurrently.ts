// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { joinAll } from './join-all.ts';

// `fn` applied to every item, `concurrency` at a time, the answers in the order of the items. The items are taken in groups:
// a group is started together and the next one only when all of it has answered, so a failure stops the later groups from
// starting. The first failure of a group is the one thrown. The two functions differ in when it is thrown.

/** The groups of `items`, one after the other, each awaited with `wait`. */
async function inGroups<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
  wait: (group: Promise<R>[]) => Promise<R[]>,
): Promise<R[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError('concurrency is a positive integer');
  }
  const answers: R[] = [];
  for (let start = 0; start < items.length; start += concurrency) {
    const group = items.slice(start, start + concurrency);
    // `async`: an `fn` that throws instead of rejecting must not leave the items started before it without a handler.
    answers.push(...(await wait(group.map(async (item) => fn(item)))));
  }
  return answers;
}

/**
 * For reads a person is waiting for: the failure is thrown at once, and what the rest of its group started goes on unwatched.
 * @throws RangeError when `concurrency` is not a positive integer, and whatever `fn` throws.
 */
export function mapConcurrently<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  return inGroups(items, concurrency, fn, (group) => Promise.all(group));
}

/**
 * For background jobs and writes (join-all.ts): the failure is thrown once the rest of its group has settled, so nothing `fn`
 * started is still running when this has resolved or rejected.
 * @throws RangeError when `concurrency` is not a positive integer, and whatever `fn` throws.
 */
export function mapJoined<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  return inGroups(items, concurrency, fn, (group) => joinAll(group));
}
