// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The judgement of the server memory soak (docs/quality-gates.md, Memory leaks): whether the memory retained after each
// round keeps growing. Pure: numbers in, a verdict out. One sample is the memory left after a forced collection at the end
// of a round, so it is what the process holds on to, plus noise.
//
// The slope is Theil and Sen's: the median of the slopes between every pair of samples, which a few odd samples cannot move.
// It is taken twice, over all judged rounds and over their later half, and a series grows only when both are above the limit.
// One step (something allocated once, late) lifts the first at most, because the rounds after it are flat; a warm-up that is
// still levelling off lifts the first more than the second; a leak lifts both by the same amount.

/** The fewest samples after the warm-up that a verdict may rest on. */
export const MIN_JUDGED = 8;

export interface Criteria {
  /** Rounds at the start whose samples are not judged: caches fill, pools open and V8 compiles. */
  readonly warmup: number;
  /** Bytes per round. A series that grows faster than this, both over all judged rounds and over their later half, leaks. */
  readonly maxSlope: number;
}

export interface Verdict {
  readonly growing: boolean;
  /** Bytes per round over all judged samples. */
  readonly slope: number;
  /** Bytes per round over the later half of them. */
  readonly lateSlope: number;
  /** How many samples were judged. */
  readonly judged: number;
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const upper = Math.floor(sorted.length / 2);
  const lower = Math.ceil(sorted.length / 2) - 1;
  return (Number(sorted.at(lower)) + Number(sorted.at(upper))) / 2;
}

/** The median slope between every two samples, in units per step. Needs two samples or more. */
export function theilSenSlope(values: readonly number[]): number {
  const slopes = values.flatMap((from, start) =>
    values.slice(start + 1).map((to, distance) => (to - from) / (distance + 1)),
  );
  return median(slopes);
}

/**
 * Whether the series keeps growing.
 * @param samples one number per round, in order.
 * @param criteria how many first rounds are warm-up and are dropped, and the growth per round that is still accepted.
 * @throws RangeError when fewer than {@link MIN_JUDGED} samples are left after the warm-up, so that a run that is too short
 * is an error and never a pass.
 */
export function judgeGrowth(samples: readonly number[], criteria: Criteria): Verdict {
  const judged = samples.slice(criteria.warmup);
  if (judged.length < MIN_JUDGED) {
    throw new RangeError(
      `${judged.length} samples after a warm-up of ${criteria.warmup} rounds are too few: ${MIN_JUDGED} are needed`,
    );
  }
  const slope = theilSenSlope(judged);
  const lateSlope = theilSenSlope(judged.slice(Math.floor(judged.length / 2)));
  const growing = slope > criteria.maxSlope && lateSlope > criteria.maxSlope;
  return { growing, slope, lateSlope, judged: judged.length };
}
