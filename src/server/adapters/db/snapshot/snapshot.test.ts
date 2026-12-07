// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { PGlite } from '@electric-sql/pglite';
import { type Kysely, sql } from 'kysely';
import { expect, inject, onTestFinished, test, vi } from 'vitest';
import { z } from 'zod';
import { loadMigrationFiles, MigrationError } from '../migration-files.ts';
import { migrate } from '../migrator.ts';
import { openPgliteDatabase } from '../pglite.ts';
import type { Database } from '../schema.ts';
import { buildPgliteSnapshots } from '../snapshot-build/test-support.ts';
import setup, { MIGRATIONS_DIRECTORY, writePgliteSnapshots } from '../snapshot-setup/test-support.ts';
import { seedTenant, writeMigrationDirectory } from '../test-support.ts';
import { freshPgliteDatabase, migratedPgliteDatabase, openCopy, openMigratedCopy } from './test-support.ts';

// The tests share no database: each gets a copy of a data directory made once per run. Two things have to hold. A copy is
// the database that initdb (and the real migrator) gives, and nothing done to one copy can be seen in another.

async function closing(opened: Promise<Kysely<Database>>): Promise<Kysely<Database>> {
  const db = await opened;
  onTestFinished(async () => {
    await db.destroy();
  });
  return db;
}

/** Everything a migration or a test can change, as sorted lines: the catalogue, the settings and the rows. */
async function fingerprint(db: Kysely<Database>): Promise<string[]> {
  const catalogue = await sql<{ line: string }>`
    select line from (
      select concat_ws(' ', 'relation', n.nspname, c.relname, c.relkind::text, pg_get_userbyid(c.relowner), c.relacl::text) as line
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
      union all select concat_ws(' ', 'column', table_name, ordinal_position, column_name, data_type, is_nullable, column_default)
        from information_schema.columns where table_schema = 'public'
      union all select concat_ws(' ', 'constraint', conrelid::regclass::text, conname, pg_get_constraintdef(oid))
        from pg_constraint where connamespace = 'public'::regnamespace
      union all select concat_ws(' ', 'index', indexdef) from pg_indexes where schemaname = 'public'
      union all select concat_ws(' ', 'trigger', pg_get_triggerdef(oid), tgenabled::text) from pg_trigger where not tgisinternal
      union all select concat_ws(' ', 'function', pg_get_functiondef(oid), proacl::text)
        from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f'
      union all select concat_ws(' ', 'sequence', sequencename, last_value) from pg_sequences
      union all select concat_ws(' ', 'schema', nspname, nspacl::text) from pg_namespace where nspname not like 'pg\_temp%'
      union all select concat_ws(' ', 'role', rolname, rolsuper, rolcanlogin) from pg_roles
      union all select concat_ws(' ', 'extension', extname, extversion) from pg_extension
      union all select concat_ws(' ', 'role setting', setdatabase, setrole, setconfig::text) from pg_db_role_setting
      -- A setting with a dot belongs to a library and appears once a session has loaded it (plpgsql, by running a migration).
      union all select concat_ws(' ', 'setting', name, setting) from pg_settings where name not like '%.%'
    ) as everything order by line collate "C"`.execute(db);
  const lines = catalogue.rows.map((row) => row.line);
  const tables = await sql<{ name: string }>`
    select tablename as name from pg_tables where schemaname = 'public' order by tablename`.execute(db);
  for (const { name } of tables.rows) {
    // `applied_at` is the one value that says when a database was made.
    const rows = await sql<{ line: string }>`
      select (to_jsonb(r) - 'applied_at')::text as line from ${sql.table(name)} as r order by 1`.execute(db);
    lines.push(...rows.rows.map((row) => `row ${name} ${row.line}`));
  }
  return lines;
}

const digest = async (file: string): Promise<string> =>
  createHash('sha256')
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: the archive the global setup of this run wrote
    .update(await fs.readFile(file))
    .digest('hex');

test('a copy of the empty data directory is what initdb gives', async () => {
  const initialised = await closing(openPgliteDatabase());
  const copy = await closing(freshPgliteDatabase());
  const expected = await fingerprint(initialised);
  expect(expected.filter((line) => line.startsWith('relation '))).toEqual([]);
  expect(await fingerprint(copy)).toEqual(expected);
});

