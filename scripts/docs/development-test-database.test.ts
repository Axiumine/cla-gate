// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { isPerWorker, PER_WORKER, runDatabaseName } from '../../src/server/adapters/db/run-database/test-support.ts';
import {
  ALLOW_APP_DATABASE,
  appDatabaseRefusal,
} from '../../src/server/adapters/db/test-database-guard/test-support.ts';
import { CI_DATABASES, STALE_AFTER_SECONDS } from '../ci/lib/ci-database.ts';
import { exists, findOnPath, readText } from '../ci/lib/test-support.ts';
import { codeBlocks, headingsOf, linksOf, proseOf, ROOT, sectionsOf } from './test-support.ts';

// docs/development/test-database.md against the code (E19-S10): the guard, the variables, the test role, the skip reasons and
// the commands it tells a developer to run are the ones the repository has. The links and tables of the page are checked with
// those of every other document (markdown.test.ts).

const packageSchema = z.object({ scripts: z.record(z.string(), z.string()) });
const PAGE = path.join(ROOT, 'docs/development/test-database.md');
const page = readText(PAGE);
const prose = proseOf(page);
const source = (file: string): string => readText(path.join(ROOT, file));
const commands = codeBlocks(page, 'sh');
const everyCommand = commands.map((block) => block.text).join('\n');

test('the page exists and opens with one level-one title', () => {
  const titles = prose.split('\n').filter((line) => line.startsWith('# '));
  expect(titles).toEqual(['# Running the tests against a PostgreSQL server']);
  expect(page.startsWith(titles[0] ?? '?')).toBe(true);
});

test('the sections are the ones the story asks for, in order', () => {
  expect(sectionsOf(page, 2).map((section) => section.heading)).toEqual([
    'What a run does to the server',
    'Use a server that holds nothing you need',
    'The test role',
    'Real-Postgres-only suites',
    'The CI way',
  ]);
});

