// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// What the server of the soak runs on: a database and a job queue, made by rehearsal-database.ts for the control and by
// postgres-database.ts for `yarn soak`.
import path from 'node:path';
import type { Kysely } from 'kysely';
import type { Database } from '../../src/server/adapters/db/schema.ts';
import type { createPgBoss } from '../../src/server/adapters/jobs/boss.ts';
import { startJobQueue } from '../../src/server/adapters/jobs/runtime.ts';
import type { BootOptions } from '../../src/server/boot.ts';
import type { CreateJobQueue } from '../../src/server/boot-queue.ts';

export const MIGRATIONS = path.resolve(import.meta.dirname, '../../migrations');

/** How often an idle worker looks for a job: pg-boss's 2 s would make a round wait far longer than it works. */
const POLL_SECONDS = 0.5;

export interface SoakDatabase {
  /** What `DATABASE_URL` of the server is. */
  readonly url: string;
  /** What `boot()` is given for it. Without `createDb` the server opens `url` with node-postgres, as in production. */
  readonly boot: Pick<BootOptions, 'createDb'> & { readonly createJobQueue: CreateJobQueue };
  /** A connection of the owner, to write the world into the database and to see what the jobs did. */
  readonly owner: Kysely<Database>;
  /** Removes what was made, once the server is closed. */
  readonly drop: () => Promise<void>;
}

/** The application's own queue, workers and handlers; `createBoss` replaces pg-boss. */
export function jobQueueOn(createBoss: typeof createPgBoss): CreateJobQueue {
  return (config, logger, workers) =>
    startJobQueue({
      connectionString: config.databaseUrl.reveal(),
      logger,
      createBoss,
      workers: { ...workers, pollingIntervalSeconds: POLL_SECONDS },
    });
}
