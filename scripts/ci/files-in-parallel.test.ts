// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { execFile } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { configDefaults } from 'vitest/config';
import { filesInParallel, serverExclude } from '../../vitest.projects.ts';
import { compareNames } from '../code-caps/types.ts';
import { repoText } from '../semgrep-rules/test-support.ts';
import { realPostgresFiles, serverTestFiles } from './lib/real-postgres-files.ts';

// How the `server` project of Vitest follows CLA_PG_PER_WORKER (vitest.projects.ts): test files run one at a time on a real
// server unless every worker has a database of its own, and then the files that cannot share the server are not part of it.

const ROOT = path.resolve(import.meta.dirname, '../..');
const SERVER = 'postgres://user:pw@127.0.0.1:1/db';
const PER_WORKER = { DATABASE_URL: SERVER, CLA_PG_PER_WORKER: '1' };
const WITHOUT_WEB = [...configDefaults.exclude, 'src/web/**'];
const { lan, roles } = realPostgresFiles(ROOT);
const LISTED = [...lan, ...roles];

test.each([
  ['PGlite', {}, true],
  ['an empty DATABASE_URL', { DATABASE_URL: '' }, true],
  ['a real server', { DATABASE_URL: SERVER }, false],
  ['a real server with a database per worker', PER_WORKER, true],
  ['another value of the flag', { DATABASE_URL: SERVER, CLA_PG_PER_WORKER: 'true' }, false],
])('on %s test files run in parallel: %s', (_what, env, expected) => {
  expect(filesInParallel(env)).toBe(expected);
});

test('the Vitest configuration asks that function', () => {
  expect(repoText('vitest.config.ts')).toContain('fileParallelism: filesInParallel(process.env),');
});

test.each([
  ['PGlite', {}],
  ['PGlite with the flag left set', { CLA_PG_PER_WORKER: '1' }],
  ['a real server, one file at a time', { DATABASE_URL: SERVER }],
  ['another value of the flag', { DATABASE_URL: SERVER, CLA_PG_PER_WORKER: 'true' }],
])('on %s the server project leaves out the web tests only', (_what, env) => {
  expect(serverExclude(env, ROOT)).toEqual(WITHOUT_WEB);
});

test('with a database per worker it also leaves out every file of both lists', () => {
  expect(serverExclude(PER_WORKER, ROOT)).toEqual([...WITHOUT_WEB, ...LISTED]);
  // The entries are read as globs: a path with a glob character would match something else than itself.
  expect(LISTED.filter((file) => !/^[\w./-]+$/.test(file))).toEqual([]);
});

// Asked of Vitest itself, which starts no test and no global setup: an option that only looks as if it excluded the files
// (its own `--exclude` reaches no project) would run them side by side against one database.
test('Vitest, asked for the files of a parallel run, lists every server test file but the listed ones', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [path.join(ROOT, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly', '--json', '--project', 'server'],
    { cwd: ROOT, env: { ...process.env, ...PER_WORKER, FORCE_COLOR: '0' } },
  );
  const rest = serverTestFiles(ROOT).filter((file) => !LISTED.includes(file));
  const listed = [...stdout.matchAll(/"file": "([^"]+)"/g)].map((match) => path.relative(ROOT, String(match[1])));
  expect(listed.toSorted(compareNames)).toEqual(rest.toSorted(compareNames));
});
