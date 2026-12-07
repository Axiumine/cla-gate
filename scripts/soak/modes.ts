// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The modes of the soak. `server` is the soak itself (`yarn soak`): PostgreSQL and pg-boss. The other three are its control
// (`yarn soak:control`), which needs no database server: the same server and load on PGlite and a queue in memory, once as it
// is, once leaking on purpose and once with jobs that are never worked.
import type { Env } from '../ci/lib/env.ts';
import type { Io } from '../ci/lib/io.ts';
import { memoryBoss } from './memory-boss.ts';
import { openPostgresDatabase } from './postgres-database.ts';
import { openRehearsalDatabase } from './rehearsal-database.ts';
import type { Plan, Target } from './runner.ts';
import { type Load, openServerTarget } from './server-target.ts';

const KIB = 1024;

// Measured on the server as it is: its object bytes grow by 3 to 6 KiB a round after ten rounds, with either load, and the
// leak of the control adds about 120 KiB a round (docs/quality-gates.md, Server memory soak). `external` memory is printed
// and not judged: the control's PGlite lives in it, and no run on a PostgreSQL server has been measured yet.
const CRITERIA = { warmup: 10, maxSlope: 16 * KIB };
const SERVER_LOAD: Load = { pullRequests: 40, reads: 20 };
const SERVER_PLAN: Plan = { rounds: 40, ...CRITERIA };
const CONTROL_LOAD: Load = { pullRequests: 20, reads: 10 };
const CONTROL_PLAN: Plan = { rounds: 30, ...CRITERIA };
/** How long `broken` waits for jobs that never run. */
const BROKEN_SETTLE_MS = 2000;

export interface Mode {
  readonly plan: Plan;
  readonly open: (env: Env, io: Io) => Promise<Target>;
}

/** The leak of the control: every log line of the server is kept for the life of the process. */
function hoard(): (line: string) => void {
  const lines: string[] = [];
  return lines.push.bind(lines);
}

const rehearsal = async (keep?: (line: string) => void): Promise<Target> =>
  openServerTarget({
    database: await openRehearsalDatabase(),
    load: CONTROL_LOAD,
    ...(keep === undefined ? {} : { keep }),
  });

export const MODES: ReadonlyMap<string, Mode> = new Map<string, Mode>([
  [
    'server',
    {
      plan: SERVER_PLAN,
      open: async (env, io) => openServerTarget({ database: await openPostgresDatabase(env, io), load: SERVER_LOAD }),
    },
  ],
  ['clean', { plan: CONTROL_PLAN, open: () => rehearsal() }],
  ['leaking', { plan: CONTROL_PLAN, open: () => rehearsal(hoard()) }],
  [
    'broken',
    {
      plan: CONTROL_PLAN,
      open: async () =>
        openServerTarget({
          // A queue that takes jobs and has no worker.
          database: await openRehearsalDatabase(() => ({ ...memoryBoss(), work: (name) => Promise.resolve(name) })),
          load: CONTROL_LOAD,
          settleTimeoutMs: BROKEN_SETTLE_MS,
        }),
    },
  ],
]);
