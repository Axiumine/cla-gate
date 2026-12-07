// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test, vi } from 'vitest';
import { runSoakCli, USAGE } from './cli.ts';
import { systemMemory } from './memory.ts';
import { MODES } from './modes.ts';
import { EXIT_CLEAN, EXIT_ERROR } from './runner.ts';

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) } };
}

const memory = () => systemMemory(() => undefined);

test('the modes are the soak and the three cases of its control, and they are judged by the same limit', () => {
  expect([...MODES.keys()]).toEqual(['server', 'clean', 'leaking', 'broken']);
  expect(MODES.get('server')?.plan).toEqual({ rounds: 40, warmup: 10, maxSlope: 16 * 1024 });
  expect(MODES.get('leaking')?.plan).toEqual(MODES.get('clean')?.plan);
});

test.each([[[]], [['nothing']], [['clean', 'leaking']]])(
  'the arguments %j are refused with the usage',
  async (args) => {
    const lines = io();
    expect(await runSoakCli(args, {}, lines.io)).toBe(EXIT_ERROR);
    expect(lines.err).toEqual([USAGE]);
  },
);

test('without --expose-gc nothing is started', async () => {
  const open = vi.fn();
  const lines = io();
  const modes = new Map([['server', { plan: { rounds: 10, warmup: 2, maxSlope: 1 }, open }]]);
  // The test run is not started with the flag, so the real function finds no collector.
  expect(await runSoakCli(['server'], {}, lines.io, { modes, memory: () => systemMemory() })).toBe(EXIT_ERROR);
  expect(lines.err[0]).toContain('--expose-gc');
  expect(open).not.toHaveBeenCalled();
});

test('a mode is opened with the environment and its rounds are sampled with the collector', async () => {
  const gc = vi.fn<() => void>();
  const lines = io();
  const round = vi.fn(() => Promise.resolve());
  const open = vi.fn(() => Promise.resolve({ round, close: () => Promise.resolve() }));
  const modes = new Map([['clean', { plan: { rounds: 10, warmup: 2, maxSlope: 64 * 1024 * 1024 }, open }]]);
  const env = { MARK: 'env' };
  expect(await runSoakCli(['clean'], env, lines.io, { modes, memory: () => systemMemory(gc) })).toBe(EXIT_CLEAN);
  expect(open).toHaveBeenCalledExactlyOnceWith(env, lines.io);
  expect(round).toHaveBeenCalledTimes(10);
  expect(gc.mock.calls.length).toBeGreaterThanOrEqual(10);
  expect(lines.out.at(-1)).toContain('8 rounds judged): ok');
});

test('the soak without a PostgreSQL URL is an error', async () => {
  const lines = io();
  expect(await runSoakCli(['server'], {}, lines.io, { modes: MODES, memory })).toBe(EXIT_ERROR);
  expect(lines.err[0]).toContain('DATABASE_URL is empty');
});

test('the broken case ends in the error code, because its jobs are never worked', async () => {
  const lines = io();
  expect(await runSoakCli(['broken'], {}, lines.io, { modes: MODES, memory })).toBe(EXIT_ERROR);
  expect(lines.err).toEqual(['soak: the run failed: the jobs did not finish: of 20, 0 processed, 0 judged']);
});

test.each(['clean', 'leaking'])('the %s case is a real server that completes a round', async (name) => {
  const target = await MODES.get(name)?.open({}, io().io);
  try {
    await expect(target?.round(0)).resolves.toBeUndefined();
  } finally {
    await target?.close();
  }
});
