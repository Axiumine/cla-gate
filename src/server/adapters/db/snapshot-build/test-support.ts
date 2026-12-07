// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { writeFile } from 'node:fs/promises';
import type { PGlite } from '@electric-sql/pglite';
import { loadMigrationFiles } from '../migration-files.ts';
import { migrate } from '../migrator.ts';
import { createPgliteClient, pgliteDatabase } from '../pglite.ts';
import type { PgliteSnapshots } from '../snapshot-setup/test-support.ts';

// What writes the data directories the tests copy. `../snapshot-setup/test-support.ts` runs it in a Node process of its own,
// so it must load with Node's own type stripping and import nothing of `vitest`.

async function dump(client: PGlite, file: string): Promise<void> {
  // Everything is in the data files, so a database that starts from the archive has no write-ahead log to replay.
  await client.exec('checkpoint');
  const archive = await client.dumpDataDir('none');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test helper: a fixed file name in a directory the setup made with mkdtemp
  await writeFile(file, Buffer.from(await archive.arrayBuffer()));
}

/** One initdb: dump the cluster as it is, migrate it with the real migrator, dump it again. */
export async function buildPgliteSnapshots(snapshots: PgliteSnapshots, migrationsDirectory: string): Promise<void> {
  const client = createPgliteClient();
  const db = await pgliteDatabase(client);
  try {
    await dump(client, snapshots.empty);
    await migrate(db, await loadMigrationFiles(migrationsDirectory));
    await dump(client, snapshots.migrated);
  } finally {
    await db.destroy();
  }
}
