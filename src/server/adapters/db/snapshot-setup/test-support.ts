// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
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

/** The directory of a run is `pglite-<pid of its main process>-<random>`. */
const OWNED = /^pglite-(\d+)-/;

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

/** False only when no process has this pid. Signal 0 sends nothing, and any other refusal means that somebody is there. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

/**
 * Removes what runs left that were killed before their teardown (Stryker kills a test runner that times out). A run that is
 * still going keeps its directory. Pids are those of one machine: runs that share a checkout from different PID namespaces
 * cannot see each other.
 */
async function removeAbandoned(parent: string): Promise<void> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test helper: the .vitest directory, or a temporary one of a test
  const abandoned = (await readdir(parent)).filter((name) => {
    const owner = OWNED.exec(name)?.[1];
    return owner !== undefined && !isRunning(Number(owner));
  });
  await Promise.all(abandoned.map((name) => rm(path.join(parent, name), { recursive: true, force: true })));
}

/**
 * Writes both archives into a new directory under `parent`, which is created when missing, after removing the directories
 * of dead runs there. Nothing of this run stays when it fails.
 */
export async function writePgliteSnapshots(migrationsDirectory: string, parent: string): Promise<WrittenSnapshots> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test helper: the .vitest directory, or a temporary one of a test
  await mkdir(parent, { recursive: true });
  await removeAbandoned(parent);
  const directory = await mkdtemp(path.join(parent, `pglite-${process.pid}-`));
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
