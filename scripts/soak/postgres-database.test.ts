// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test, vi } from 'vitest';
import { createPgDatabase } from '../../src/server/adapters/db/pg.ts';
import { openPostgresDatabase, runtimeUrlOf } from './postgres-database.ts';
import { type PostgresDeps, systemPostgres } from './postgres-run.ts';

const URL_OF_SERVER = 'postgres://ci:made-up@db.example.test:5432/postgres';

interface Fakes {
  readonly rows?: readonly unknown[];
  readonly migrateCode?: number;
}

/** A server in memory: it records what was asked of it, in order. */
function fakeServer({ rows = [{ name: 'postgres', holds_migrations: false }], migrateCode = 0 }: Fakes = {}) {
  const calls: string[] = [];
  const destroy = vi.fn(() => {
    calls.push('destroy owner');
    return Promise.resolve();
  });
  let onError: ((error: Error) => void) | undefined;
  const deps: PostgresDeps = {
    connect: (url) => {
      calls.push(`connect ${new URL(url).pathname}`);
      return Promise.resolve({
        query: (text) => {
          calls.push(text.includes('create role cla_app') ? 'ensure role' : 'inspect');
          return Promise.resolve({ rows });
        },
        end: () => {
          calls.push('end');
          return Promise.resolve();
        },
      });
    },
    randomHex: () => 'abc123',
    createRun: (_admin, env, hex) => {
      calls.push(`create ${env['MARK']} ${hex}`);
      return Promise.resolve('cla_test_abc123');
    },
    removeRun: (_admin, name) => {
      calls.push(`remove ${name}`);
      return Promise.resolve();
    },
    migrate: (options) => {
      calls.push(`migrate ${new URL(String(options.env['MIGRATION_DATABASE_URL'])).pathname}`);
      return Promise.resolve(migrateCode);
    },
    open: (options) => {
      calls.push(`open ${options.connectionString}`);
      onError = options.onError;
      // A real pool that never connects: the soak does nothing here with the owner connection but end it.
      const db = createPgDatabase({ connectionString: 'postgres://nobody@127.0.0.1:1/none', onError: options.onError });
      vi.spyOn(db, 'destroy').mockImplementation(destroy);
      return db;
    },
  };
  return { deps, calls, fail: () => onError?.(new Error('postgres://secret')) };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) } };
}

test('every session of the server is switched to the runtime role', () => {
  expect(new URL(runtimeUrlOf(URL_OF_SERVER)).searchParams.get('options')).toBe('-c role=cla_app');
});

test('a database of its own is made, migrated by the owner, served as cla_app and removed at the end', async () => {
  const server = fakeServer();
  const lines = io();
  const database = await openPostgresDatabase({ DATABASE_URL: URL_OF_SERVER, MARK: 'env' }, lines.io, server.deps);
  const owner = 'postgres://ci:made-up@db.example.test:5432/cla_test_abc123';
  expect(database.url).toBe(runtimeUrlOf(owner));
  // The server opens the database itself, as in production; only its queue polls faster.
  expect(Object.keys(database.boot)).toEqual(['createJobQueue']);
  expect(server.calls).toEqual([
    'connect /postgres',
    'inspect',
    'ensure role',
    'create env abc123',
    'end',
    'migrate /cla_test_abc123',
    `open ${owner}`,
  ]);
  expect(lines.out).toEqual(['soak database cla_test_abc123']);
  server.fail();
  expect(lines.err).toEqual(['soak: a connection of the owner failed']);
  server.calls.length = 0;
  await database.drop();
  expect(server.calls).toEqual(['destroy owner', 'connect /postgres', 'remove cla_test_abc123', 'end']);
});

test('no URL is an error that says what to do, before anything is connected', async () => {
  const server = fakeServer();
  await expect(openPostgresDatabase({}, io().io, server.deps)).rejects.toThrow('DATABASE_URL is empty');
  expect(server.calls).toEqual([]);
});

test('the database of an application is refused, and its connection closed', async () => {
  const server = fakeServer({ rows: [{ name: 'cla', holds_migrations: true }] });
  const opened = openPostgresDatabase({ DATABASE_URL: URL_OF_SERVER }, io().io, server.deps);
  await expect(opened).rejects.toThrow(/cla/);
  expect(server.calls).toEqual(['connect /postgres', 'inspect', 'end']);
});

test('a migration that fails removes the database it was run on', async () => {
  const server = fakeServer({ migrateCode: 1 });
  const opened = openPostgresDatabase({ DATABASE_URL: URL_OF_SERVER, MARK: 'env' }, io().io, server.deps);
  await expect(opened).rejects.toThrow('the migrations of the soak database failed');
  expect(server.calls.slice(-4)).toEqual([
    'migrate /cla_test_abc123',
    'connect /postgres',
    'remove cla_test_abc123',
    'end',
  ]);
});

test('the real server housekeeping is that of the test runs, with a new name every time', () => {
  expect(systemPostgres.randomHex()).toMatch(/^[0-9a-f]{12}$/);
  expect(systemPostgres.randomHex()).not.toBe(systemPostgres.randomHex());
});
