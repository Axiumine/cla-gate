// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { openAsBlob } from 'node:fs';
import type { Kysely } from 'kysely';
import { inject } from 'vitest';
import { loadMigrationFiles } from '../migration-files.ts';
import { migrate } from '../migrator.ts';
import { createPgliteClient, pgliteDatabase } from '../pglite.ts';
import type { Database } from '../schema.ts';
import { MIGRATIONS_DIRECTORY } from '../snapshot-setup/test-support.ts';

// How a test gets a PGlite of its own: a new instance on its own copy of a data directory the global setup prepared
// (`../snapshot-setup/test-support.ts`), so nothing a test does can reach another one (`snapshot.test.ts` proves it).
// `../test-support.ts` re-exports everything here. This file registers no hook, so a `vi.mock` factory may import it too.

/** A new instance on a copy of `archive`, exactly as it was written: nothing is run on it. */
export async function openCopy(archive: string): Promise<Kysely<Database>> {
  return pgliteDatabase(createPgliteClient({ loadDataDir: await openAsBlob(archive) }));
}

/** A new in-memory Postgres 18 with nothing in it: what `openPgliteDatabase()` gives, without running initdb again. */
export function freshPgliteDatabase(): Promise<Kysely<Database>> {
  return openCopy(inject('pgliteSnapshots').empty);
}

/**
 * A database on a copy of `archive`, brought up to date with `migrationsDirectory` by the real migrator. The archive was
 * made at the start of the run, so the migrator checks it against the files as they are now: it applies one added since
 * and throws for one edited since, and a stale copy is never used in silence. A refused copy is closed.
 */
export async function openMigratedCopy(archive: string, migrationsDirectory: string): Promise<Kysely<Database>> {
  const db = await openCopy(archive);
  try {
    await migrate(db, await loadMigrationFiles(migrationsDirectory));
  } catch (error) {
    await db.destroy();
    throw error;
  }
  return db;
}

/** A {@link freshPgliteDatabase} with every migration of `migrations/` applied. The caller closes it. */
export function migratedPgliteDatabase(): Promise<Kysely<Database>> {
  return openMigratedCopy(inject('pgliteSnapshots').migrated, MIGRATIONS_DIRECTORY);
}