test('a copy of the migrated data directory is what initdb and the real migrator give', async () => {
  const migrated = await closing(openPgliteDatabase());
  await migrate(migrated, await loadMigrationFiles(MIGRATIONS_DIRECTORY));
  // As written first: `migratedPgliteDatabase` runs the migrator on its copy and would repair an unmigrated one.
  const written = await closing(openCopy(inject('pgliteSnapshots').migrated));
  const copy = await closing(migratedPgliteDatabase());
  const expected = await fingerprint(migrated);
  for (const kind of ['trigger ', 'function ', 'constraint ', 'row schema_migrations ']) {
    expect(expected.some((line) => line.startsWith(kind))).toBe(true);
  }
  expect(await fingerprint(written)).toEqual(expected);
  expect(await fingerprint(copy)).toEqual(expected);
});

test('what one database changes reaches no other one, open or opened later, nor the data directory', async () => {
  const { empty, migrated } = inject('pgliteSnapshots');
  const before = [await digest(empty), await digest(migrated)];
  const writer = await migratedPgliteDatabase();
  const open = await closing(migratedPgliteDatabase());
  const untouched = await fingerprint(open);

  await seedTenant(writer);
  await sql
    .raw(
      'create table leaked (id serial); insert into leaked default values; create role leaked_role; ' +
        'alter database postgres set statement_timeout = 1234; ' +
        'drop table signer_pii; drop schema if exists leaked_schema; create schema leaked_schema',
    )
    .execute(writer);
  expect(await fingerprint(writer)).not.toEqual(untouched);
  await writer.destroy();

  expect(await fingerprint(open)).toEqual(untouched);
  expect(await fingerprint(await closing(migratedPgliteDatabase()))).toEqual(untouched);
  const fresh = await fingerprint(await closing(freshPgliteDatabase()));
  expect(fresh.filter((line) => line.includes('leaked'))).toEqual([]);
  expect([await digest(empty), await digest(migrated)]).toEqual(before);
});

async function temporaryDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cla-snapshots-'));
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

const FIRST = { '001_one.sql': 'create table one (id integer);' };

test('a run writes both data directories under the parent it names, and removes them', async () => {
  const parent = path.join(await temporaryDirectory(), 'not-there-yet');
  const { snapshots, remove } = await writePgliteSnapshots(await writeMigrationDirectory(FIRST), parent);
  expect(path.dirname(path.dirname(snapshots.empty))).toBe(parent);
  expect(path.dirname(snapshots.migrated)).toBe(path.dirname(snapshots.empty));
  await remove();
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: a directory created by mkdtemp above
  expect(await fs.readdir(parent)).toEqual([]);
});

test('the global setup hands the tests both data directories, in .vitest, and its teardown removes them', async () => {
  const provided = new Map<string, unknown>();
  const teardown = await setup({
    provide: (key, value) => {
      provided.set(key, value);
    },
  });
  onTestFinished(teardown);
  expect([...provided.keys()]).toEqual(['pgliteSnapshots']);
  const { empty, migrated } = z
    .object({ empty: z.string(), migrated: z.string() })
    .parse(provided.get('pgliteSnapshots'));
  const directory = path.dirname(empty);
  expect(path.dirname(directory)).toBe(path.resolve(MIGRATIONS_DIRECTORY, '../.vitest'));
  expect(await digest(empty)).not.toBe(await digest(migrated));
  await teardown();
  await expect(digest(empty)).rejects.toThrow('ENOENT');
});

// The setup runs the build in a process of its own, which coverage cannot see: the build itself is checked here.
test('the build writes the data directory right after initdb and again once migrated', async () => {
  const directory = await temporaryDirectory();
  const snapshots = { empty: path.join(directory, 'empty.tar'), migrated: path.join(directory, 'migrated.tar') };
  await buildPgliteSnapshots(snapshots, await writeMigrationDirectory(FIRST));
  // Both are read as written: running the migrator first would repair a data directory dumped too early.
  const migrated = await closing(openCopy(snapshots.migrated));
  expect((await migrated.introspection.getTables()).map((table) => table.name)).toEqual(['one', 'schema_migrations']);
  const applied = await sql<{ name: string }>`select name from schema_migrations`.execute(migrated);
  expect(applied.rows).toEqual([{ name: '001_one.sql' }]);
  const empty = await closing(openCopy(snapshots.empty));
  expect(await empty.introspection.getTables()).toEqual([]);
});

