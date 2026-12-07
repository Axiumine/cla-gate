// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import { createPgDatabase } from '../../src/server/adapters/db/pg.ts';
import { openPostgresDatabase, runtimeUrlOf } from './postgres-database.ts';
import { type PostgresDeps, systemPostgres } from './postgres-run.ts';
import type { StopEvent } from './stop-guard.ts';

const URL_OF_SERVER = 'postgres://ci:made-up@db.example.test:5432/postgres';

type Step = 'create' | 'end' | 'open' | 'destroy' | 'remove' | 'force';

interface Fakes {
  readonly rows?: readonly unknown[];
  readonly migrateCode?: number;
  /** The steps that fail. `end` is the close of the connection the database was made on, the second one. */
  readonly failing?: readonly Step[];
  /** What making the database waits for. */
  readonly creating?: Promise<undefined>;
}

/** What one query was, as the calls record it. */
function queryOf(text: string): string {
  if (text.includes('extract(epoch')) {
    return 'clock';
  }
  if (text.includes('with (force)')) {
    return `force drop ${text.split('"')[1]}`;
  }
  return text.includes('create role cla_app') ? 'ensure role' : 'inspect';
}

/** The calls in order; one of a step that is to fail rejects. */
function recorder(failing: readonly Step[]) {
  const calls: string[] = [];
  const done = (call: string, step?: Step): Promise<void> => {
    calls.push(call);
    const fails = step !== undefined && failing.includes(step);
    return fails ? Promise.reject(new Error(`${step} failed`)) : Promise.resolve();
  };
  return { calls, done };
}

type Recorder = ReturnType<typeof recorder>;

/** The signals of the process, and its end. */
function fakeStops({ calls }: Recorder) {
  const events = new EventEmitter<Record<StopEvent, [cause?: unknown]>>();
  const exit = vi.fn<(code: number) => void>((code) => {
    calls.push(`exit ${code}`);
  });
  const stops: PostgresDeps['stops'] = {
    on: (event, listener) => events.on(event, listener),
    off: (event, listener) => events.off(event, listener),
    exit,
  };
  return { stops, events, exit, listeners: () => events.eventNames().length };
}

function fakeConnect({ calls, done }: Recorder, rows: readonly unknown[]): PostgresDeps['connect'] {
  let connections = 0;
  return (url) => {
    calls.push(`connect ${new URL(url).pathname}`);
    connections += 1;
    const makesIt = connections === 2;
    return Promise.resolve({
      query: async (text) => {
        const call = queryOf(text);
        await done(call, call.startsWith('force drop') ? 'force' : undefined);
        return { rows: call === 'clock' ? [{ seconds: 1_000_000_000 }] : rows };
      },
      end: () => done('end', makesIt ? 'end' : undefined),
    });
  };
}

/** The owner's connection: a real pool that never connects, because the soak does nothing here with it but end it. */
function fakeOpen({ calls, done }: Recorder, failing: readonly Step[]) {
  let onError: ((error: Error) => void) | undefined;
  const open: PostgresDeps['open'] = (options) => {
    calls.push(`open ${options.connectionString}`);
    if (failing.includes('open')) {
      throw new Error('open failed');
    }
    onError = options.onError;
    const db = createPgDatabase({ connectionString: 'postgres://nobody@127.0.0.1:1/none', onError: options.onError });
    vi.spyOn(db, 'destroy').mockImplementation(() => done('destroy owner', 'destroy'));
    return db;
  };
  return { open, fail: () => onError?.(new Error('postgres://secret')) };
}

/** A server in memory: it records what was asked of it, in order. */
function fakeServer({ rows = [{ name: 'postgres', holds_migrations: false }], ...fakes }: Fakes = {}) {
  const record = recorder(fakes.failing ?? []);
  const { calls, done } = record;
  const { stops, ...signals } = fakeStops(record);
  const { open, fail } = fakeOpen(record, fakes.failing ?? []);
  const deps: PostgresDeps = {
    stops,
    open,
    connect: fakeConnect(record, rows),
    randomHex: () => 'abc123',
    createOwn: async (_admin, name, env) => {
      await done(`create ${name} ${env['MARK']}`, 'create');
      await fakes.creating;
      calls.push('created');
    },
    removeRun: (_admin, name) => done(`remove ${name}`, 'remove'),
    migrate: async (options) => {
      await done(`migrate ${new URL(String(options.env['MIGRATION_DATABASE_URL'])).pathname}`);
      return fakes.migrateCode ?? 0;
    },
  };
  return { deps, calls, fail, ...signals };
}

const ENV = { DATABASE_URL: URL_OF_SERVER, MARK: 'env' };
const REMOVAL = ['connect /postgres', 'remove cla_test_abc123', 'end'];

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
    'clock',
    'end',
    'connect /postgres',
    'create cla_test_abc123 env',
    'created',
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

