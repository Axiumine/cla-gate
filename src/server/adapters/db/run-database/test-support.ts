// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The throw-away databases of a real-Postgres test run: the one of the run (made and removed by `../global-setup.ts`) and,
// with CLA_PG_PER_WORKER=1, one for each Vitest worker, so that test files can run in parallel: each file empties the
// `public` schema before every test, so two files in one database would wipe each other. They live apart from the setup so
// that the 100% gate covers them on PGlite, with a fake server.
import pg from 'pg';
import { z } from 'zod';
import {
  CI_DATABASES,
  ciDatabaseName,
  isWorkerDatabaseOf,
  workerDatabaseName,
} from '../../../../../scripts/ci/lib/ci-database.ts';
import {
  type Admin,
  type AdminSession,
  codeOf,
  createDatabase,
  type Pause,
  removeDatabase,
  serverNowMs,
} from '../../../../../scripts/ci/lib/pg-database.ts';
import { testDatabaseUrl } from '../test-database-guard/test-support.ts';

type Environment = Readonly<Record<string, string | undefined>>;

/** `1` (only that value) gives every Vitest worker a database of its own. */
export const PER_WORKER = 'CLA_PG_PER_WORKER';

export function isPerWorker({ [PER_WORKER]: flag }: Environment): boolean {
  return flag === '1';
}

function isCiRun({ [CI_DATABASES]: flag }: Environment): boolean {
  return flag === '1';
}

/** `cla_test_<hex>`, or CI's name with a timestamp when the run is one of CI on a shared server. */
export function runDatabaseName(env: Environment, nowMs: number, hex: string): string {
  return isCiRun(env) ? ciDatabaseName(nowMs, hex) : `cla_test_${hex}`;
}

/**
 * Creates the runtime role `cla_app` (a cluster-wide object) unless it exists, and without a login: the tests only ever
 * switch into it, and on a server that CI shares it must not be able to log in (docs/ci-runners.md).
 */
export const ENSURE_RUNTIME_ROLE = `
  do $$
  begin
    if not exists (select 1 from pg_roles where rolname = 'cla_app') then
      create role cla_app nologin;
    end if;
  end
  $$`;

/**
 * A database of this run. CI's own do not wait for the standbys of a replicated server on each commit (the setting is
 * the database's, so no other database is affected and every connection to this one gets it).
 */
export async function createOwnDatabase(admin: Admin, name: string, env: Environment, wait: Pause): Promise<void> {
  await createDatabase(admin, name, wait);
  if (isCiRun(env)) {
    await admin.query(`alter database ${pg.escapeIdentifier(name)} set synchronous_commit = off`);
  }
}

/**
 * Makes the database of the run and returns its name, with the server's time in it for a CI run (the sweep compares with the
 * same clock). With a database per worker the runtime role is made here too, once, before the workers race to.
 */
export async function createRunDatabase(admin: Admin, env: Environment, hex: string, wait: Pause): Promise<string> {
  const name = runDatabaseName(env, await serverNowMs(admin), hex);
  await createOwnDatabase(admin, name, env, wait);
  if (isPerWorker(env)) {
    await admin.query(ENSURE_RUNTIME_ROLE);
  }
  return name;
}

const namesSchema = z.array(z.object({ datname: z.string() }));

/**
 * Drops the databases of the workers of `run`, then `run` itself. In a CI run a database that cannot be dropped is a
 * warning, because the sweep of a later job removes it; elsewhere it is an error, because nobody else would.
 */
export async function removeRunDatabase(admin: Admin, run: string, env: Environment, wait: Pause): Promise<void> {
  const { rows } = await admin.query('select datname from pg_database where starts_with(datname, $1)', [`${run}_w`]);
  const workers = namesSchema.parse(rows).map((row) => row.datname);
  for (const name of [...workers.filter((each) => isWorkerDatabaseOf(each, run)), run]) {
    try {
      await removeDatabase(admin, name, wait);
    } catch (error) {
      if (!isCiRun(env)) {
        throw error;
      }
      console.warn(`could not drop ${name}: ${String(error)}; the sweep of a later CI job removes it`);
    }
  }
}

/** `duplicate_database`: an earlier file in the same worker slot made it. */
const EXISTS = '42P04';

/**
 * The database a test file of this worker uses: `url` itself, or with a database per worker `<run>_w<VITEST_POOL_ID>`,
 * made on first use. Vitest gives no two workers that run at the same time the same pool id.
 */
export async function workerDatabaseUrl(
  url: string | undefined,
  env: Environment,
  connect: (url: string) => Promise<AdminSession>,
  wait: Pause,
): Promise<string | undefined> {
  const { VITEST_POOL_ID: pool } = env;
  if (url === undefined || !isPerWorker(env) || pool === undefined) {
    return url;
  }
  const name = workerDatabaseName(new URL(url).pathname.slice(1), pool);
  const admin = await connect(url);
  try {
    await createOwnDatabase(admin, name, env, wait);
  } catch (error) {
    if (codeOf(error) !== EXISTS) {
      throw error;
    }
  } finally {
    await admin.end();
  }
  return testDatabaseUrl(url, name);
}
