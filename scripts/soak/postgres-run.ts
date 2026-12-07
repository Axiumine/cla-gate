// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// What `yarn soak` does on the PostgreSQL server around its database, with a connection of its own each time: make it, unless
// the server named belongs to an application, migrate it, and what it takes to do so.
import { randomBytes } from 'node:crypto';
import { runMigrateCli } from '../../src/server/adapters/db/migrate-cli.ts';
import { createPgDatabase } from '../../src/server/adapters/db/pg.ts';
import {
  createRunDatabase,
  ENSURE_RUNTIME_ROLE,
  removeRunDatabase,
} from '../../src/server/adapters/db/run-database/test-support.ts';
import {
  ALLOW_APP_DATABASE,
  refuseAppDatabase,
} from '../../src/server/adapters/db/test-database-guard/test-support.ts';
import type { Env } from '../ci/lib/env.ts';
import { lookup } from '../ci/lib/env.ts';
import type { Io } from '../ci/lib/io.ts';
import { type AdminSession, openAdmin, pause } from '../ci/lib/pg-database.ts';
import { MIGRATIONS } from './soak-database.ts';

export interface PostgresDeps {
  readonly connect: (url: string) => Promise<AdminSession>;
  readonly randomHex: () => string;
  readonly createRun: typeof createRunDatabase;
  readonly removeRun: typeof removeRunDatabase;
  readonly migrate: typeof runMigrateCli;
  readonly open: typeof createPgDatabase;
}

export const systemPostgres: PostgresDeps = {
  connect: openAdmin,
  randomHex: () => randomBytes(6).toString('hex'),
  createRun: createRunDatabase,
  removeRun: removeRunDatabase,
  migrate: runMigrateCli,
  open: createPgDatabase,
};

/** Runs `work` on a connection of its own to the database `url` names: a shared server may close an idle one. */
export async function withAdmin<T>(
  url: string,
  deps: PostgresDeps,
  work: (admin: AdminSession) => Promise<T>,
): Promise<T> {
  const admin = await deps.connect(url);
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
}

/** The database of this run, made unless the one `url` names belongs to an application (E19-S10). */
export function createDatabaseOfRun(url: string, env: Env, deps: PostgresDeps): Promise<string> {
  return withAdmin(url, deps, async (admin) => {
    await refuseAppDatabase(admin, lookup(env, ALLOW_APP_DATABASE));
    await admin.query(ENSURE_RUNTIME_ROLE);
    return deps.createRun(admin, env, deps.randomHex(), pause);
  });
}

export async function migrateAs(owner: string, io: Io, deps: PostgresDeps): Promise<void> {
  const env = { MIGRATION_DATABASE_URL: owner };
  const code = await deps.migrate({ env, directory: MIGRATIONS, out: io.out, err: io.err });
  if (code !== 0) {
    throw new Error('the migrations of the soak database failed');
  }
}
