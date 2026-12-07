// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tempDir } from '../../code-caps/test-support.ts';
import { compareNames } from '../../code-caps/types.ts';
import { classify, realPostgresFiles, serverTestFiles } from './real-postgres-files.ts';
import { readText } from './test-support.ts';

// The CI jobs are split by these lists: `postgres` runs them, `postgres-parity` runs the server project without them. A
// file that uses the harness of a real server and is missing here would run in parallel against a database per worker, so
// the second half of this file checks the real tree against the lists by another route: what each file imports.

const ROOT = path.resolve(import.meta.dirname, '../../..');

const one = (text: string) => classify([{ path: 'src/x.test.ts', text }]);
const NONE = { lan: [], roles: [] };
const LAN = { lan: ['src/x.test.ts'], roles: [] };
const ROLES = { lan: [], roles: ['src/x.test.ts'] };

// Assembled from pieces, so that this file's own text holds none of the names it looks for.
const roleWrapper = ['realPostgres', 'RolesOnly'].join('');

test.each([
  ['a real-server test', "realPostgresOnly('x', async () => {});", LAN],
  ['the URL guard', 'const url = requireTestDatabaseUrl(value);', LAN],
  ['independent connections', 'const two = withConnections(2);', LAN],
  ['connections to a URL', 'const two = connectionsTo(url, 2);', LAN],
  ['a database opened by hand', 'await openTestDatabase(undefined);', LAN],
  ['the injected URL', "const url = inject('testDatabaseUrl');", LAN],
  ['the injected URL in another quote', 'const url = inject( "testDatabaseUrl" );', LAN],
  ['a role test', `${roleWrapper}('x', async () => {});`, ROLES],
  ['an imported role wrapper', `import {\n  engineOf,\n  ${roleWrapper},\n} from './test-support.ts';`, ROLES],
  ['a comment that names the role wrapper', `// through realPostgresOnly / ${roleWrapper} (test-support.ts)`, LAN],
  ['an ordinary database test', 'const { db } = await emptyTestDatabase();', NONE],
  ['another injected value', "inject('pgliteSnapshots');", NONE],
  ['the URL builder of the guard', 'testDatabaseUrl(url, name);', NONE],
  ['a longer name', 'myWithConnectionsCount(2);', NONE],
])('%s', (_what, text, expected) => {
  expect(one(text)).toEqual(expected);
});

test('the lists come in name order', () => {
  const sources = ['src/b.test.ts', 'src/a.test.ts'].map((file) => ({ path: file, text: 'withConnections(1)' }));
  expect(classify(sources).lan).toEqual(['src/a.test.ts', 'src/b.test.ts']);
});

test('the server test files are those of src, without the web app and without helpers', () => {
  const root = tempDir();
  const files = ['src/a.test.ts', 'src/deep/er/b.test.ts', 'src/web/c.test.ts', 'src/d.ts', 'src/e.test.tsx'];
  for (const file of files) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: inside a temp directory
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: inside a temp directory
    fs.writeFileSync(path.join(root, file), 'withConnections(1)');
  }
  expect(serverTestFiles(root)).toEqual(['src/a.test.ts', 'src/deep/er/b.test.ts']);
  expect(realPostgresFiles(root)).toEqual({ lan: ['src/a.test.ts', 'src/deep/er/b.test.ts'], roles: [] });
});

// ------------------------------------------------------------------------------------------------------ the real tree

const { lan, roles } = realPostgresFiles(ROOT);

// The owner's decision (2026-12-06): Docker only for what the LAN server cannot take. A fourth file here is a decision.
test('only the two provisioning files and the test of the gate itself change roles', () => {
  expect(roles).toEqual([
    'src/server/adapters/db/provision-database-access.test.ts',
    'src/server/adapters/db/provision-database.test.ts',
    'src/server/adapters/db/real-postgres-gate.test.ts',
  ]);
});

test('the pg-boss files and the tests of the global setup run on the LAN server', () => {
  expect(lan).toEqual(
    expect.arrayContaining([
      'src/server/adapters/db/global-setup.test.ts',
      'src/server/adapters/db/concurrency.test.ts',
      'src/server/adapters/jobs/queue-real.test.ts',
      'src/server/adapters/jobs/workers-real.test.ts',
      'src/server/adapters/jobs/enqueuer-contract.test.ts',
      'src/server/adapters/jobs/serialisation-interleavings.test.ts',
    ]),
  );
  expect(lan.filter((file) => roles.includes(file))).toEqual([]);
});

/** The exports of the harness that reach the run's database or only mean something on a real server. */
const SERVER_ONLY = new Set([
  'backendPid',
  'blockedBackends',
  'connectionsTo',
  'openTestDatabase',
  'realPostgresOnly',
  roleWrapper,
  'requireTestDatabaseUrl',
  'waitUntilBlocked',
  'withConnections',
]);
const HARNESS = [
  'src/server/adapters/db/global-setup.ts',
  'src/server/adapters/db/real-postgres/test-support.ts',
  'src/server/adapters/db/test-support.ts',
];
const IMPORT = /^(?:import|export) (?:type )?\{([^}]*)\} from '[^']*test-support\.ts';/gm;

/** The names a file imports from a test-support module. */
function imported(text: string): string[] {
  return [...text.matchAll(IMPORT)].flatMap((match) =>
    String(match[1])
      .split(',')
      .map((name) => name.trim().split(' ')[0] ?? ''),
  );
}

const text = (file: string) => readText(path.join(ROOT, file));

test('every file that imports a server-only helper of the harness is on a list', () => {
  const listed = new Set([...lan, ...roles]);
  const users = serverTestFiles(ROOT).filter((file) => imported(text(file)).some((name) => SERVER_ONLY.has(name)));
  expect(users.length).toBeGreaterThan(40);
  expect(users.filter((file) => !listed.has(file))).toEqual([]);
  const roleUsers = users.filter((file) => imported(text(file)).includes(roleWrapper));
  expect(roleUsers.filter((file) => !roles.includes(file))).toEqual([]);
});

// A helper module that opened the run's database would hide that use from the lists, which read test files only.
test('no module outside the harness and the tests uses a server-only helper or the injected URL', () => {
  const modules = fs
    .readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
    .map((file) => `src/${file}`)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('src/web/'))
    .sort(compareNames);
  expect(modules).toEqual(expect.arrayContaining(HARNESS));
  const hiding = modules
    .filter((file) => !HARNESS.includes(file))
    .filter(
      (file) =>
        imported(text(file)).some((name) => SERVER_ONLY.has(name)) || /\binject\(\s*'testDatabaseUrl'/.test(text(file)),
    );
  expect(hiding).toEqual([]);
});
