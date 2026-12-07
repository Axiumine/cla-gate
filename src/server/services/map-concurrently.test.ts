// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { mapConcurrently, mapJoined } from './map-concurrently.ts';

/** The two functions, which share everything but the moment a failure is thrown. */
const MAPS = [
  ['mapConcurrently', mapConcurrently],
  ['mapJoined', mapJoined],
] as const;

test.each(MAPS)('%s: the answers come in the order of the items, whichever finishes first', async (_name, map) => {
  const answers = await map([30, 5, 20, 1], 2, async (milliseconds) => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
    return milliseconds * 2;
  });
  expect(answers).toEqual([60, 10, 40, 2]);
});

test.each(MAPS)(
  '%s: no more than the concurrency runs at once, and a group is started together',
  async (_name, map) => {
    let running = 0;
    let most = 0;
    const started: number[] = [];
    await map([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      started.push(item);
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
    });
    expect(most).toBe(3);
    expect(started).toEqual([1, 2, 3, 4, 5, 6, 7]);
  },
);

test.each(MAPS)('%s: no items is no answers and no call', async (_name, map) => {
  let calls = 0;
  expect(await map([], 4, () => Promise.resolve(++calls))).toEqual([]);
  expect(calls).toBe(0);
});

test.each(MAPS)('%s: after a failure the groups after the failing one are never started', async (_name, map) => {
  const seen: number[] = [];
  const run = map([1, 2, 3, 4, 5, 6], 2, (item) => {
    seen.push(item);
    return item === 3 ? Promise.reject(new Error('third')) : Promise.resolve(item);
  });
  await expect(run).rejects.toThrow('third');
  expect(seen).toEqual([1, 2, 3, 4]);
});

test.each(MAPS)('%s: the first failure of a group is the one thrown', async (_name, map) => {
  const run = map([1, 2], 2, (item) => Promise.reject(new Error(`failed ${item}`)));
  await expect(run).rejects.toThrow('failed 1');
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
  'a concurrency of %s is a RangeError, and nothing runs',
  async (concurrency) => {
    let calls = 0;
    for (const [, map] of MAPS) {
      await expect(map([1], concurrency, () => Promise.resolve(++calls))).rejects.toBeInstanceOf(RangeError);
    }
    expect(calls).toBe(0);
  },
);

/** A run of `map` over three items at once, the second failing as `fail` does and the others held until the test lets go. */
function heldRun(map: typeof mapJoined, fail: (error: Error) => Promise<number>) {
  const held = Promise.withResolvers<number>();
  const failure = new Error('second');
  let over = false;
  const run = map([1, 2, 3], 3, (item) => (item === 2 ? fail(failure) : held.promise));
  const ended = run.catch(() => {
    over = true;
  });
  return { run, ended, failure, held, over: () => over };
}

const rejecting = (error: Error): Promise<number> => Promise.reject(error);

test.each([
  ['rejects', rejecting],
  [
    'throws before it returns a promise',
    (error: Error): Promise<number> => {
      throw error;
    },
  ],
])(
  'mapJoined: when an item %s, the failure is thrown only after the rest of its group has settled',
  async (_how, fail) => {
    const { run, ended, failure, held, over } = heldRun(mapJoined, fail);
    const outcome = expect(run).rejects.toBe(failure);
    await new Promise((resolve) => setImmediate(resolve));
    expect(over()).toBe(false);
    held.resolve(0);
    await Promise.all([outcome, ended]);
    expect(over()).toBe(true);
  },
);

test('mapConcurrently throws the failure at once, while the rest of its group is still running', async () => {
  const { run, ended, failure, held } = heldRun(mapConcurrently, rejecting);
  await expect(run).rejects.toBe(failure);
  await ended;
  held.resolve(0);
});
