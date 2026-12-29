// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { type Kysely, sql } from 'kysely';
import { expect, onTestFinished, test } from 'vitest';
import { prepareLan } from '../../../../../scripts/ci/lib/lan-postgres.ts';
import { roleStatements } from '../../../../../scripts/ci/lib/shared-role.ts';
import { collectIo } from '../../../../../scripts/ci/lib/test-support.ts';
import type { Database } from '../schema.ts';
import { freshPgliteDatabase } from '../snapshot/test-support.ts';

// What `yarn ci:postgres lan` asks a server, asked of a real PostgreSQL engine as a role like CI's: the statements must be
// valid there, and the refusals must follow the roles as they are. On a PGlite of its own, whatever server the run uses,
// because it creates and alters roles. scripts/ci/lib/lan-postgres.test.ts has the rest, against a scripted server.

/** A server with a CI-like role, whose session `prepareLan` gets; `before` runs first, as the superuser. */
async function serverWith(before: readonly string[]): Promise<Kysely<Database>> {
  const db = await freshPgliteDatabase();
  onTestFinished(async () => {
    await db.destroy();
  });
  for (const statement of ['create role cla_ci login createdb', ...before, 'set role cla_ci']) {
    await sql.raw(statement).execute(db);
  }
  return db;
}

function prepare(db: Kysely<Database>) {
  const { io, out } = collectIo();
  const done = prepareLan({ CI_DATABASE_URL: 'postgres://cla_ci:pw@db.invalid/postgres' }, io, {
    connect: () =>
      Promise.resolve({
        query: async (text: string) => sql.raw(text).execute(db),
        end: () => Promise.resolve(),
      }),
    sleep: () => Promise.resolve(),
    appendFile: () => undefined,
  });
  return { done, out };
}

test('a runtime role that cannot log in is accepted, and the clock and the list of databases are read', async () => {
  const { done, out } = prepare(await serverWith(['create role cla_app nologin']));
  await expect(done).resolves.toBeUndefined();
  expect(out).toEqual([
    expect.stringMatching(/^the server answers: PostgreSQL 19\./),
    'sweep: 0 leftover database(s) dropped',
  ]);
});

test.each([
  ['can log in', ['create role cla_app login'], 'the role cla_app can log in on this server'],
  ['was given its login back', ['create role cla_app nologin', 'alter role cla_app login'], 'can log in'],
  ['does not exist', [], 'the server has no role cla_app'],
])('a runtime role that %s is refused', async (_what, statements, message) => {
  const { done, out } = prepare(await serverWith(statements));
  await expect(done).rejects.toThrow(message);
  expect(out).toEqual([]);
});

// A plain grant inherits: CI would then hold what any database of the server grants to the runtime role.
test.each([
  ['directly', ['grant cla_app to cla_ci']],
  [
    'through another role',
    ['create role devs nologin', 'grant cla_app to devs with inherit true, set false', 'grant devs to cla_ci'],
  ],
])('a CI role that inherits the runtime role %s is refused', async (_what, grants) => {
  const { done, out } = prepare(await serverWith(['create role cla_app nologin', ...grants]));
  await expect(done).rejects.toThrow('the CI role inherits cla_app');
  expect(out).toEqual([]);
});

// The container that stands in for the shared server gets these statements (`yarn ci:postgres start-shared`).
test('the roles that start-shared makes pass the checks of the shared server', async () => {
  const db = await freshPgliteDatabase();
  onTestFinished(async () => {
    await db.destroy();
  });
  for (const statement of [...roleStatements('0a1b'), 'set role cla_ci']) {
    await sql.raw(statement).execute(db);
  }
  await expect(prepare(db).done).resolves.toBeUndefined();
});

test('a CI role that may switch into the runtime role without inheriting it is accepted', async () => {
  const grant = 'grant cla_app to cla_ci with inherit false, set true';
  await expect(prepare(await serverWith(['create role cla_app nologin', grant])).done).resolves.toBeUndefined();
});

test('a CI role that may create roles is refused, whatever the runtime role is', async () => {
  const db = await serverWith(['create role cla_app nologin', 'alter role cla_ci createrole']);
  await expect(prepare(db).done).rejects.toThrow('may change roles');
});
