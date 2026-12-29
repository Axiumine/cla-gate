// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, onTestFinished, test, vi } from 'vitest';
import { ciDatabaseName, STALE_AFTER_SECONDS } from './ci-database.ts';
import { type LanDeps, passwordsOf, prepareLan, sweep } from './lan-postgres.ts';
import { collectIo, fakeServer, sqlError } from './test-support.ts';

const NOW = 1_800_000_000_000;
const OLD = ciDatabaseName(NOW - (STALE_AFTER_SECONDS + 60) * 1000, '0123456789ab');
const OLD_WORKER = `${OLD}_w2`;
const FRESH = ciDatabaseName(NOW - 60_000, 'abcdefabcdef');
const DEVELOPERS = 'cla_test_0123456789ab';
const FACTS = {
  number: 190_001,
  version: '19.1',
  rolsuper: false,
  rolcreaterole: false,
  runtime_login: false,
  runtime_inherited: false,
};
// A made-up value for a server that does not exist, spelled in pieces so no scanner takes it for a credential.
const SECRET = ['p%40ss', 'word'].join('');
const URL_ = `postgres://cla_ci:${SECRET}@db.invalid:5432/postgres`;
const ACTIONS = { CI_DATABASE_URL: URL_, GITHUB_ENV: '/runner/env', GITHUB_STEP_SUMMARY: '/runner/summary' };

const noWait = () => Promise.resolve();

/** A server whose clock says NOW, that answers the facts query with `facts` and the list of databases with `names`. */
function server(names: readonly string[] = [], facts: object = FACTS, failures: readonly (Error | undefined)[] = []) {
  return fakeServer(failures, (statement) => {
    if (statement.includes('server_version_num')) {
      return [facts];
    }
    if (statement.includes('epoch from now()')) {
      return [{ seconds: NOW / 1000 }];
    }
    return statement.startsWith('select datname') ? names.map((datname) => ({ datname })) : [];
  });
}

function lanDeps(admin = server()) {
  const appended: [string, string][] = [];
  const urls: string[] = [];
  const deps: LanDeps = {
    connect: (url) => {
      urls.push(url);
      return Promise.resolve(admin);
    },
    sleep: noWait,
    appendFile: (file, text) => {
      appended.push([file, text]);
    },
  };
  return { deps, appended, urls, admin };
}

const drops = (statements: readonly string[]) => statements.filter((each) => each.startsWith('drop'));

test('prepare masks the URL and both forms of the password first, then checks, sweeps and records the version', async () => {
  const { deps, appended, urls, admin } = lanDeps(server([OLD, FRESH]));
  const { io, out, err } = collectIo();
  await prepareLan(ACTIONS, io, deps);
  expect(urls).toEqual([URL_]);
  expect(out).toEqual([
    `::add-mask::postgres://cla_ci:p%2540ssword@db.invalid:5432/postgres`,
    '::add-mask::p%2540ssword',
    '::add-mask::p@ssword',
    'the server answers: PostgreSQL 19.1',
    `dropped the leftover database ${OLD}`,
    'sweep: 1 leftover database(s) dropped',
  ]);
  expect(err).toEqual([]);
  expect(appended).toEqual([['/runner/summary', '### PostgreSQL server of the CI role\n\nPostgreSQL 19.1\n\n']]);
  expect(drops(admin.statements)).toEqual([`drop database if exists "${OLD}"`]);
  expect(admin.ended()).toBe(1);
});

test('outside Actions nothing is masked or written, and neither the URL nor the password is printed', async () => {
  const { deps, appended } = lanDeps();
  const { io, out } = collectIo();
  await prepareLan({ CI_DATABASE_URL: URL_ }, io, deps);
  expect(out).toEqual(['the server answers: PostgreSQL 19.1', 'sweep: 0 leftover database(s) dropped']);
  expect(appended).toEqual([]);
});

test('the password is read as written and decoded, once when both are the same, and a broken escape stays as it is', () => {
  expect(passwordsOf('postgresql://u:p%40ss@h/db')).toEqual(['p%40ss', 'p@ss']);
  expect(passwordsOf('postgres://u:plain@h/db')).toEqual(['plain']);
  expect(passwordsOf('postgres://u:100%@h/db')).toEqual(['100%']);
  expect(passwordsOf('postgres://u@h/db')).toEqual([]);
});

test.each(['', 'not a url', 'https://u:topsecret@h/db', 'topsecret'])(
  'a CI_DATABASE_URL of %j is refused without a connection and without showing it',
  async (value) => {
    const { deps, urls } = lanDeps();
    const { io, out } = collectIo();
    const failure = await prepareLan({ CI_DATABASE_URL: value }, io, deps).then(
      () => 'accepted',
      (error: unknown) => String(error),
    );
    expect(failure).toContain('CI_DATABASE_URL is');
    expect(`${failure}${out.join('')}`).not.toContain('topsecret');
    expect(urls).toEqual([]);
  },
);

