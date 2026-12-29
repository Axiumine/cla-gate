// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// What a CI job does before it points the tests at the server of the CI role (`yarn ci:postgres lan`, named after the shared
// LAN server it was written for, now the stand-in of `start-shared`): hide the password in the log, check the server and its
// roles (lan-server-check.ts), and drop the databases that earlier jobs left behind. Nothing here ever prints the URL or the
// password.
import { z } from 'zod';
import { isStaleCiDatabase } from './ci-database.ts';
import type { Env } from './env.ts';
import { variable } from './env.ts';
import { sinkFor } from './env-sink.ts';
import { messageOf } from './errors.ts';
import type { Io } from './io.ts';
import { checkServer } from './lan-server-check.ts';
import { type Admin, type AdminSession, dropDatabase, type Pause, serverNowMs } from './pg-database.ts';

export interface LanDeps {
  readonly connect: (url: string) => Promise<AdminSession>;
  readonly sleep: Pause;
  readonly appendFile: (file: string, text: string) => void;
}

const NO_URL = 'CI_DATABASE_URL is empty: run `yarn ci:postgres start-shared` first (docs/ci-runners.md)';
const BAD_URL = 'CI_DATABASE_URL is not a postgres:// URL (the value is not shown)';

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

/**
 * Drops the leftovers of earlier jobs, their age told by the server's clock; one that cannot be dropped is a warning, a later
 * job tries again.
 */
export async function sweep(admin: Admin, io: Io, sleep: Pause): Promise<void> {
  const now = await serverNowMs(admin);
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
    io.out(`the server answers: PostgreSQL ${version}`);
    const summary = variable(env, 'GITHUB_STEP_SUMMARY');
    if (summary !== '') {
      deps.appendFile(summary, `### PostgreSQL server of the CI role\n\nPostgreSQL ${version}\n\n`);
    }
    await sweep(admin, io, deps.sleep);
  } finally {
    await admin.end();
  }
}
