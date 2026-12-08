// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import type { TestProject } from 'vitest/node';
import { type Admin, openAdmin, pause } from '../../../../scripts/ci/lib/pg-database.ts';
import { createRunDatabase, removeRunDatabase } from './run-database/test-support.ts';
import { ALLOW_APP_DATABASE, refuseAppDatabase, testDatabaseUrl } from './test-database-guard/test-support.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Connection string of the throw-away Postgres database of this run; undefined means "use PGlite". */
    testDatabaseUrl: string | undefined;
  }
}

/** What the setup needs of the environment and of the Vitest project: `process.env` and `TestProject` satisfy it. */
export type SetupEnv = Readonly<Record<string, string | undefined>>;
export type SetupProject = Pick<TestProject, 'provide'>;

const randomHex = (): string => randomBytes(6).toString('hex');

/** Runs `work` on a connection of its own to the database `url` names, closed afterwards whether the work failed or not. */
async function withAdmin<T>(url: string, work: (admin: Admin) => Promise<T>): Promise<T> {
  const admin = await openAdmin(url);
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
}

/**
 * The setup behind {@link setup}, with the environment and the project passed in so that a test can run it against a server
 * of its own, and the random part of the name so that it can tell its databases from those of other runs on that server. Without `DATABASE_URL` there is nothing to prepare and the tests use PGlite. With it, the setup connects to the
 * database the URL names, refuses to go on when that database holds `schema_migrations` (unless `CLA_TEST_ALLOW_APP_DATABASE`
 * is `1`, E19-S10), and otherwise creates `cla_test_<random>` (`cla_ci_<time>_<random>` in a CI run on a shared server). The
 * named database is only read, never written. No connection is held while the tests run: a shared server may close an idle one.
 */
export async function setupTestDatabase(
  project: SetupProject,
  env: SetupEnv,
  random: () => string = randomHex,
): Promise<(() => Promise<void>) | undefined> {
  const { DATABASE_URL: url = '' } = env;
  if (url === '') {
    project.provide('testDatabaseUrl', undefined);
    return undefined;
  }
  const hex = random();
  // The database of the run is made only when the named one is no application database.
  const name = await withAdmin(url, async (admin) => {
    const { [ALLOW_APP_DATABASE]: allowed } = env;
    await refuseAppDatabase(admin, allowed);
    return createRunDatabase(admin, env, hex, pause);
  });
  project.provide('testDatabaseUrl', testDatabaseUrl(url, name));
  return () => withAdmin(url, (admin) => removeRunDatabase(admin, name, env, pause));
}

/**
 * Vitest globalSetup of the `server` project (a test setup file: it runs once in the main process).
 *
 * With `DATABASE_URL` set, the suite runs against that Postgres server, but never inside the database it names: this
 * creates a dedicated `cla_test_<random>` database (the user needs CREATEDB), hands its URL to the tests through
 * `inject('testDatabaseUrl')`, and drops it afterwards, with the databases of the workers (CLA_PG_PER_WORKER=1). A database that already holds `schema_migrations` is refused
 * (E19-S10). Without `DATABASE_URL` the tests use in-memory PGlite.
 */
export default function setup(project: TestProject): Promise<(() => Promise<void>) | undefined> {
  return setupTestDatabase(project, process.env);
}