test('without the variable the message names the environment the job needs', async () => {
  await expect(prepareLan({}, collectIo().io, lanDeps().deps)).rejects.toThrow('ci:postgres start-shared');
});

test.each([
  ['PostgreSQL 18', { number: 180_007, version: '18.7' }, 'PostgreSQL 18.7, the tests need PostgreSQL 19'],
  ['PostgreSQL 20', { number: 200_000, version: '20.0' }, 'PostgreSQL 20.0, the tests need PostgreSQL 19'],
  ['a superuser', { rolsuper: true }, 'may change roles'],
  ['a role with CREATEROLE', { rolcreaterole: true }, 'may change roles'],
  ['a runtime role that can log in', { runtime_login: true }, 'the role cla_app can log in on this server'],
  ['a server without the runtime role', { runtime_login: null }, 'the server has no role cla_app'],
  ['a CI role that inherits the runtime role', { runtime_inherited: true }, 'the CI role inherits cla_app'],
])('%s is refused before anything is dropped, and the connection is closed', async (_what, facts, message) => {
  const admin = server([OLD], { ...FACTS, ...facts });
  await expect(prepareLan(ACTIONS, collectIo().io, lanDeps(admin).deps)).rejects.toThrow(message);
  expect(drops(admin.statements)).toEqual([]);
  expect(admin.ended()).toBe(1);
});

test('the refusal of a login says what the danger is and how to end it', async () => {
  const { deps } = lanDeps(server([], { ...FACTS, runtime_login: true }));
  await expect(prepareLan(ACTIONS, collectIo().io, deps)).rejects.toThrow(
    'whoever holds the CI password could set its password and log in as it: run `alter role cla_app nologin password null`',
  );
});

test('versions 19.0 and the last 19 are accepted', async () => {
  for (const number of [190_000, 199_999]) {
    const { deps } = lanDeps(server([], { ...FACTS, number }));
    await expect(prepareLan(ACTIONS, collectIo().io, deps)).resolves.toBeUndefined();
  }
});

test('a server that answers something else than the facts is refused', async () => {
  const admin = server([], {});
  await expect(prepareLan(ACTIONS, collectIo().io, lanDeps(admin).deps)).rejects.toThrow('invalid_type');
});

// The list the server gives is already narrowed to CI's own, and the rule is applied to it again: even a server that
// answered with every database it has loses only the stale ones of CI, and never one with force.
test('the sweep drops the stale CI databases and nothing else, whatever the server lists', async () => {
  const admin = server([
    DEVELOPERS,
    `${DEVELOPERS}_w1`,
    'postgres',
    'template1',
    'cla',
    OLD,
    OLD_WORKER,
    FRESH,
    `${OLD}x`,
  ]);
  const { io, out } = collectIo();
  await sweep(admin, io, noWait);
  expect(drops(admin.statements)).toEqual([
    `drop database if exists "${OLD}"`,
    `drop database if exists "${OLD_WORKER}"`,
  ]);
  expect(out.at(-1)).toBe('sweep: 2 leftover database(s) dropped');
});

test('the list is asked for the databases this role owns that start as CI writes them', async () => {
  const admin = server();
  await sweep(admin, collectIo().io, noWait);
  expect(admin.statements).toHaveLength(2);
  expect(admin.statements[0]).toBe('select extract(epoch from now())::float8 as seconds');
  expect(admin.statements[1]).toContain("starts_with(datname, 'cla_ci_')");
  expect(admin.statements[1]).toContain('datdba = (select oid from pg_roles where rolname = current_user)');
});

// The clock of the machine that sweeps is moved days ahead and days behind: neither may change what goes.
test.each([
  ['ahead', NOW + 10 * 86_400_000],
  ['behind', NOW - 10 * 86_400_000],
])("the age of a database is told by the server's clock, with the job's clock days %s", async (_what, time) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(time);
  const admin = server([OLD, FRESH]);
  await sweep(admin, collectIo().io, noWait);
  expect(drops(admin.statements)).toEqual([`drop database if exists "${OLD}"`]);
});

test('a server that tells no time has nothing dropped', async () => {
  const admin = fakeServer([], () => []);
  await expect(sweep(admin, collectIo().io, noWait)).rejects.toThrow('too_small');
  expect(drops(admin.statements)).toEqual([]);
});

test('a leftover that cannot be dropped is a warning of one line and the others still go', async () => {
  const denied = sqlError('42501', 'permission denied\n::error::forged');
  const admin = server([OLD, OLD_WORKER], FACTS, [undefined, undefined, denied]);
  const { io, out } = collectIo();
  await sweep(admin, io, noWait);
  expect(out).toEqual([
    `::warning title=PostgreSQL sweep::could not drop ${OLD}: permission denied`,
    `dropped the leftover database ${OLD_WORKER}`,
    'sweep: 1 leftover database(s) dropped',
  ]);
});
