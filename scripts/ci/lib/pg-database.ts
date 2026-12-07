// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Creating and dropping throw-away databases as a role that is not a superuser, on a server that others use. Such a server
// can refuse for a moment: another session (an autovacuum or an extension's background worker) is connected to the database
// that is being dropped. `with (force)` may be refused to that role, so a drop is the plain one, tried again.
import pg from 'pg';
import { z } from 'zod';

/** The little of a node-postgres client that this housekeeping needs. */
export interface Admin {
  readonly query: (text: string, values?: unknown[]) => Promise<{ readonly rows: readonly unknown[] }>;
}

export interface AdminSession extends Admin {
  readonly end: () => Promise<unknown>;
}

export type Pause = (ms: number) => Promise<void>;

// The global timer and not `node:timers/promises`, which the fake clock of Vitest does not drive.
export const pause: Pause = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** What a client needs before it is connected. */
interface Connecting {
  readonly connect: () => Promise<unknown>;
  readonly on: (event: 'error', listener: (error: Error) => void) => unknown;
}

/** A connection that dies while idle emits `error`; without a listener Node ends the process. The next query fails anyway. */
function ignoreIdleError(): void {
  // Nothing to do, and nothing to print: the error of a connection can name the server.
}

export async function connectedClient<T extends Connecting>(client: T): Promise<T> {
  client.on('error', ignoreIdleError);
  await client.connect();
  return client;
}

const CONNECT_TIMEOUT_MS = 10_000;

/** A single connection to the database `url` names. The URL holds a password: never log it. */
export function openAdmin(url: string): Promise<pg.Client> {
  return connectedClient(new pg.Client({ connectionString: url, connectionTimeoutMillis: CONNECT_TIMEOUT_MS }));
}

const CLOCK = 'select extract(epoch from now())::float8 as seconds';
const clockSchema = z.tuple([z.object({ seconds: z.number() })]);

/**
 * The server's own time in milliseconds. CI names its databases by it and the sweep ages them by it, so the clocks of the
 * machines that run the jobs play no part: one that is wrong could otherwise have a running job's database dropped.
 */
export async function serverNowMs(admin: Admin): Promise<number> {
  const [{ seconds }] = clockSchema.parse((await admin.query(CLOCK)).rows);
  return seconds * 1000;
}

/** `object_in_use`: another session is connected to the database. */
const IN_USE = '55006';
const PAUSES_MS: readonly number[] = [500, 1000, 2000, 4000, 8000];

/** The SQLSTATE of a thrown database error, or `undefined` for anything else. */
export function codeOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error ? String(error.code) : undefined;
}

async function whileInUse(work: () => Promise<unknown>, wait: Pause, left = PAUSES_MS): Promise<void> {
  try {
    await work();
  } catch (error) {
    const [next, ...rest] = left;
    if (next === undefined || codeOf(error) !== IN_USE) {
      throw error;
    }
    await wait(next);
    await whileInUse(work, wait, rest);
  }
}

/** Copies `template0`, which accepts no connection, so no session on a template can block the copy and nothing is added to it. */
export async function createDatabase(admin: Admin, name: string, wait: Pause): Promise<void> {
  await whileInUse(() => admin.query(`create database ${pg.escapeIdentifier(name)} template template0`), wait);
}

/** The plain drop, which fails rather than cutting off a session that uses the database. */
export async function dropDatabase(admin: Admin, name: string, wait: Pause): Promise<void> {
  await whileInUse(() => admin.query(`drop database if exists ${pg.escapeIdentifier(name)}`), wait);
}

/** For a database of this very run: {@link dropDatabase}, and when a session still holds it, `with (force)`. */
export async function removeDatabase(admin: Admin, name: string, wait: Pause): Promise<void> {
  try {
    await dropDatabase(admin, name, wait);
  } catch (error) {
    if (codeOf(error) !== IN_USE) {
      throw error;
    }
    await admin.query(`drop database if exists ${pg.escapeIdentifier(name)} with (force)`);
  }
}
