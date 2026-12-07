// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import type { TestProject } from 'vitest/node';
import { loadMigrationFiles } from '../migration-files.ts';
import { migrate } from '../migrator.ts';
import { createPgliteClient, pgliteDatabase } from '../pglite.ts';

// The data directories the PGlite databases of a run start from. Starting an empty PGlite runs initdb, about half a second;
// starting one from the archive of a data directory takes a fifth of that, and every test still gets its own instance. This
// file is also a globalSetup of the `server` project (vitest.projects.ts), which builds both archives once per run in the
// main process, so it must import nothing of `vitest` but types.

const REPOSITORY = path.resolve(import.meta.dirname, '../../../../..');

export const MIGRATIONS_DIRECTORY = path.join(REPOSITORY, 'migrations');

/** Where the archives of a run go: ignored by Git and every scanner, and inside the sandbox under Stryker, which removes it. */
const SNAPSHOT_PARENT = path.join(REPOSITORY, '.vitest');

/** The paths of the two archives (uncompressed tar files of a PGlite data directory). */
export interface PgliteSnapshots {
  /** Right after initdb: nothing in it. */
  readonly empty: string;
  /** The same cluster after the real migrator applied every migration, without the runtime role `cla_app`. */
  readonly migrated: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    /** The data directories the PGlite databases of this run start from, with or without a `testDatabaseUrl`. */
    pgliteSnapshots: PgliteSnapshots;
  }
}

export interface WrittenSnapshots {
  readonly snapshots: PgliteSnapshots;
  /** Deletes the two archives and their directory. */
  readonly remove: () => Promise<void>;
}

async function dump(client: PGlite, file: string): Promise<void> {
  // Everything is in the data files, so a database that starts from the archive has no write-ahead log to replay.
  await client.exec('checkpoint');
  const archive = await client.dumpDataDir('none');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test helper: a fixed file name in the directory mkdtemp made below
  await writeFile(file, Buffer.from(await archive.arrayBuffer()));
}

/** One initdb: dump the cluster as it is, migrate it, dump it again. */
async function writeInto(snapshots: PgliteSnapshots, migrationsDirectory: string): Promise<void> {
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

/** Writes both archives into a new directory under `parent`, which is created when missing. Nothing stays when it fails. */
export async function writePgliteSnapshots(migrationsDirectory: string, parent: string): Promise<WrittenSnapshots> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test helper: the .vitest directory, or a temporary one of a test
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, 'pglite-'));
  const remove = (): Promise<void> => rm(directory, { recursive: true, force: true });
  const snapshots = { empty: path.join(directory, 'empty.tar'), migrated: path.join(directory, 'migrated.tar') };
  try {
    await writeInto(snapshots, migrationsDirectory);
  } catch (error) {
    await remove();
    throw error;
  }
  return { snapshots, remove };
}

/** The setup Vitest calls: writes the archives, hands their paths to the tests and returns the teardown that removes them. */
export default async function setup(project: Pick<TestProject, 'provide'>): Promise<() => Promise<void>> {
  const { snapshots, remove } = await writePgliteSnapshots(MIGRATIONS_DIRECTORY, SNAPSHOT_PARENT);
  project.provide('pgliteSnapshots', snapshots);
  return remove;
}
