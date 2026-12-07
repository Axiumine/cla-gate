// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test, vi } from 'vitest';
import { GC_PASSES, settledSample, systemMemory } from './memory.ts';

const space = (space_name: string, space_used_size: number) => ({ space_name, space_used_size });

test('a sample is the object bytes, without the spaces of compiled code, and the external memory', async () => {
  const sample = await settledSample({
    gc: () => undefined,
    spaces: () => [
      space('new_space', 1),
      space('old_space', 20),
      space('large_object_space', 300),
      space('code_space', 4000),
      space('code_large_object_space', 4000),
      space('trusted_space', 4000),
      space('trusted_large_object_space', 4000),
    ],
    usage: () => ({ external: 7 }),
  });
  expect(sample).toEqual({ objects: 321, external: 7 });
});

test('the memory is read only after every collection, each in a turn of its own', async () => {
  const order: string[] = [];
  let turns = 0;
  const tick = (): void => {
    turns += 1;
    setImmediate(tick);
  };
  const timer = setImmediate(tick);
  const seen: number[] = [];
  await settledSample({
    gc: () => {
      order.push('gc');
      seen.push(turns);
    },
    spaces: () => {
      order.push('read');
      return [];
    },
    usage: () => ({ external: 0 }),
  });
  clearImmediate(timer);
  expect(order).toEqual([...Array.from({ length: GC_PASSES }, () => 'gc'), 'read']);
  expect(new Set(seen).size).toBe(GC_PASSES);
});

test('the real memory is read with the collector it is given', async () => {
  const gc = vi.fn();
  const sample = await settledSample(systemMemory(gc));
  expect(gc).toHaveBeenCalledTimes(GC_PASSES);
  expect(sample.objects).toBeGreaterThan(1024 * 1024);
  expect(sample.external).toBeGreaterThan(0);
});

test('a process without the collector exposed is refused', () => {
  // The test run is not started with the flag, so the default finds no collector.
  expect(() => systemMemory()).toThrow('start Node with --expose-gc');
});
