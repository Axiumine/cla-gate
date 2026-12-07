// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Waiting for the jobs of a round: every delivery marked processed and every pull request with its verdict, as the database
// says it, whatever queue ran them.
import { setTimeout as delay } from 'node:timers/promises';
import type { Kysely } from 'kysely';
import type { Database } from '../../src/server/adapters/db/schema.ts';

const DEFAULT_TIMEOUT_MS = 60_000;
const PAUSE_MS = 100;

/** How many of this round's deliveries are marked processed and of its pull requests have a verdict. */
async function worked(owner: Kysely<Database>, deliveries: readonly string[], prNumbers: readonly number[]) {
  const processed = await owner
    .selectFrom('webhook_deliveries')
    .select('delivery_id')
    .where('delivery_id', 'in', deliveries)
    .where('processed_at', 'is not', null)
    .execute();
  const judged = await owner
    .selectFrom('pr_evaluations')
    .select('pr_number')
    .where('pr_number', 'in', prNumbers)
    .where('result', 'in', ['success', 'failure'])
    .execute();
  return { processed: processed.length, judged: judged.length };
}

export interface Waiting {
  /** A connection that sees what the jobs wrote. */
  readonly owner: Kysely<Database>;
  /** The delivery ids and pull request numbers of the round. */
  readonly deliveries: readonly string[];
  readonly prNumbers: readonly number[];
  /** How long the jobs may take; a minute when not given. */
  readonly timeoutMs?: number | undefined;
}

/** Resolves when every job of the round is done. @throws Error when that takes longer than it may. */
export async function settle({ owner, deliveries, prNumbers, timeoutMs = DEFAULT_TIMEOUT_MS }: Waiting): Promise<void> {
  const end = Date.now() + timeoutMs;
  const wanted = prNumbers.length;
  let seen = await worked(owner, deliveries, prNumbers);
  while (seen.processed < wanted || seen.judged < wanted) {
    if (Date.now() >= end) {
      throw new Error(`the jobs did not finish: of ${wanted}, ${seen.processed} processed, ${seen.judged} judged`);
    }
    await delay(PAUSE_MS);
    seen = await worked(owner, deliveries, prNumbers);
  }
}
