// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The database of one run, from the moment it is asked for until it is gone: made here and removed here, also when the
// process is told to stop or dies of an error (stop-guard.ts). Nothing sweeps the `cla_test_*` database of a run outside
// CI, so the run itself must.
import pg from 'pg';
import type { Env } from '../ci/lib/env.ts';
import type { Io } from '../ci/lib/io.ts';
import { pause } from '../ci/lib/pg-database.ts';
import { type PostgresDeps, withAdmin } from './postgres-run.ts';
import { onStop } from './stop-guard.ts';

export interface OwnedDatabase {
  readonly create: () => Promise<void>;
  /** Drops it, once however often it is asked. Safe when it was never made. */
  readonly remove: () => Promise<void>;
}

export interface Ownership {
  /** The server's URL; it holds a password. */
  readonly url: string;
  readonly name: string;
  readonly env: Env;
  readonly io: Io;
  readonly deps: PostgresDeps;
}

export function ownDatabase({ url, name, env, io, deps }: Ownership): OwnedDatabase {
  let making: Promise<void> = Promise.resolve();
  let removing: Promise<void> | undefined;
  const drop = async (): Promise<void> => {
    try {
      await withAdmin(url, deps, (admin) => deps.removeRun(admin, name, env, pause));
    } catch (error) {
      io.err(`soak: the database ${name} could not be dropped: drop it by hand`);
      throw error;
    } finally {
      release();
    }
  };
  const remove = (): Promise<void> => (removing ??= drop());
  const release = onStop(deps.stops, async (reason) => {
    io.err(`soak: ${reason}: dropping the database ${name}`);
    await making.catch(() => undefined);
    // The server and pg-boss are still connected, and a cancelled CI job has a few seconds: no waiting for them to leave.
    const force = `drop database if exists ${pg.escapeIdentifier(name)} with (force)`;
    await withAdmin(url, deps, (admin) => admin.query(force)).catch(remove);
  });
  const create = (): Promise<void> => {
    making = withAdmin(url, deps, (admin) => deps.createOwn(admin, name, env, pause));
    return making;
  };
  return { create, remove };
}
