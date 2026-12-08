// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { sql } from 'kysely';
import { expect, onTestFinished, test, vi } from 'vitest';
import { fakeServer, sqlError } from '../../../../../scripts/ci/lib/test-support.ts';
import { freshPgliteDatabase } from '../snapshot/test-support.ts';
import {
  createRunDatabase,
  ENSURE_RUNTIME_ROLE,
  isPerWorker,
  PER_WORKER,
  removeRunDatabase,
  runDatabaseName,
  workerDatabaseUrl,
} from './test-support.ts';

// The throw-away databases of a real-Postgres run, against a scripted server: which statements are sent, with which names.
// The same functions run against a real server in global-setup.test.ts.

const CI = { CLA_TEST_CI_DATABASES: '1' };
const PARALLEL = { CLA_PG_PER_WORKER: '1' };
const RUN = 'cla_test_0123456789ab';
const URL_ = `postgres://u:p@db.invalid:5432/${RUN}?sslmode=disable`;
const HEX = '0123456789ab';
const noWait = () => Promise.resolve();
/** The time the scripted server tells, years away from the clock of the machine that runs this. */
const SERVER_SECONDS = 2_000_000_000.75;
const CLOCK = 'select extract(epoch from now())::float8 as seconds';
const clockServer = () => fakeServer([], (statement) => (statement === CLOCK ? [{ seconds: SERVER_SECONDS }] : []));

test('a database per worker is asked for with exactly CLA_PG_PER_WORKER=1', () => {
  expect(PER_WORKER).toBe('CLA_PG_PER_WORKER');
  expect([isPerWorker(PARALLEL), isPerWorker({ [PER_WORKER]: 'true' }), isPerWorker({})]).toEqual([true, false, false]);
});

test("a run is named cla_test_<hex>, and CI's with a timestamp only for exactly CLA_TEST_CI_DATABASES=1", () => {
  const name = (env: Record<string, string>) => runDatabaseName(env, 1_800_000_000_000, '0123456789ab');
  expect(name({})).toBe(RUN);
  expect(name({ CLA_TEST_CI_DATABASES: 'yes' })).toBe(RUN);
  expect(name(CI)).toBe('cla_ci_1800000000_0123456789ab');
});

test('an ordinary run creates one database and nothing else', async () => {
  const server = clockServer();
  await expect(createRunDatabase(server, {}, HEX, noWait)).resolves.toBe(RUN);
  expect(server.statements).toEqual([CLOCK, `create database "${RUN}" template template0`]);
});

test("a CI run's database is named by the server's clock and does not wait for the standbys", async () => {
  const server = clockServer();
  const name = 'cla_ci_2000000000_0123456789ab';
  await expect(createRunDatabase(server, CI, HEX, noWait)).resolves.toBe(name);
  expect(server.statements).toEqual([
    CLOCK,
    `create database "${name}" template template0`,
    `alter database "${name}" set synchronous_commit = off`,
  ]);
});

test('with a database per worker the runtime role is made once, with the database of the run', async () => {
  const server = clockServer();
  await createRunDatabase(server, PARALLEL, HEX, noWait);
  expect(server.statements.at(-1)).toBe(ENSURE_RUNTIME_ROLE);
});

// On a PGlite of its own, where the role does not exist yet, whatever server the run uses.
test('the statement for the runtime role makes it without a login, and leaves it alone the second time', async () => {
  const db = await freshPgliteDatabase();
  onTestFinished(async () => {
    await db.destroy();
  });
  await sql.raw(ENSURE_RUNTIME_ROLE).execute(db);
  await sql.raw(ENSURE_RUNTIME_ROLE).execute(db);
  const { rows } = await sql`select rolcanlogin from pg_roles where rolname = 'cla_app'`.execute(db);
  expect(rows).toEqual([{ rolcanlogin: false }]);
});

const listing = (names: readonly string[]) => (statement: string) =>
  statement.startsWith('select datname') ? names.map((datname) => ({ datname })) : [];

test("removing a run drops its workers' databases first, then its own, and no other", async () => {
  const server = fakeServer([], listing([`${RUN}_w1`, `${RUN}_w2`, `${RUN}_wide`, `${RUN}_w1_copy`]));
  await removeRunDatabase(server, RUN, {}, noWait);
  expect(server.values[0]).toEqual([`${RUN}_w`]);
  expect(server.statements.slice(1)).toEqual(
    [`${RUN}_w1`, `${RUN}_w2`, RUN].map((name) => `drop database if exists "${name}"`),
  );
});

test('a database that cannot be dropped is an error, because nobody else would remove it', async () => {
  const denied = sqlError('42501', 'permission denied');
  const server = fakeServer([undefined, denied], listing([`${RUN}_w1`]));
  await expect(removeRunDatabase(server, RUN, {}, noWait)).rejects.toBe(denied);
});

test('in a CI run it is a warning and the others are still dropped: the sweep removes it later', async () => {
  const warn = vi.spyOn(console, 'warn').mockReturnValue();
  const server = fakeServer([undefined, sqlError('42501', 'permission denied')], listing([`${RUN}_w1`]));
  await removeRunDatabase(server, RUN, CI, noWait);
  expect(server.statements.at(-1)).toBe(`drop database if exists "${RUN}"`);
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    `could not drop ${RUN}_w1: Error: permission denied; the sweep of a later CI job removes it`,
  );
  warn.mockRestore();
});

/** `connect` for {@link workerDatabaseUrl}, recording the URLs it was given. */
function connecting(server = fakeServer()) {
  const urls: string[] = [];
  const connect = (url: string) => {
    urls.push(url);
    return Promise.resolve(server);
  };
  return { connect, urls, server };
}

test.each([
  ['PGlite', undefined, { ...PARALLEL, VITEST_POOL_ID: '1' }],
  ['a serial run', URL_, { VITEST_POOL_ID: '1' }],
  ['a process that is no Vitest worker', URL_, PARALLEL],
])('%s uses the URL of the run and creates nothing', async (_what, url, env) => {
  const { connect, urls } = connecting();
  await expect(workerDatabaseUrl(url, env, connect, noWait)).resolves.toBe(url);
  expect(urls).toEqual([]);
});

const WORKER = { ...PARALLEL, VITEST_POOL_ID: '3' };

test('a worker gets <run>_w<pool id>, made through the run database, with the rest of the URL kept', async () => {
  const { connect, urls, server } = connecting();
  await expect(workerDatabaseUrl(URL_, { ...WORKER, ...CI }, connect, noWait)).resolves.toBe(
    `postgres://u:p@db.invalid:5432/${RUN}_w3?sslmode=disable`,
  );
  expect(urls).toEqual([URL_]);
  expect(server.statements).toEqual([
    `create database "${RUN}_w3" template template0`,
    `alter database "${RUN}_w3" set synchronous_commit = off`,
  ]);
  expect(server.ended()).toBe(1);
});

test('the database an earlier file of the same slot made is used again', async () => {
  const { connect, server } = connecting(fakeServer([sqlError('42P04', 'already exists')]));
  await expect(workerDatabaseUrl(URL_, WORKER, connect, noWait)).resolves.toContain(`/${RUN}_w3?`);
  expect(server.ended()).toBe(1);
});

test('any other failure to create it is passed on, and the connection is closed', async () => {
  const denied = sqlError('42501', 'permission denied to create database');
  const { connect, server } = connecting(fakeServer([denied]));
  await expect(workerDatabaseUrl(URL_, WORKER, connect, noWait)).rejects.toBe(denied);
  expect(server.ended()).toBe(1);
});
