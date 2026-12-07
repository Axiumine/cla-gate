// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Waiting for the jobs of a round: every delivery marked processed and every pull request with the verdict it must get, as
// the database says it, whatever queue ran them.
import { setTimeout as delay } from 'node:timers/promises';
import type { Kysely } from 'kysely';
import type { Database } from '../../src/server/adapters/db/schema.ts';
import type { Verdict } from './server-settings.ts';

const DEFAULT_TIMEOUT_MS = 60_000;
const PAUSE_MS = 100;

export interface Waiting {
  /** A connection that sees what the jobs wrote. */
  readonly owner: Kysely<Database>;
  /** The delivery ids of the round. */
  readonly deliveries: readonly string[];
  /** The pull requests of the round and what each must be judged. */
  readonly verdicts: ReadonlyMap<number, Verdict>;
  /** How long the jobs may take; a minute when not given. */
  readonly timeoutMs?: number | undefined;
}

/**
 * How many of this round's deliveries are marked processed and of its pull requests have a verdict.
 * @throws Error at once for a pull request judged otherwise than it must be.
 */
async function worked({ owner, deliveries, verdicts }: Waiting) {
  const processed = await owner
    .selectFrom('webhook_deliveries')
    .select('delivery_id')
    .where('delivery_id', 'in', deliveries)
    .where('processed_at', 'is not', null)
    .execute();
  const judged = await owner
    .selectFrom('pr_evaluations')
    .select(['pr_number', 'result'])
    .where('pr_number', 'in', [...verdicts.keys()])
    .where('result', 'in', ['success', 'failure'])
    .execute();
  const wrong = judged.find((row) => row.result !== verdicts.get(row.pr_number));
  if (wrong !== undefined) {
    const expected = verdicts.get(wrong.pr_number);
    throw new Error(`pull request ${wrong.pr_number} was judged ${wrong.result}, expected ${expected}`);
  }
  return { processed: processed.length, judged: judged.length };
}

/** Resolves when every job of the round is done. @throws Error when that takes longer than it may, or a verdict is wrong. */
export async function settle(waiting: Waiting): Promise<void> {
  const end = Date.now() + (waiting.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const wanted = waiting.verdicts.size;
  const deliveries = waiting.deliveries.length;
  let seen = await worked(waiting);
  while (seen.processed < deliveries || seen.judged < wanted) {
    if (Date.now() >= end) {
      throw new Error(`the jobs did not finish: of ${wanted}, ${seen.processed} processed, ${seen.judged} judged`);
    }
    await delay(PAUSE_MS);
    seen = await worked(waiting);
  }
}
