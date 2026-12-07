// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// `node --expose-gc scripts/soak/soak.ts <mode>`: runs one mode of modes.ts.
import type { Env } from '../ci/lib/env.ts';
import type { Io } from '../ci/lib/io.ts';
import { type MemoryDeps, settledSample, systemMemory } from './memory.ts';
import { MODES, type Mode } from './modes.ts';
import { EXIT_ERROR, runSoak, type Target } from './runner.ts';

export const USAGE = 'usage: node --expose-gc scripts/soak/soak.ts server | clean | leaking | broken';

export interface CliDeps {
  readonly modes: ReadonlyMap<string, Mode>;
  readonly memory: () => MemoryDeps;
}

/** @returns the exit code of runner.ts. */
export async function runSoakCli(
  args: readonly string[],
  env: Env,
  io: Io,
  deps: CliDeps = { modes: MODES, memory: systemMemory },
): Promise<number> {
  const mode = args.length === 1 ? deps.modes.get(String(args[0])) : undefined;
  if (mode === undefined) {
    io.err(USAGE);
    return EXIT_ERROR;
  }
  const open = async (): Promise<Target> => {
    // Without --expose-gc there is nothing to measure: say so before anything is started.
    deps.memory();
    return mode.open(env, io);
  };
  return runSoak({ io, open, sample: () => settledSample(deps.memory()) }, mode.plan);
}
