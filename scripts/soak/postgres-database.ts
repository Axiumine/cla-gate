// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The database of `yarn soak`: a throw-away one on a PostgreSQL server, named and removed as the test runs do it
// (src/server/adapters/db/run-database/, docs/ci-runners.md), migrated as an operator would, with the server connected as the
// runtime role and pg-boss as its queue. The URL holds a password: nothing here prints it.
import { testDatabaseUrl } from '../../src/server/adapters/db/test-database-guard/test-support.ts';
import { createPgBoss } from '../../src/server/adapters/jobs/boss.ts';
import type { Env } from '../ci/lib/env.ts';
import { variable } from '../ci/lib/env.ts';
import type { Io } from '../ci/lib/io.ts';
import { pause } from '../ci/lib/pg-database.ts';
import { createDatabaseOfRun, migrateAs, systemPostgres, withAdmin } from './postgres-run.ts';
import { jobQueueOn, type SoakDatabase } from './soak-database.ts';

/** The same database, with every session switched to the runtime role `cla_app` as it connects. */
export function runtimeUrlOf(owner: string): string {
  const url = new URL(owner);
  url.searchParams.set('options', '-c role=cla_app');
  return url.href;
}

export async function openPostgresDatabase(env: Env, io: Io, deps = systemPostgres): Promise<SoakDatabase> {
  const url = variable(env, 'DATABASE_URL');
  if (url === '') {
    throw new Error(
      'DATABASE_URL is empty: the soak needs a PostgreSQL server (the control, yarn soak:control, does not)',
    );
  }
  const name = await createDatabaseOfRun(url, env, deps);
  const remove = () => withAdmin(url, deps, (admin) => deps.removeRun(admin, name, env, pause));
  const owner = testDatabaseUrl(url, name);
  try {
    await migrateAs(owner, io, deps);
  } catch (error) {
    await remove();
    throw error;
  }
  const db = deps.open({
    connectionString: owner,
    onError: () => {
      io.err('soak: a connection of the owner failed');
    },
  });
  io.out(`soak database ${name}`);
  return {
    url: runtimeUrlOf(owner),
    boot: { createJobQueue: jobQueueOn(createPgBoss) },
    owner: db,
    drop: async () => {
      await db.destroy();
      await remove();
    },
  };
}
