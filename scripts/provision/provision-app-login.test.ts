// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import fs from 'node:fs';
import { expect, test } from 'vitest';
import { runOnTerminal, runScript, SQL_FILE, sandbox } from './test-support.ts';

// CLA_APP_LOGIN_ROLE, for a server that CI shares: what the script does with it before and after the SQL runs, with a stub
// psql. What the SQL then does to the roles needs a real server (provision-database-access.test.ts under
// src/server/adapters/db); here the SQL file is only read.

const OWNER = '0123456789abcdef-owner';
const LOGIN = '0123456789abcdef-login';
const SHARED = { CLA_OWNER_PASSWORD: OWNER, CLA_APP_LOGIN_ROLE: 'cla_dev_app', CLA_APP_LOGIN_PASSWORD: LOGIN };
const ALONE =
  'provision-database: CLA_APP_LOGIN_ROLE gives cla_app no login: do not set CLA_APP_PASSWORD or CLA_TEST_ROLE with it\n';

test('the role and its password reach psql by environment only, and the application connects as that role', () => {
  const box = sandbox();
  const run = runScript(box, SHARED);
  expect([run.status, run.stderr]).toEqual([0, '']);
  const seen = box.seen();
  expect([seen.get('CLA_APP_LOGIN_ROLE'), seen.get('CLA_APP_LOGIN_PASSWORD'), seen.get('CLA_APP_PASSWORD')]).toEqual([
    'cla_dev_app',
    LOGIN,
    undefined,
  ]);
  expect(run.stdout).toContain('  DATABASE_URL=postgres://cla_dev_app:<password>@HOST:PORT/cla\n');
  expect(run.stdout).toContain('  MIGRATION_DATABASE_URL=postgres://cla_owner:<password>@HOST:PORT/cla\n');
  expect(`${run.stdout}${run.stderr}${box.commandLines()}`).not.toContain(LOGIN);
});

test('without the variable nothing changes: psql sees neither input and the application connects as cla_app', () => {
  const box = sandbox();
  const run = runScript(box, {
    CLA_OWNER_PASSWORD: OWNER,
    CLA_APP_PASSWORD: LOGIN,
    CLA_APP_LOGIN_ROLE: '',
    CLA_APP_LOGIN_PASSWORD: '',
  });
  expect(run.status).toBe(0);
  expect([box.seen().get('CLA_APP_LOGIN_ROLE'), box.seen().get('CLA_APP_LOGIN_PASSWORD')]).toEqual([
    undefined,
    undefined,
  ]);
  expect(run.stdout).toContain('  DATABASE_URL=postgres://cla_app:<password>@HOST:PORT/cla\n');
});

test.each<[string, Record<string, string>, string]>([
  [
    'a name that is not a role name',
    { ...SHARED, CLA_APP_LOGIN_ROLE: 'x"; --' },
    'provision-database: CLA_APP_LOGIN_ROLE must match ^[a-z_][a-z0-9_]{0,62}$\n',
  ],
  [
    'a password without the role',
    { CLA_APP_LOGIN_PASSWORD: LOGIN },
    'provision-database: CLA_APP_LOGIN_PASSWORD needs CLA_APP_LOGIN_ROLE\n',
  ],
  ['a password for cla_app as well', { ...SHARED, CLA_APP_PASSWORD: LOGIN }, ALONE],
  ['a test role as well', { ...SHARED, CLA_TEST_ROLE: 'cla_dev' }, ALONE],
  [
    'NODE_ENV=production, where it would take the login of a running application',
    { ...SHARED, NODE_ENV: 'production' },
    'provision-database: CLA_APP_LOGIN_ROLE is for a server that CI shares and is refused when NODE_ENV=production\n',
  ],
  [
    'a password of 15 characters',
    { ...SHARED, CLA_APP_LOGIN_PASSWORD: '123456789012345' },
    'provision-database: CLA_APP_LOGIN_PASSWORD is shorter than 16 characters\n',
  ],
])('%s exits 2 before psql is started', (_name, inputs, message) => {
  const box = sandbox();
  const run = runScript(box, inputs);
  expect([run.status, run.stderr, box.psqlCalled()]).toEqual([2, message, false]);
});

test('on a terminal the password of the login role is asked for, and none for cla_app', async () => {
  const box = sandbox();
  const prompt = 'Password for cla_dev_app (at least 16 characters; empty keeps the password of an existing role): ';
  const run = await runOnTerminal(
    box,
    [
      { after: prompt, text: LOGIN },
      { after: 'Repeat the password for cla_dev_app: ', text: LOGIN },
    ],
    { CLA_OWNER_PASSWORD: OWNER, CLA_APP_LOGIN_ROLE: 'cla_dev_app', PGPASSWORD: 'admin' },
  );
  expect(run.status).toBe(0);
  expect(run.screen).not.toContain('Password for cla_app (');
  expect(run.screen).not.toContain(LOGIN);
  expect(box.seen().get('CLA_APP_LOGIN_PASSWORD')).toBe(LOGIN);
});

// eslint-disable-next-line security/detect-non-literal-fs-filename -- test: the fixed path of the SQL file in this repository
const sqlLines = fs.readFileSync(SQL_FILE, 'utf8').split('\n');

/** A line that builds a statement which changes the server. */
const CHANGE = /format\('(?:create|alter|grant|revoke)\b/;

test('in the SQL, every refusal comes before the first statement that changes anything', () => {
  const lastRefusal = sqlLines.findLastIndex((line) => line.includes('raise exception'));
  const firstChange = sqlLines.findIndex((line) => CHANGE.test(line));
  expect(lastRefusal).toBeGreaterThan(0);
  expect(firstChange).toBeGreaterThan(lastRefusal);
});

// A run that fails on the way leaves the application the login it had.
test('in the SQL, taking the login from cla_app is the last change, one statement with its password', () => {
  const changes = sqlLines.filter((line) => CHANGE.test(line));
  expect(changes.at(-1)).toContain("format('alter role %I nologin ");
  expect(changes.filter((line) => line.includes('nologin'))).toHaveLength(1);
  expect(sqlLines.filter((line) => line.includes('password null'))).toEqual([
    "        case when :'app_can_login'::boolean then 'password null' else '' end) \\gexec",
  ]);
  expect(sqlLines).toContain("  case when :'app_login' = '' then 'login' else 'nologin' end as app_logs_in");
});

test('in the SQL, the login role inherits cla_app without SET or ADMIN and gets no database privilege of its own', () => {
  const grants = sqlLines.filter((line) => line.includes("format('grant") && line.includes(":'app_login'"));
  expect(grants).toEqual([
    "    select format('grant %I to %I with admin false, inherit true, set false', :'app', :'app_login') \\gexec",
  ]);
});
