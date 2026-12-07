// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { EXIT_CLEAN, EXIT_ERROR, EXIT_GROWING, type RunnerDeps, runSoak, type Target } from './runner.ts';

const PLAN = { rounds: 10, warmup: 2, maxSlope: 1024 };
const MIB = 1024 * 1024;

/** A target that records what it is asked to do, and samples that follow `objects`. */
function world(objects: (round: number) => number, target: Partial<Target> = {}) {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let sampled = 0;
  const deps: RunnerDeps = {
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    open: () =>
      Promise.resolve({
        round: (index) => {
          calls.push(`round ${index}`);
          return target.round?.(index) ?? Promise.resolve();
        },
        close: () => {
          calls.push('close');
          return target.close?.() ?? Promise.resolve();
        },
      }),
    sample: () => {
      calls.push('sample');
      const value = objects(sampled);
      sampled += 1;
      return Promise.resolve({ objects: value, external: 2 * MIB });
    },
  };
  return { deps, calls, out, err };
}

test('every round is followed by a sample, then the target is closed and the series judged', async () => {
  const { deps, calls, out, err } = world(() => 3 * MIB);
  expect(await runSoak(deps, PLAN)).toBe(EXIT_CLEAN);
  const rounds = Array.from({ length: 10 }, (_, index) => [`round ${index}`, 'sample']).flat();
  expect(calls).toEqual([...rounds, 'close']);
  expect(out[0]).toBe('round 1/10: objects 3.00 MiB, external 2.00 MiB');
  expect(out[9]).toBe('round 10/10: objects 3.00 MiB, external 2.00 MiB');
  expect(out[10]).toBe('objects: 0.0 KiB per round, 0.0 KiB in the later half (limit 1.0 KiB, 8 rounds judged): ok');
  expect(err).toEqual([]);
});

test('objects that keep growing give their own exit code, which is not the one of a crash', async () => {
  const { deps, out } = world((round) => 3 * MIB + 2048 * round);
  expect(await runSoak(deps, PLAN)).toBe(EXIT_GROWING);
  expect(out.at(-1)).toBe(
    'objects: 2.0 KiB per round, 2.0 KiB in the later half (limit 1.0 KiB, 8 rounds judged): KEEPS GROWING',
  );
  expect([EXIT_CLEAN, EXIT_ERROR, EXIT_GROWING]).toEqual([0, 2, 3]);
});

test('a round that fails ends the run in the error code, with the target closed', async () => {
  const { deps, calls, err } = world(() => 0, {
    round: (index) => (index === 1 ? Promise.reject(new Error('the jobs did not finish')) : Promise.resolve()),
  });
  expect(await runSoak(deps, PLAN)).toBe(EXIT_ERROR);
  expect(calls).toEqual(['round 0', 'sample', 'round 1', 'close']);
  expect(err).toEqual(['soak: the run failed: the jobs did not finish']);
});

test('a target that cannot be opened or closed is an error, not a verdict', async () => {
  const unopened = world(() => 0);
  const code = await runSoak({ ...unopened.deps, open: () => Promise.reject(new Error('no database')) }, PLAN);
  expect(code).toBe(EXIT_ERROR);
  expect(unopened.err).toEqual(['soak: the run failed: no database']);

  const unclosed = world(() => 0, { close: () => Promise.reject(new Error('still busy')) });
  expect(await runSoak(unclosed.deps, PLAN)).toBe(EXIT_ERROR);
  expect(unclosed.err).toEqual(['soak: the run failed: still busy']);
});

test('a close that fails after a failed round does not hide why the round failed', async () => {
  const { deps, err } = world(() => 0, {
    round: () => Promise.reject(new Error('the jobs did not finish')),
    close: () => Promise.reject(new Error('still busy')),
  });
  expect(await runSoak(deps, PLAN)).toBe(EXIT_ERROR);
  expect(err).toEqual(['soak: closing failed too: still busy', 'soak: the run failed: the jobs did not finish']);
});

test('a plan with too few rounds to judge is an error', async () => {
  const { deps, err } = world(() => 0);
  expect(await runSoak(deps, { ...PLAN, rounds: 5 })).toBe(EXIT_ERROR);
  expect(err[0]).toContain('are too few');
});
