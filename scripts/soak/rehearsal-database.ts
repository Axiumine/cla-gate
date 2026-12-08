// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The database of the control (`yarn soak:control`): PGlite and the queue in memory (memory-boss.ts), so no server is needed.
import { loadMigrationFiles } from '../../src/server/adapters/db/migration-files.ts';
import { migrate } from '../../src/server/adapters/db/migrator.ts';
import { openPgliteDatabase } from '../../src/server/adapters/db/pglite.ts';
import type { createPgBoss } from '../../src/server/adapters/jobs/boss.ts';
import { memoryBoss } from './memory-boss.ts';
import { jobQueueOn, MIGRATIONS, type SoakDatabase } from './soak-database.ts';

/** `createBoss` is the queue in memory, unless the control wants one whose jobs are never worked. */
export async function openRehearsalDatabase(createBoss: typeof createPgBoss = memoryBoss): Promise<SoakDatabase> {
  const db = await openPgliteDatabase();
  await migrate(db, await loadMigrationFiles(MIGRATIONS));
  return {
    url: 'postgres://soak:unused@127.0.0.1:1/soak',
    boot: { createDb: () => db, createJobQueue: jobQueueOn(createBoss) },
    owner: db,
    // The server destroys the database it was given when it closes.
    drop: () => Promise.resolve(),
  };
}
