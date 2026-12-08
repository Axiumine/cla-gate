// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import path from 'node:path';
import { expect, test } from 'vitest';
import { PARITY_WORKERS, runPostgresTestsCli, type TestsDeps } from './postgres-tests-cli.ts';
import { systemDeps } from './postgres-tests-deps.ts';
import type { RealPostgresFiles } from './real-postgres-files.ts';
import { collectIo, exists } from './test-support.ts';

const LAN = ['src/a.test.ts', 'src/b.test.ts'];
const ROLES = ['src/r.test.ts'];
const CONTAINER = { DATABASE_URL: 'postgres://postgres:pw@127.0.0.1:40000/postgres', CLA_PG_CONTAINER: 'cla-pg-1' };
const SHARED = { DATABASE_URL: 'postgres://cla_ci:pw@db.invalid:5432/postgres' };

interface Spawn {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

function testsDeps(files: RealPostgresFiles = { lan: LAN, roles: ROLES }, code = 0) {
  const spawns: Spawn[] = [];
  const deps: TestsDeps = {
    files: () => files,
    run: (command, args, env) => {
      spawns.push({ command, args, env });
      return Promise.resolve(code);
    },
  };
  return { deps, spawns };
}

async function run(mode: readonly string[], env: Readonly<Record<string, string>>, files?: RealPostgresFiles) {
  const { deps, spawns } = testsDeps(files);
  const { io, err } = collectIo();
  const code = await runPostgresTestsCli(mode, env, io, deps);
  return { code, err, spawns };
}

const SERVER = ['vitest', 'run', '--project', 'server'];

// Every flag is set in every run, so one left in the environment of a job changes nothing.
test('lan runs the LAN files one at a time on a real server, with the role tests off and CI database names', async () => {
  const { code, spawns } = await run(['lan'], { ...SHARED, CLA_ROLE_TESTS: '1', CLA_PG_PER_WORKER: '1' });
  expect(code).toBe(0);
  expect(spawns).toEqual([
    {
      command: 'yarn',
      args: [...SERVER, ...LAN],
      env: { REQUIRE_REAL_POSTGRES: '1', CLA_ROLE_TESTS: '', CLA_TEST_CI_DATABASES: '1', CLA_PG_PER_WORKER: '' },
    },
  ]);
});

test('roles runs the role files with the role tests on, one file at a time', async () => {
  const { spawns } = await run(['roles'], { ...CONTAINER, CLA_TEST_CI_DATABASES: '1', CLA_PG_PER_WORKER: '1' });
  expect(spawns).toEqual([
    {
      command: 'yarn',
      args: [...SERVER, ...ROLES],
      env: { REQUIRE_REAL_POSTGRES: '1', CLA_ROLE_TESTS: '1', CLA_TEST_CI_DATABASES: '', CLA_PG_PER_WORKER: '' },
    },
  ]);
});

// Which files it leaves out is the project's own doing (scripts/ci/files-in-parallel.test.ts).
test('parity runs the server project with four workers, a database for each, and the role tests off', async () => {
  const { spawns } = await run(['parity'], { ...SHARED, CLA_ROLE_TESTS: '1' });
  expect(PARITY_WORKERS).toBe(4);
  expect(spawns).toEqual([
    {
      command: 'yarn',
      args: [...SERVER, '--maxWorkers=4'],
      env: { REQUIRE_REAL_POSTGRES: '1', CLA_ROLE_TESTS: '', CLA_TEST_CI_DATABASES: '1', CLA_PG_PER_WORKER: '1' },
    },
  ]);
});

// Node itself, not Yarn: a signal to the step has to reach the soak, which drops its database on it.
test('soak runs what `yarn soak` runs, with CI database names so that a later job can sweep what a killed run leaves', async () => {
  const { code, spawns } = await run(['soak'], { ...SHARED, CLA_ROLE_TESTS: '1', CLA_PG_PER_WORKER: '1' });
  expect(code).toBe(0);
  expect(spawns).toEqual([
    {
      command: 'node',
      args: ['--expose-gc', 'scripts/soak/soak.ts', 'server'],
      env: { REQUIRE_REAL_POSTGRES: '1', CLA_ROLE_TESTS: '', CLA_TEST_CI_DATABASES: '1', CLA_PG_PER_WORKER: '' },
    },
  ]);
});

test.each([
  ['a server that is not on the loopback interface', { ...CONTAINER, ...SHARED }],
  ['a loopback server that is no container of the job', { DATABASE_URL: CONTAINER.DATABASE_URL }],
  ['an empty container name', { ...CONTAINER, CLA_PG_CONTAINER: '' }],
  ['a host that only starts like the loopback', { ...CONTAINER, DATABASE_URL: 'postgres://u:p@127.0.0.1.evil/db' }],
  ['a value that is no URL', { ...CONTAINER, DATABASE_URL: 'secret-text' }],
])('the role tests are refused on %s, and nothing runs', async (_what, env) => {
  const { code, err, spawns } = await run(['roles'], env);
  expect(code).toBe(1);
  expect(spawns).toEqual([]);
  expect(err).toEqual([
    'ci-postgres-tests roles: the role tests run only on the container of `ci:postgres start` (CLA_PG_CONTAINER, DATABASE_URL on 127.0.0.1)',
  ]);
});

test.each(['lan', 'roles', 'parity', 'soak'])(
  '%s without DATABASE_URL is refused instead of running on PGlite',
  async (mode) => {
    const { code, err, spawns } = await run([mode], { CLA_PG_CONTAINER: 'cla-pg-1' });
    expect([code, spawns, err]).toEqual([1, [], [`ci-postgres-tests ${mode}: DATABASE_URL is empty`]]);
  },
);

test.each([
  ['lan', { lan: [], roles: ROLES }],
  ['roles', { lan: LAN, roles: [] }],
  ['parity', { lan: [], roles: ROLES }],
  ['parity', { lan: LAN, roles: [] }],
])('%s with an empty list is refused: Vitest would run everything or leave nothing out', async (mode, files) => {
  const { code, err, spawns } = await run([mode], CONTAINER, files);
  expect([code, spawns]).toEqual([1, []]);
  expect(err).toEqual([`ci-postgres-tests ${mode}: no real-Postgres test file was found: refusing to run`]);
});

test.each([[[]], [['all']], [['lan', 'x']], [['--help']]])('%j is a usage error', async (argv) => {
  const { code, err, spawns } = await run(argv, SHARED);
  expect([code, spawns, err]).toEqual([2, [], ['usage: ci-postgres-tests <lan|roles|parity|soak>']]);
});

test('the exit code is the one of the test run', async () => {
  const { deps } = testsDeps(undefined, 3);
  expect(await runPostgresTestsCli(['lan'], SHARED, collectIo().io, deps)).toBe(3);
});

test('the system dependencies list the files of this checkout and run a real child', async () => {
  const { lan, roles } = systemDeps.files();
  const root = path.resolve(import.meta.dirname, '../../..');
  expect(roles.length).toBeGreaterThan(0);
  expect([...lan, ...roles].filter((file) => !exists(path.join(root, file)))).toEqual([]);
  await expect(systemDeps.run('node', ['--eval', 'process.exit(7)'], {})).resolves.toBe(7);
});
