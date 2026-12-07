// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The server (server.ts) as the target of the soak. A round sends the requests of requests.ts, then waits for their jobs
// (settle.ts), so that the sample taken afterwards is of a server at rest and a round in which the work did not happen is an
// error, not a pass.
import type { FakeGitHub } from './fake-github.ts';
import { sendAll } from './load.ts';
import { delivery, READS, UNSIGNED_DELIVERY } from './requests.ts';
import type { Target } from './runner.ts';
import { type Running, type StartOptions, startServer } from './server.ts';
import { authorOf, verdictOf } from './server-settings.ts';
import { settle } from './settle.ts';

export interface Load {
  /** Pull requests opened in each round: one webhook, one `evaluate-pr` job each. */
  readonly pullRequests: number;
  /** How often each request of `READS` is sent in each round. */
  readonly reads: number;
}

export interface ServerTargetOptions extends StartOptions {
  readonly load: Load;
  /** How long the jobs of a round may take. */
  readonly settleTimeoutMs?: number;
}

interface Observed {
  readonly github: Pick<FakeGitHub, 'unknown'>;
  readonly errors: readonly string[];
}

/** @throws Error when the server asked GitHub for something nobody answers, or reported an error or a failed job. */
export function assertNothingUnexpected({ github, errors }: Observed, when: string): void {
  const unknown = github.unknown();
  if (unknown.length > 0 || errors.length > 0) {
    throw new Error(`unexpected ${when}: GitHub requests [${unknown.join(', ')}], errors [${errors.join(', ')}]`);
  }
}

/** One round; `index` makes its pull request numbers new. */
async function round(options: ServerTargetOptions, running: Running, index: number): Promise<void> {
  const { pullRequests, reads } = options.load;
  const prNumbers = Array.from({ length: pullRequests }, (_, offset) => 1000 + index * pullRequests + offset);
  const deliveries = prNumbers.map((number) => delivery(running.site, number, authorOf(number)));
  const others = Array.from({ length: reads }, () => READS).flat();
  const requests = [...deliveries, ...others, UNSIGNED_DELIVERY];
  await sendAll(running.site, requests, index * requests.length);
  const ids = deliveries.map((each) => each.id);
  const verdicts = new Map(prNumbers.map((number) => [number, verdictOf(number)]));
  await settle({ owner: options.database.owner, deliveries: ids, verdicts, timeoutMs: options.settleTimeoutMs });
  assertNothingUnexpected(running, 'in round');
}

/** Starts the server; `close` stops it and removes the database. The database is removed too when the start fails. */
export async function openServerTarget(options: ServerTargetOptions): Promise<Target> {
  let running: Running;
  try {
    running = await startServer(options);
  } catch (error) {
    // Why the server did not start is the error; a database that stays says so itself.
    await options.database.drop().catch(() => undefined);
    throw error;
  }
  return {
    round: (index) => round(options, running, index),
    close: async () => {
      try {
        await running.server.close();
      } finally {
        await options.database.drop();
      }
      // What the server logged or asked of GitHub after the last round, its own shutdown included.
      assertNothingUnexpected(running, 'after the rounds');
    },
  };
}