test('the throw-away database and the guard it describes are the ones the global setup makes and enforces', () => {
  const setup = source('src/server/adapters/db/global-setup.ts');
  expect(prose).toContain('`cla_test_<random>` (twelve hex characters)');
  expect(setup).toContain("const randomHex = (): string => randomBytes(6).toString('hex');");
  expect(setup).toContain('createRunDatabase(admin, env, hex, pause)');
  expect(runDatabaseName({}, 0, '0123456789ab')).toBe('cla_test_0123456789ab');
  expect(isPerWorker({ [PER_WORKER]: '1' })).toBe(true);
  for (const name of [`\`${PER_WORKER}=1\``, `\`${CI_DATABASES}=1\``, '`cla_ci_<unix time>_<random>`']) {
    expect(prose).toContain(name);
  }
  expect(prose).toContain(`two hours after it was made`);
  expect(STALE_AFTER_SECONDS).toBe(2 * 60 * 60);
  expect(prose).toContain(`\`${ALLOW_APP_DATABASE}=1\``);
  expect(prose).toContain('only the value `1` counts');
  const quoted = /begins `([^`]+)`/.exec(prose)?.[1] ?? '';
  expect(appDatabaseRefusal('<name>').startsWith(quoted)).toBe(true);
  expect(quoted).toContain('schema_migrations');
  expect(exists(path.join(ROOT, 'src/server/adapters/db/global-setup.test.ts'))).toBe(true);
  expect(prose).toContain('`src/server/adapters/db/global-setup.test.ts`');
});

test('it warns against a production DATABASE_URL in the shell that runs yarn test or yarn dev, and says why', () => {
  expect(prose).toContain(
    'Do not export a production `DATABASE_URL` in a shell that also runs `yarn test` or `yarn dev`.',
  );
  expect(prose).toContain('`yarn db:migrate`');
  expect(prose).toContain('`MIGRATION_DATABASE_URL`');
  expect(prose).toContain('Never use a server that holds real signatures.');
});

test('the test role is the one the provisioning script creates, and the inputs it names are the inputs the script reads', () => {
  const sql = source('scripts/provision-database.sql');
  expect(sql).toContain(
    "create role %I login createdb createrole nosuperuser noreplication nobypassrls', :'test_role'",
  );
  expect(sql).toContain("revoke all on database %I from %I', :'db', :'test_role'");
  expect(sql).toContain('CLA_TEST_ROLE is a development-only role and is refused when NODE_ENV=production');
  for (const name of ['CLA_TEST_ROLE', 'CLA_TEST_PASSWORD', 'CLA_TEST_PASSWORD_FILE']) {
    expect(prose + everyCommand).toContain(name);
  }
  expect(source('scripts/provision-database.sh')).toContain('resolve CLA_TEST_PASSWORD');
  expect(sql).toContain('the test role belongs to neither');
  expect(sql).toContain("format('revoke %I from %I granted by %I'");
  expect(prose).toContain('belongs to neither application role');
  expect(prose).toContain('has no `CONNECT` on the application database `cla`');
  expect(prose).toContain('The URL names the maintenance database `postgres`');
  expect(everyCommand).toContain('/postgres" yarn test');
});

test('the grant that the test role needs is the same statement in the SQL block and in the command, and without it the tests cannot switch role', () => {
  const statement = 'grant cla_app to cla_test with inherit false, set true';
  expect(codeBlocks(page, 'sql').map((block) => block.text)).toContain(`${statement};`);
  expect(everyCommand).toContain(`psql -h postgres.gio.lan -U postgres -c '${statement}'`);
  expect(source('src/server/adapters/db/test-support.ts')).toContain('set local role cla_app');
  expect(prose).toContain('permission denied to set role "cla_app"');
});

// CI shares that server and needs cla_app to have no login there (docs/ci-runners.md); the provisioning script gives it one.
test('the commands make a test role on postgres.gio.lan and test there, without the provisioning script', () => {
  expect(everyCommand).toContain("create role cla_test login createdb password '%s';");
  expect(everyCommand).toContain('| psql -h postgres.gio.lan -U postgres\n');
  expect(everyCommand).toContain('@postgres.gio.lan/postgres" yarn test');
  expect(everyCommand).not.toMatch(/provision-database|createrole|cla_app (?:login|password)/);
  expect(prose).toContain('**`cla_app` must stay `NOLOGIN` there:**');
  expect(prose).toContain('without that variable `scripts/provision-database.sh` stops there with a conflict');
  expect(prose).toContain('The development application database `cla` there is provisioned with `CLA_APP_LOGIN_ROLE`');
  expect(source('scripts/provision-database.sql')).toContain('another login role uses it: set CLA_APP_LOGIN_ROLE');
  expect(exists(path.join(ROOT, 'scripts/provision-database.sh'))).toBe(true);
});

// The development application on the shared server: a login of its own, so that cla_app never gets one there.
test('the development page provisions that server with a login of its own, and the URL it gives is that login', () => {
  const development = source('docs/development.md');
  const run = codeBlocks(development, 'sh').map((block) => block.text);
  expect(run.filter((text) => text.includes('provision-database'))).toEqual([
    'CLA_APP_LOGIN_ROLE=cla_dev_app PGHOST=postgres.gio.lan PGUSER=postgres sh scripts/provision-database.sh',
  ]);
  const urls = run.join('\n');
  expect(urls).toContain('DATABASE_URL=postgres://cla_dev_app:<password>@postgres.gio.lan/cla');
  expect(urls).toContain('MIGRATION_DATABASE_URL=postgres://cla_owner:<password>@postgres.gio.lan/cla');
  expect(urls).not.toContain('postgres://cla_app:');
  expect(development).toContain('**Always set `CLA_APP_LOGIN_ROLE` for that server.**');
  expect(development).not.toContain('Open point');
  expect(source('scripts/provision-database.sh')).toContain('resolve CLA_APP_LOGIN_ROLE');
});

test('the gates and the skip reasons are the ones the tests use', () => {
  const support = source('src/server/adapters/db/test-support.ts');
  for (const reason of ['needs real Postgres', 'needs CLA_ROLE_TESTS=1']) {
    expect(support).toContain(`'${reason}'`);
    expect(prose).toContain(`\`${reason}\``);
  }
  for (const name of ['realPostgresOnly', 'realPostgresRolesOnly', 'REQUIRE_REAL_POSTGRES', 'CLA_ROLE_TESTS']) {
    expect(support).toContain(name);
    expect(prose + everyCommand).toContain(name);
  }
  expect(source('src/server/adapters/db/provision-database.test.ts')).toContain("process.env['CLA_PG_CONTAINER']");
  expect(prose).toContain('`CLA_PG_CONTAINER`');
});

