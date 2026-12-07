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
import { type OwnedDatabase, type Ownership, ownDatabase } from './owned-database.ts';
import { migrateAs, nameDatabaseOfRun, systemPostgres } from './postgres-run.ts';
import { jobQueueOn, type SoakDatabase } from './soak-database.ts';

/** The same database, with every session switched to the runtime role `cla_app` as it connects. */
export function runtimeUrlOf(owner: string): string {
  const url = new URL(owner);
  url.searchParams.set('options', '-c role=cla_app');
  return url.href;
}

/** Migrates the database just made, and opens the owner's connection to it. */
async function prepare(owned: OwnedDatabase, { url, name, io, deps }: Ownership) {
  await owned.create();
  const owner = testDatabaseUrl(url, name);
  await migrateAs(owner, io, deps);
  const db = deps.open({
    connectionString: owner,
    onError: () => {
      io.err('soak: a connection of the owner failed');
    },
  });
  return { owner, db };
}

export async function openPostgresDatabase(env: Env, io: Io, deps = systemPostgres): Promise<SoakDatabase> {
  const url = variable(env, 'DATABASE_URL');
  if (url === '') {
    throw new Error(
      'DATABASE_URL is empty: the soak needs a PostgreSQL server (the control, yarn soak:control, does not)',
    );
  }
  const name = await nameDatabaseOfRun(url, env, deps);
  const ownership = { url, name, env, io, deps };
  const owned = ownDatabase(ownership);
  const { owner, db } = await prepare(owned, ownership).catch(async (error: unknown) => {
    // The failure that counts is the first one; a database that stays is named by `remove`.
    await owned.remove().catch(() => undefined);
    throw error;
  });
  io.out(`soak database ${name}`);
  return {
    url: runtimeUrlOf(owner),
    boot: { createJobQueue: jobQueueOn(createPgBoss) },
    owner: db,
    drop: async () => {
      try {
        await db.destroy();
      } finally {
        await owned.remove();
      }
    },
  };
}
