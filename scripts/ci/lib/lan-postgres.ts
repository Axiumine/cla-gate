// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// What a CI job does before it points the tests at the shared LAN server (`yarn ci:postgres lan`): hide the password in the
// log, make sure the server is PostgreSQL 18 and the role is not powerful enough to harm it, and drop the databases that
// earlier jobs left behind. Nothing here ever prints the URL or the password.
import { z } from 'zod';
import { printable } from '../../code-caps/types.ts';
import { isStaleCiDatabase } from './ci-database.ts';
import type { Env } from './env.ts';
import { variable } from './env.ts';
import { sinkFor } from './env-sink.ts';
import { messageOf } from './errors.ts';
import type { Io } from './io.ts';
import { type Admin, type AdminSession, dropDatabase, type Pause } from './pg-database.ts';

export interface LanDeps {
  readonly connect: (url: string) => Promise<AdminSession>;
  readonly now: () => number;
  readonly sleep: Pause;
  readonly appendFile: (file: string, text: string) => void;
}

const NO_URL = 'CI_DATABASE_URL is empty: the job needs the environment ci-postgres (docs/ci-runners.md)';
const BAD_URL = 'CI_DATABASE_URL is not a postgres:// URL (the value is not shown)';

const FACTS = `select current_setting('server_version_num')::int as number, current_setting('server_version') as version,
  rolsuper, rolcreaterole from pg_roles where rolname = current_user`;
const factsSchema = z.tuple([
  z.object({ number: z.number(), version: z.string(), rolsuper: z.boolean(), rolcreaterole: z.boolean() }),
]);

/** Only databases that this role owns and that start as CI's do; which of them go is {@link isStaleCiDatabase}'s decision. */
const OWN_CI_DATABASES = `select datname from pg_database where starts_with(datname, 'cla_ci_')
  and datdba = (select oid from pg_roles where rolname = current_user) order by datname`;
const namesSchema = z.array(z.object({ datname: z.string() }));

/** `text` with its percent-escapes read, or as it is when one of them is broken. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The password of `url`, as written and decoded: both forms are hidden. */
export function passwordsOf(url: string): string[] {
  const parsed = URL.parse(url);
  if (parsed === null || !['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error(BAD_URL);
  }
  const written = parsed.password;
  return [...new Set([written, decoded(written)])].filter((value) => value !== '');
}

async function checkServer(admin: Admin): Promise<string> {
  const [facts] = factsSchema.parse((await admin.query(FACTS)).rows);
  if (facts.number < 180_000 || facts.number >= 190_000) {
    throw new Error(`the server is PostgreSQL ${printable(facts.version)}, the tests need PostgreSQL 18`);
  }
  if (facts.rolsuper || facts.rolcreaterole) {
    throw new Error('the role of CI_DATABASE_URL may change roles (superuser or CREATEROLE): use the CI role');
  }
  return facts.version;
}

/** Drops the leftovers of earlier jobs; one that cannot be dropped is a warning, a later job tries again. */
export async function sweep(admin: Admin, io: Io, now: number, sleep: Pause): Promise<void> {
  const names = namesSchema.parse((await admin.query(OWN_CI_DATABASES)).rows).map((row) => row.datname);
  let dropped = 0;
  for (const name of names.filter((each) => isStaleCiDatabase(each, now))) {
    try {
      await dropDatabase(admin, name, sleep);
      dropped += 1;
      io.out(`dropped the leftover database ${name}`);
    } catch (error) {
      const [reason] = messageOf(error).split('\n');
      io.out(`::warning title=PostgreSQL sweep::could not drop ${name}: ${reason}`);
    }
  }
  io.out(`sweep: ${dropped} leftover database(s) dropped`);
}

export async function prepareLan(env: Env, io: Io, deps: LanDeps): Promise<void> {
  const url = variable(env, 'CI_DATABASE_URL');
  if (url === '') {
    throw new Error(NO_URL);
  }
  const sink = sinkFor(env, io, deps.appendFile);
  // Mask before anything can fail: the runner hides the whole secret by itself, but not its password alone.
  for (const value of [url, ...passwordsOf(url)]) {
    sink.secret(value);
  }
  const admin = await deps.connect(url);
  try {
    const version = await checkServer(admin);
    io.out(`the LAN server answers: PostgreSQL ${version}`);
    const summary = variable(env, 'GITHUB_STEP_SUMMARY');
    if (summary !== '') {
      deps.appendFile(summary, `### LAN PostgreSQL server\n\nPostgreSQL ${version}\n\n`);
    }
    await sweep(admin, io, deps.now(), deps.sleep);
  } finally {
    await admin.end();
  }
}