test('every yarn command it names is a script of package.json', () => {
  const scripts = Object.keys(packageSchema.parse(JSON.parse(source('package.json'))).scripts);
  const named = (prose + everyCommand).match(/\byarn [a-z:]+/g)?.map((command) => command.slice('yarn '.length)) ?? [];
  expect(new Set(named)).toEqual(new Set(['test', 'dev', 'db:migrate']));
  expect(named.filter((name) => !scripts.includes(name))).toEqual([]);
});

test('it forbids Docker for development, leaves the container to CI, and names no fixed port', () => {
  expect(prose).toContain('**Never use Docker for development**');
  expect(everyCommand).not.toMatch(/docker|\bdb:(?:up|url|down)\b|ci:postgres/);
  expect(page).toContain('`scripts/ci/postgres.ts`');
  expect(exists(path.join(ROOT, 'scripts/ci/postgres.ts'))).toBe(true);
  expect(prose).toContain('That helper is for CI only: never start it on a development machine.');
  expect(prose).toContain('Never set `CLA_ROLE_TESTS=1` against `postgres.gio.lan`');
  expect(page).not.toMatch(/\b(?:5432|3000|5173)\b/);
  expect(page).toContain('a random free loopback port above 32768');
});

test('CLAUDE.md, the README and the development page all say never Docker and name postgres.gio.lan', () => {
  const contract = source('CLAUDE.md');
  expect(contract).toContain('## NEVER USE DOCKER FOR DEVELOPMENT');
  expect(contract).toContain('**`postgres.gio.lan`**');
  expect(source('README.md')).toContain('Developers: **never use Docker**; the database is on `postgres.gio.lan`');
  const development = source('docs/development.md');
  expect(development).toContain('**NEVER USE DOCKER FOR DEVELOPMENT.**');
  const setup = sectionsOf(development, 2).find((section) => section.heading === 'Setup and run');
  expect(setup).toBeDefined();
  const run = codeBlocks(development, 'sh').map((block) => block.text);
  expect(run.filter((text) => /docker|\bdb:(?:up|url|down)\b|ci:postgres/.test(text))).toEqual([]);
});

test('every shell block is valid shell, and the page has two SQL blocks: the two statements for the leftovers and the grant', () => {
  const broken = commands
    .filter((block) => spawnSync(findOnPath('sh'), ['-n'], { input: block.text }).status !== 0)
    .map((block) => block.text.split('\n')[0]);
  expect(broken).toEqual([]);
  expect(commands).toHaveLength(1);
  expect(codeBlocks(page, 'sql').map((block) => block.text.split('\n').length)).toEqual([2, 1]);
});

test('it links to the pages it depends on, and mentions no emoji and no word the project avoids', () => {
  const targets = linksOf(page).map((target) => target.split('#')[0]);
  expect(targets).toEqual(
    expect.arrayContaining(['../development.md', '../operations/install.md', '../ci-runners.md']),
  );
  expect(headingsOf(page)).not.toHaveLength(0);
  expect(page).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(page.toLowerCase()).not.toContain('multi-installation');
});
