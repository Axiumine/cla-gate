// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import path from 'node:path';
import process from 'node:process';
import { expect, test, vi } from 'vitest';
import { runMode, runSoakControl, SOAK_CONTROL_CASES } from './control.ts';
import { MODES } from './modes.ts';

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) } };
}

const EXPECTED: ReadonlyMap<string, number> = new Map([
  ['clean', 0],
  ['leaking', 3],
  ['broken', 2],
]);

test('the control expects a pass, a finding and an error, each from a mode of the soak', () => {
  expect(new Map(SOAK_CONTROL_CASES.map(({ mode, expected }) => [mode, expected]))).toEqual(EXPECTED);
  expect(SOAK_CONTROL_CASES.every(({ mode }) => MODES.has(mode))).toBe(true);
});

test('a soak that behaves passes its control', async () => {
  const lines = io();
  const run = vi.fn((mode: string) => Promise.resolve(EXPECTED.get(mode) ?? -1));
  expect(await runSoakControl({ io: lines.io, run })).toBe(0);
  expect(run.mock.calls.map(([mode]) => mode)).toEqual(['clean', 'leaking', 'broken']);
  expect(lines.err).toEqual([]);
  expect(lines.out).toContain('control leaking: exit code 3, as expected');
  expect(lines.out.at(-1)).toBe('control: the soak fails when it must and passes when it may');
});

test.each([
  ['clean', 3],
  ['leaking', 0],
  // A crash of Node is 1: it is not taken for a finding.
  ['leaking', 1],
  ['broken', 0],
])('the control fails when %s ends in %i, and still runs every case', async (wrong, code) => {
  const lines = io();
  const run = vi.fn((mode: string) => Promise.resolve(mode === wrong ? code : (EXPECTED.get(mode) ?? -1)));
  expect(await runSoakControl({ io: lines.io, run })).toBe(1);
  expect(run).toHaveBeenCalledTimes(3);
  expect(lines.err).toHaveLength(1);
  expect(lines.err[0]).toContain(`control ${wrong}: exit code ${code}, expected ${EXPECTED.get(wrong)}: `);
  expect(lines.out.at(-1)).toBe('control: 1 case(s) wrong');
});

test('a mode runs in a Node of its own with the collector exposed', async () => {
  const run = vi.fn(() => Promise.resolve(3));
  expect(await runMode('leaking', run)).toBe(3);
  expect(run).toHaveBeenCalledExactlyOnceWith(
    process.execPath,
    ['--expose-gc', path.join(import.meta.dirname, 'soak.ts'), 'leaking'],
    {},
  );
});

test('by default the entry is really started, and refuses a mode it does not have', async () => {
  expect(await runMode('no-such-mode')).toBe(2);
});
