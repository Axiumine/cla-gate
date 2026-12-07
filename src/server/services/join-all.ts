// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni

// How background jobs and writes wait for work they started side by side (docs/architecture.md, Rules; join-all.test.ts holds
// those paths to it). The built-in `all` of Promise rejects at the first failure and leaves the rest running: a job would be
// over as failed while its other halves still ask GitHub, query the database or write, after the queue was told and the
// shutdown counted it as done. On a real Postgres the tests saw it as a deadlock: the next test dropped the schema under the
// queries of a job that had already failed. A read that a person waits for keeps the built-in and fails at once.

/**
 * The values of `started`, in its order. When one rejects, the first failure is thrown, and only after every other one has
 * settled; what the others come to is dropped.
 */
export async function joinAll<const T extends readonly Promise<unknown>[] | []>(
  started: T,
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  try {
    return await Promise.all(started);
  } catch (error) {
    await Promise.allSettled(started);
    throw error;
  }
}
