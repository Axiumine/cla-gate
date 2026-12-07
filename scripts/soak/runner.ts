// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The loop of the soak: open the target, run its rounds, take a sample after each and judge the series.
import { messageOf } from '../ci/lib/errors.ts';
import type { Io } from '../ci/lib/io.ts';
import { type Criteria, judgeGrowth, type Verdict } from './judge.ts';
import type { Sample } from './memory.ts';

/**
 * Nothing grew, the run cannot be trusted either way, or something keeps growing. A finding is not 1: Node ends with 1 when
 * it crashes, and the control would take a crash of the leaking run for a detection.
 */
export const EXIT_CLEAN = 0;
export const EXIT_ERROR = 2;
export const EXIT_GROWING = 3;

/** What is soaked: a running application and the load of one round on it. */
export interface Target {
  /** Runs one round and resolves when all of its work is done; rejects when any of it did not happen as expected. */
  readonly round: (index: number) => Promise<void>;
  readonly close: () => Promise<void>;
}

/** How many rounds run, and how the object bytes sampled after them are judged. */
export interface Plan extends Criteria {
  readonly rounds: number;
}

export interface RunnerDeps {
  readonly io: Io;
  readonly open: () => Promise<Target>;
  readonly sample: () => Promise<Sample>;
}

const mib = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
const kib = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`;

async function collect(deps: RunnerDeps, target: Target, rounds: number): Promise<Sample[]> {
  const samples: Sample[] = [];
  for (let index = 0; index < rounds; index += 1) {
    await target.round(index);
    const sample = await deps.sample();
    samples.push(sample);
    deps.io.out(`round ${index + 1}/${rounds}: objects ${mib(sample.objects)}, external ${mib(sample.external)}`);
  }
  return samples;
}

/** Opens the target, runs every round and closes it, also when a round failed: that failure stays the one reported. */
async function soak(deps: RunnerDeps, rounds: number): Promise<Sample[]> {
  const target = await deps.open();
  const samples = await collect(deps, target, rounds).catch(async (error: unknown) => {
    await target.close().catch((closing: unknown) => {
      deps.io.err(`soak: closing failed too: ${messageOf(closing)}`);
    });
    throw error;
  });
  await target.close();
  return samples;
}

function verdictLine(maxSlope: number, verdict: Verdict): string {
  const growth = `${kib(verdict.slope)} per round, ${kib(verdict.lateSlope)} in the later half`;
  const word = verdict.growing ? 'KEEPS GROWING' : 'ok';
  return `objects: ${growth} (limit ${kib(maxSlope)}, ${verdict.judged} rounds judged): ${word}`;
}

/** @returns {@link EXIT_CLEAN}, {@link EXIT_GROWING} or {@link EXIT_ERROR}; it never throws. */
export async function runSoak(deps: RunnerDeps, plan: Plan): Promise<number> {
  try {
    const samples = await soak(deps, plan.rounds);
    const verdict = judgeGrowth(
      samples.map((sample) => sample.objects),
      plan,
    );
    deps.io.out(verdictLine(plan.maxSlope, verdict));
    return verdict.growing ? EXIT_GROWING : EXIT_CLEAN;
  } catch (error) {
    deps.io.err(`soak: the run failed: ${messageOf(error)}`);
    return EXIT_ERROR;
  }
}
