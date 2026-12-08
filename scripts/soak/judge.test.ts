// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { judgeGrowth, MIN_JUDGED, theilSenSlope } from './judge.ts';
import { MODES } from './modes.ts';

const CRITERIA = { warmup: 2, maxSlope: 10 };

const series = (length: number, at: (round: number) => number): number[] =>
  Array.from({ length }, (_, round) => at(round));

test('the slope is the median of the slopes between every two rounds', () => {
  expect(theilSenSlope([0, 5, 10, 15])).toBe(5);
  // The six slopes of 0, 0, 0, 9 are 0, 0, 0, 3, 4.5 and 9: the median is the mean of the middle two.
  expect(theilSenSlope([0, 0, 0, 9])).toBe(1.5);
  // The three slopes of 0, 1, 9 are 1, 4.5 and 8.
  expect(theilSenSlope([0, 1, 9])).toBe(4.5);
  expect(theilSenSlope([30, 20, 10])).toBe(-10);
});

test('memory that stays level is not growing', () => {
  expect(
    judgeGrowth(
      series(20, () => 1000),
      CRITERIA,
    ),
  ).toEqual({ growing: false, slope: 0, lateSlope: 0, judged: 18 });
});

test('memory that grows by more than the limit every round is growing', () => {
  expect(
    judgeGrowth(
      series(20, (round) => 1000 + 11 * round),
      CRITERIA,
    ),
  ).toEqual({ growing: true, slope: 11, lateSlope: 11, judged: 18 });
});

test('growth of exactly the limit is allowed', () => {
  expect(
    judgeGrowth(
      series(20, (round) => 10 * round),
      CRITERIA,
    ).growing,
  ).toBe(false);
});

test('noise around a level is not growth, and does not hide growth under it', () => {
  const noise = (round: number): number => [0, 400, -300, 250, -150][round % 5] ?? 0;
  expect(
    judgeGrowth(
      series(30, (round) => 5000 + noise(round)),
      CRITERIA,
    ).growing,
  ).toBe(false);
  expect(
    judgeGrowth(
      series(30, (round) => 5000 + noise(round) + 40 * round),
      CRITERIA,
    ).growing,
  ).toBe(true);
});

test('one step up, a cache that fills once, is not growth', () => {
  expect(
    judgeGrowth(
      series(30, (round) => (round < 12 ? 1000 : 90_000)),
      CRITERIA,
    ).growing,
  ).toBe(false);
});

test('a warm-up that levels off is not growth, however steep it started', () => {
  const values = series(30, (round) => 1000 * Math.min(round, 14));
  const verdict = judgeGrowth(values, CRITERIA);
  expect(verdict.slope).toBeGreaterThan(CRITERIA.maxSlope);
  expect(verdict.lateSlope).toBe(0);
  expect(verdict.growing).toBe(false);
});

test('growth that starts only in the later half does not outweigh the whole run', () => {
  const values = series(30, (round) => 100 * Math.max(0, round - 24));
  const verdict = judgeGrowth(values, CRITERIA);
  expect(verdict.slope).toBe(0);
  expect(verdict.growing).toBe(false);
});

test('the rounds of the warm-up are not judged', () => {
  const values = [0, 5000, ...series(MIN_JUDGED, () => 7000)];
  expect(judgeGrowth(values, CRITERIA)).toEqual({ growing: false, slope: 0, lateSlope: 0, judged: MIN_JUDGED });
});

test('too few rounds after the warm-up are an error, not a pass', () => {
  expect(() =>
    judgeGrowth(
      series(MIN_JUDGED + 1, () => 0),
      CRITERIA,
    ),
  ).toThrow(new RangeError('7 samples after a warm-up of 2 rounds are too few: 8 are needed'));
});

// Object bytes (KiB) after each round of two real runs of the control, measured on Node 26 (docs/quality-gates.md).
const MEASURED_CLEAN = [
  42746, 42354, 42438, 42462, 42480, 42485, 42498, 42507, 42201, 42211, 42217, 42222, 42234, 42247, 42251, 42252, 42253,
  42250, 42246, 42239, 42254, 42246, 42269, 42265, 42277, 42281, 42290, 42297, 42306, 42314,
];
const MEASURED_LEAK = [
  42869, 42596, 42800, 42914, 43052, 43188, 43010, 43136, 43269, 43409, 43527, 43644, 43768, 43896, 44040, 44156, 44271,
  44383, 44503, 44619, 44742, 44858, 45021, 45132, 45248, 45369, 45488, 45602, 45722, 45839,
];

test('the shipped criteria pass the measured clean run and fail the measured leaking one, with room on both sides', () => {
  const plan = MODES.get('clean')?.plan;
  expect(plan).toEqual({ rounds: 30, warmup: 10, maxSlope: 16 * 1024 });
  const bytes = (values: number[]): number[] => values.map((kib) => kib * 1024);
  const clean = judgeGrowth(bytes(MEASURED_CLEAN), { warmup: 10, maxSlope: 16 * 1024 });
  const leak = judgeGrowth(bytes(MEASURED_LEAK), { warmup: 10, maxSlope: 16 * 1024 });
  expect(clean.growing).toBe(false);
  expect(leak.growing).toBe(true);
  expect(clean.slope).toBeLessThan((16 * 1024) / 2);
  expect(leak.lateSlope).toBeGreaterThan(16 * 1024 * 4);
});