test.each(['create', 'end', 'open'] as const)(
  'a failure right after the database was made still removes it (%s)',
  async (step) => {
    const server = fakeServer({ failing: [step] });
    await expect(openPostgresDatabase(ENV, io().io, server.deps)).rejects.toThrow(`${step} failed`);
    expect(server.calls.slice(-3)).toEqual(REMOVAL);
    expect(server.listeners()).toBe(0);
  },
);

test('an owner connection that does not close still has the database removed', async () => {
  const server = fakeServer({ failing: ['destroy'] });
  const database = await openPostgresDatabase(ENV, io().io, server.deps);
  await expect(database.drop()).rejects.toThrow('destroy failed');
  expect(server.calls.slice(-3)).toEqual(REMOVAL);
});

test('a database that could not be removed is named, so that somebody can remove it', async () => {
  const server = fakeServer({ failing: ['remove'] });
  const lines = io();
  const database = await openPostgresDatabase(ENV, lines.io, server.deps);
  await expect(database.drop()).rejects.toThrow('remove failed');
  expect(lines.err).toEqual(['soak: the database cla_test_abc123 could not be dropped: drop it by hand']);
});

test('the failure that is reported is the first one, also when the database then stays', async () => {
  const server = fakeServer({ failing: ['open', 'remove'] });
  const lines = io();
  await expect(openPostgresDatabase(ENV, lines.io, server.deps)).rejects.toThrow('open failed');
  expect(lines.err).toEqual(['soak: the database cla_test_abc123 could not be dropped: drop it by hand']);
});

test('a signal while a database that cannot be made is asked for still looks for it', async () => {
  const made = Promise.withResolvers<undefined>();
  const server = fakeServer({ creating: made.promise });
  const opened = openPostgresDatabase(ENV, io().io, server.deps);
  const refused = expect(opened).rejects.toThrow('no room');
  await vi.waitFor(() => {
    expect(server.calls).toContain('create cla_test_abc123 env');
  });
  server.events.emit('SIGINT');
  made.reject(new Error('no room'));
  await refused;
  await vi.waitFor(() => {
    expect(server.exit).toHaveBeenCalledWith(130);
  });
  expect(server.calls).toContain('force drop cla_test_abc123');
});

test('a run of CI gets the name its sweep knows', async () => {
  const server = fakeServer();
  const database = await openPostgresDatabase({ ...ENV, CLA_TEST_CI_DATABASES: '1' }, io().io, server.deps);
  expect(new URL(database.url).pathname).toBe('/cla_ci_1000000000_abc123');
});

test.each([
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
] as const)(
  '%s drops the database by force, with the server still connected, and ends with %i',
  async (signal, code) => {
    const server = fakeServer();
    const lines = io();
    await openPostgresDatabase(ENV, lines.io, server.deps);
    server.calls.length = 0;
    server.events.emit(signal);
    await vi.waitFor(() => {
      expect(server.exit).toHaveBeenCalledWith(code);
    });
    expect(server.calls).toEqual(['connect /postgres', 'force drop cla_test_abc123', 'end', `exit ${code}`]);
    expect(lines.err).toEqual([`soak: ${signal}: dropping the database cla_test_abc123`]);
  },
);

test('a signal while the database is being made waits for it, then drops it', async () => {
  const made = Promise.withResolvers<undefined>();
  const server = fakeServer({ creating: made.promise });
  const opened = openPostgresDatabase(ENV, io().io, server.deps);
  await vi.waitFor(() => {
    expect(server.calls).toContain('create cla_test_abc123 env');
  });
  server.events.emit('SIGTERM');
  await new Promise(setImmediate);
  expect(server.calls.join()).not.toContain('force drop');
  made.resolve(undefined);
  await vi.waitFor(() => {
    expect(server.exit).toHaveBeenCalledWith(143);
  });
  expect(server.calls.indexOf('force drop cla_test_abc123')).toBeGreaterThan(server.calls.indexOf('created'));
  await opened.then((database) => database.drop());
});

test('a forced drop that the server refuses falls back to the drop of the test runs', async () => {
  const server = fakeServer({ failing: ['force'] });
  await openPostgresDatabase(ENV, io().io, server.deps);
  server.events.emit('SIGINT');
  await vi.waitFor(() => {
    expect(server.exit).toHaveBeenCalledWith(130);
  });
  expect(server.calls.slice(-4)).toEqual([...REMOVAL, 'exit 130']);
});

test('once the database is removed, a signal is left to end the process as ever', async () => {
  const server = fakeServer();
  const database = await openPostgresDatabase(ENV, io().io, server.deps);
  expect(server.listeners()).toBe(4);
  await database.drop();
  expect(server.listeners()).toBe(0);
});

test('the real server housekeeping is that of the test runs, with a new name every time', () => {
  expect(systemPostgres.randomHex()).toMatch(/^[0-9a-f]{12}$/);
  expect(systemPostgres.randomHex()).not.toBe(systemPostgres.randomHex());
});
