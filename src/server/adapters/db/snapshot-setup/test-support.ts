// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import type { TestProject } from 'vitest/node';

// The second globalSetup of the `server` project (vitest.projects.ts). Starting an empty PGlite runs initdb, about half a
// second; starting one from the archive of a data directory takes a fifth of that, and every test still gets its own
// instance. This writes the two archives once per run.
//
// IT MUST IMPORT NO SOURCE FILE OF `src/`, only types. Vitest takes every test as related to a source that a globalSetup
// imports, so one import of the adapter or of the migrator here would make the mutation gate run the whole project for
// their shard. The build itself (`../snapshot-build/test-support.ts`) therefore runs in a Node process of its own, which
// also gives the memory of initdb back at once.

const REPOSITORY = path.resolve(import.meta.dirname, '../../../../..');

export const MIGRATIONS_DIRECTORY = path.join(REPOSITORY, 'migrations');

/** Where the archives of a run go: ignored by Git and every scanner, and inside the sandbox under Stryker, which removes it. */
const SNAPSHOT_PARENT = path.join(REPOSITORY, '.vitest');

/** Named in a string, and not imported: see above. */
const BUILDER = new URL('../snapshot-build/test-support.ts', import.meta.url).href;

const BUILD = `
const [builder, empty, migrated, migrations] = process.argv.slice(1);
const { buildPgliteSnapshots } = await import(builder);
await buildPgliteSnapshots({ empty, migrated }, migrations);
`;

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

/** Writes both archives into a new directory under `parent`, which is created when missing. Nothing stays when it fails. */
export async function writePgliteSnapshots(migrationsDirectory: string, parent: string): Promise<WrittenSnapshots> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test helper: the .vitest directory, or a temporary one of a test
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, 'pglite-'));
  const remove = (): Promise<void> => rm(directory, { recursive: true, force: true });
  const snapshots = { empty: path.join(directory, 'empty.tar'), migrated: path.join(directory, 'migrated.tar') };
  const arguments_ = [BUILDER, snapshots.empty, snapshots.migrated, migrationsDirectory];
  try {
    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', BUILD, ...arguments_]);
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
