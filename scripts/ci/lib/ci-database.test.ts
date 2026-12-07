// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import {
  CI_DATABASES,
  ciDatabaseName,
  isStaleCiDatabase,
  isWorkerDatabaseOf,
  STALE_AFTER_SECONDS,
  sentinelDatabaseName,
  workerDatabaseName,
} from './ci-database.ts';

// The sweep of CI drops databases on a server that developers and other services use. `isStaleCiDatabase` is the one thing
// that decides what goes, so every shape that must stay is written out here.

const NOW = 1_800_000_000_000;
const HEX = '0123456789ab';
/** A name CI would have written `age` seconds before NOW. */
const made = (age: number, suffix = '') => `${ciDatabaseName(NOW - age * 1000, HEX)}${suffix}`;
const OLD = STALE_AFTER_SECONDS + 1;
const OLD_TIME = 1_800_000_000 - OLD;

test('a CI database is named cla_ci_<unix seconds>_<hex>, and the flag for it is the documented one', () => {
  expect(ciDatabaseName(1_800_000_000_999, HEX)).toBe('cla_ci_1800000000_0123456789ab');
  expect(CI_DATABASES).toBe('CLA_TEST_CI_DATABASES');
});

test('worker and sentinel databases carry the name of their run', () => {
  expect(workerDatabaseName('cla_ci_1800000000_0123456789ab', '3')).toBe('cla_ci_1800000000_0123456789ab_w3');
  expect(sentinelDatabaseName('cla_test_0123456789ab', 'abcdef')).toBe('cla_test_0123456789ab_sabcdef');
});

test.each([
  ['cla_test_0123456789ab_w1', true],
  ['cla_test_0123456789ab_w12', true],
  ['cla_test_0123456789ab', false],
  ['cla_test_0123456789ab_w', false],
  ['cla_test_0123456789ab_w1x', false],
  ['cla_test_0123456789ab_w0', false],
  ['cla_test_0123456789ab_w01', false],
  ['cla_test_0123456789ab_w-1', false],
  ['cla_test_0123456789ab_w1.5', false],
  ['cla_test_0123456789ab_w999', true],
  ['cla_test_0123456789ab_w1000', false],
  ['cla_test_0123456789ab_w1234', false],
  ['cla_test_0123456789ab_sabcdef', false],
  ['cla_test_0123456789abc_w1', false],
  ['xcla_test_0123456789ab_w1', false],
])('%j is a worker database of the run: %s', (name, expected) => {
  expect(isWorkerDatabaseOf(name, 'cla_test_0123456789ab')).toBe(expected);
});

test('a job of CI may run for an hour, so a database is stale only after two', () => {
  expect(STALE_AFTER_SECONDS).toBe(7200);
});

test.each([
  ['a run database', made(OLD)],
  ['a worker database', made(OLD, '_w4')],
  ['a worker database of two digits', made(OLD, '_w16')],
  ['a sentinel database', made(OLD, '_sabc123')],
  ['a very old one', made(40_000_000)],
])('the sweep drops a stale %s', (_what, name) => {
  expect(isStaleCiDatabase(name, NOW)).toBe(true);
});

test.each([
  ['one made now', made(0)],
  ['one exactly two hours old', made(STALE_AFTER_SECONDS)],
  ['one of a job that is still running', made(3599, '_w1')],
  ['one with a time in the future', made(-86_400)],
])('the sweep keeps %s', (_what, name) => {
  expect(isStaleCiDatabase(name, NOW)).toBe(false);
});

// None of these may ever be dropped, however old the digits in them look.
test.each([
  `cla_test_${HEX}`,
  `cla_test_${HEX}_w1`,
  `cla_test_${OLD_TIME}_${HEX}`,
  'cla_test_%',
  `cla_ci_test_${HEX}`,
  `cla_ci_${OLD_TIME}`,
  `cla_ci_${OLD_TIME}_`,
  `cla_ci_${OLD_TIME}_0123456789a`,
  `cla_ci_${OLD_TIME}_0123456789abc`,
  `cla_ci_${OLD_TIME}_0123456789AB`,
  `cla_ci_${OLD_TIME}_0123456789ag`,
  `cla_ci_179999000_${HEX}`,
  `cla_ci_17999900000_${HEX}`,
  `cla_ci_${OLD_TIME}_${HEX}_`,
  `cla_ci_${OLD_TIME}_${HEX}_w`,
  `cla_ci_${OLD_TIME}_${HEX}_w1000`,
  `cla_ci_${OLD_TIME}_${HEX}_prod`,
  `cla_ci_${OLD_TIME}_${HEX}_s12`,
  `cla_ci_${OLD_TIME}_${HEX}\n`,
  `\ncla_ci_${OLD_TIME}_${HEX}`,
  `postgres\ncla_ci_${OLD_TIME}_${HEX}`,
  `xcla_ci_${OLD_TIME}_${HEX}`,
  `CLA_CI_${OLD_TIME}_${HEX}`,
  `cla-ci-${OLD_TIME}-${HEX}`,
  `claXciX${OLD_TIME}_${HEX}`,
  'cla_ci_',
  'cla',
  'cla_app',
  'cla_ci',
  'postgres',
  'template0',
  'template1',
  '',
])('the sweep never touches %j', (name) => {
  expect(isStaleCiDatabase(name, NOW)).toBe(false);
  expect(isStaleCiDatabase(name, Number.MAX_SAFE_INTEGER)).toBe(false);
});