/** A directory as a run leaves it, for the process `pid`. */
async function leftBy(parent: string, pid: number): Promise<string> {
  const name = `pglite-${pid}-abc123`;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: inside a directory created by mkdtemp
  await fs.mkdir(path.join(parent, name));
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: inside the directory made on the line above
  await fs.writeFile(path.join(parent, name, 'empty.tar'), 'left over');
  return name;
}

/** The pid of a process that has ended. */
const deadPid = (): number => spawnSync(process.execPath, ['--eval', '']).pid;

const inOrder = (names: readonly string[]): string[] => names.toSorted((a, b) => a.localeCompare(b));

async function namesIn(directory: string): Promise<string[]> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: a directory created by mkdtemp
  return inOrder(await fs.readdir(directory));
}

test('a run removes what a killed run left, and nothing of a run that is still going or of anybody else', async () => {
  const parent = await temporaryDirectory();
  await leftBy(parent, deadPid());
  const concurrent = await leftBy(parent, process.ppid);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: inside a directory created by mkdtemp above
  await fs.mkdir(path.join(parent, 'pglite-of-someone-else'));

  const first = await writePgliteSnapshots(await writeMigrationDirectory(FIRST), parent);
  onTestFinished(first.remove);
  const own = path.basename(path.dirname(first.snapshots.empty));
  expect(own.startsWith(`pglite-${process.pid}-`)).toBe(true);
  expect(await namesIn(parent)).toEqual(inOrder([concurrent, own, 'pglite-of-someone-else']));

  // A second run beside the first one, in the same process or not, leaves it alone.
  const second = await writePgliteSnapshots(await writeMigrationDirectory(FIRST), parent);
  await second.remove();
  expect(await namesIn(parent)).toEqual(inOrder([concurrent, own, 'pglite-of-someone-else']));
});

test('a directory stays when its process may not be signalled: it exists, under another user', async () => {
  const parent = await temporaryDirectory();
  const foreign = await leftBy(parent, deadPid());
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
  });
  onTestFinished(() => {
    kill.mockRestore();
  });
  const { remove } = await writePgliteSnapshots(await writeMigrationDirectory(FIRST), parent);
  await remove();
  expect(await namesIn(parent)).toEqual([foreign]);
});

test('a migration that fails leaves no data directory behind', async () => {
  const parent = await temporaryDirectory();
  const broken = await writeMigrationDirectory({ '001_broken.sql': 'create nonsense;' });
  await expect(writePgliteSnapshots(broken, parent)).rejects.toThrow('syntax error');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: a directory created by mkdtemp above
  expect(await fs.readdir(parent)).toEqual([]);
});

test('a migration added after the data directory was made is applied to the copy, an edited one is refused', async () => {
  const written = await writeMigrationDirectory(FIRST);
  const { snapshots, remove } = await writePgliteSnapshots(written, await temporaryDirectory());
  onTestFinished(remove);

  const added = await writeMigrationDirectory({ ...FIRST, '002_two.sql': 'create table two (id integer);' });
  const db = await closing(openMigratedCopy(snapshots.migrated, added));
  expect((await db.introspection.getTables()).map((table) => table.name)).toEqual(['one', 'schema_migrations', 'two']);

  const edited = await writeMigrationDirectory({ '001_one.sql': 'create table one (id bigint);' });
  const close = vi.spyOn(PGlite.prototype, 'close');
  onTestFinished(() => {
    close.mockRestore();
  });
  await expect(openMigratedCopy(snapshots.migrated, edited)).rejects.toThrow(MigrationError);
  // The instance of the refused copy is not left open.
  expect(close).toHaveBeenCalledTimes(1);
});
