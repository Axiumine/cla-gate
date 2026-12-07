// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The guard against a soak that silently finds nothing (as `yarn leaks:control` is for the browser): the real entry runs three
// modes in child processes, and the exit code each one gives is compared with the one it must give.
import path from 'node:path';
import process from 'node:process';
import type { Io } from '../ci/lib/io.ts';
import { runChild } from '../dev/lib/child-runner.ts';
import { EXIT_CLEAN, EXIT_ERROR, EXIT_GROWING } from './runner.ts';

export interface SoakControlCase {
  /** The mode of modes.ts. */
  readonly mode: string;
  readonly expected: number;
  /** What it means for the soak when the exit code is anything else. */
  readonly ifWrong: string;
}

export const SOAK_CONTROL_CASES: readonly SoakControlCase[] = [
  {
    mode: 'clean',
    expected: EXIT_CLEAN,
    ifWrong: 'the server as it is fails the soak, so either it leaks or the thresholds are too low',
  },
  {
    mode: 'leaking',
    expected: EXIT_GROWING,
    ifWrong: 'a server that keeps every log line it writes is not reported: the soak is blind to leaks',
  },
  {
    mode: 'broken',
    expected: EXIT_ERROR,
    ifWrong: 'jobs that are never worked do not end in the error code: a soak that does nothing could pass',
  },
];

const ENTRY = path.join(import.meta.dirname, 'soak.ts');

/** Runs one mode of the soak in a Node process of its own, with the collector exposed. */
export const runMode = (mode: string, run = runChild): Promise<number> =>
  run(process.execPath, ['--expose-gc', ENTRY, mode], {});

export interface SoakControlDeps {
  readonly io: Io;
  readonly run: (mode: string) => Promise<number>;
}

/** 0 when every case gave its expected exit code; 1 otherwise. Runs all cases either way, so one report shows every problem. */
export async function runSoakControl({ io, run }: SoakControlDeps): Promise<number> {
  let wrong = 0;
  for (const { mode, expected, ifWrong } of SOAK_CONTROL_CASES) {
    io.out(`control ${mode}: running`);
    const code = await run(mode);
    if (code === expected) {
      io.out(`control ${mode}: exit code ${code}, as expected`);
    } else {
      wrong += 1;
      io.err(`control ${mode}: exit code ${code}, expected ${expected}: ${ifWrong}`);
    }
  }
  io.out(
    wrong === 0 ? 'control: the soak fails when it must and passes when it may' : `control: ${wrong} case(s) wrong`,
  );
  return wrong === 0 ? 0 : 1;
}
