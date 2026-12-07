// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The names of the databases that CI makes on the shared LAN server (docs/ci-runners.md, The LAN PostgreSQL server), and the
// one rule that says which of them a sweep may drop. That server holds other services' and developers' databases, so the
// rule is a whole-name match of what CI itself writes, never a prefix test: a developer's `cla_test_<hex>` never matches.

/** `1` (only that value) makes a test run name its database for CI, so that a later job can sweep what it left behind. */
export const CI_DATABASES = 'CLA_TEST_CI_DATABASES';

/** `cla_ci_<unix seconds>_<12 hex digits>`: the database of one CI run. */
export function ciDatabaseName(nowMs: number, hex: string): string {
  return `cla_ci_${Math.floor(nowMs / 1000)}_${hex}`;
}

/** What may follow the name of a run: nothing, `_w<pool id>` of a worker, or `_s<hex>` of a test's own database. */
const WORKER_TAIL = /^_w\d{1,3}$/;
const SENTINEL_TAIL = /^_s[0-9a-f]{6}$/;

/** The database of one Vitest worker of the run that owns `run`. */
export function workerDatabaseName(run: string, pool: string): string {
  return `${run}_w${pool}`;
}

/** A throw-away database that a test of the run `run` makes for itself. */
export function sentinelDatabaseName(run: string, hex: string): string {
  return `${run}_s${hex}`;
}

/** True for `<run>_w<number>` and nothing else. */
export function isWorkerDatabaseOf(name: string, run: string): boolean {
  // The number is read and the name built again from it: only the exact spelling that CI writes matches.
  const pool = Number(name.slice(workerDatabaseName(run, '').length));
  return Number.isInteger(pool) && pool > 0 && pool < 1000 && name === workerDatabaseName(run, String(pool));
}

/** A database of CI older than this is a leftover: no job may run longer than 60 minutes (docs/ci-runners.md, rule R4). */
export const STALE_AFTER_SECONDS = 2 * 60 * 60;

/** The start of every name CI writes. */
const CI_RUN = /^cla_ci_(\d{10})_[0-9a-f]{12}/;

/** True when `tail` leaves the name a run's database, one of its workers' or one of its sentinels. */
function isCiTail(tail: string): boolean {
  return tail === '' || WORKER_TAIL.test(tail) || SENTINEL_TAIL.test(tail);
}

/** The rule of the sweep: a name CI wrote, made more than {@link STALE_AFTER_SECONDS} before `nowMs`. */
export function isStaleCiDatabase(name: string, nowMs: number): boolean {
  const run = CI_RUN.exec(name);
  if (run === null || !isCiTail(name.slice(run[0].length))) {
    return false;
  }
  return Math.floor(nowMs / 1000) - Number(run[1]) > STALE_AFTER_SECONDS;
}
