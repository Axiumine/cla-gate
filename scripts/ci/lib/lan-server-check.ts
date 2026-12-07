// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// What must be true of the shared LAN server before a job of CI uses it: PostgreSQL 18, a CI role that cannot harm it, a
// runtime role `cla_app` that cannot log in, and a CI role that does not inherit it (docs/ci-runners.md, The LAN PostgreSQL
// server).
import { z } from 'zod';
import { printable } from '../../code-caps/types.ts';
import type { Admin } from './pg-database.ts';

// The CI role may switch into the runtime role `cla_app`, and a role may change its own password: were `cla_app` able to
// log in, whoever holds the CI password could give it a password and have a second account that no rotation takes away.
const NO_RUNTIME_ROLE =
  'the server has no role cla_app and the CI role cannot create it: create it NOLOGIN (docs/ci-runners.md)';
const RUNTIME_LOGIN =
  'the role cla_app can log in on this server, so whoever holds the CI password could set its password and log in as it: ' +
  'run `alter role cla_app nologin password null` there (docs/ci-runners.md)';
// A development application's database on that server grants to `cla_app`: who inherits it can connect and read it.
const RUNTIME_INHERITED =
  'the CI role inherits cla_app on this server, so it holds whatever any database there grants to cla_app: ' +
  'grant it with `inherit false, set true` only, directly and through no other role (docs/ci-runners.md)';

const FACTS = `select current_setting('server_version_num')::int as number, current_setting('server_version') as version,
  rolsuper, rolcreaterole, (select rolcanlogin from pg_roles where rolname = 'cla_app') as runtime_login,
  (select pg_has_role(current_user, oid, 'USAGE') from pg_roles where rolname = 'cla_app') as runtime_inherited
  from pg_roles where rolname = current_user`;
const factsSchema = z.tuple([
  z.object({
    number: z.number(),
    version: z.string(),
    rolsuper: z.boolean(),
    rolcreaterole: z.boolean(),
    runtime_login: z.boolean().nullable(),
    runtime_inherited: z.boolean().nullable(),
  }),
]);

/** Throws for a server or a role that CI must not use, and returns the version of the server otherwise. */
export async function checkServer(admin: Admin): Promise<string> {
  const [facts] = factsSchema.parse((await admin.query(FACTS)).rows);
  if (facts.number < 180_000 || facts.number >= 190_000) {
    throw new Error(`the server is PostgreSQL ${printable(facts.version)}, the tests need PostgreSQL 18`);
  }
  if (facts.rolsuper || facts.rolcreaterole) {
    throw new Error('the role of CI_DATABASE_URL may change roles (superuser or CREATEROLE): use the CI role');
  }
  if (facts.runtime_login !== false) {
    throw new Error(facts.runtime_login === null ? NO_RUNTIME_ROLE : RUNTIME_LOGIN);
  }
  if (facts.runtime_inherited !== false) {
    throw new Error(RUNTIME_INHERITED);
  }
  return facts.version;
}
