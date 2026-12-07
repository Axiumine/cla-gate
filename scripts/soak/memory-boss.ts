// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// A job queue in memory for the control of the soak (`yarn soak:control`), which has no database server and therefore no
// pg-boss. The application's own workers, handlers and enqueuer run on it. It does only what the control needs: a job runs
// after the jobs that were sent to its queue before it, and nothing of a finished job is kept. It has no transactions, no
// retries, no schedules and no stored jobs, so it proves nothing about pg-boss; `yarn soak` uses the real one.
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { Boss } from '../../src/server/adapters/jobs/boss.ts';
import {
  QUEUE_DEFINITIONS,
  queueSettings,
  SCHEDULER_QUEUE,
  schedulerQueueSettings,
} from '../../src/server/adapters/jobs/queues.ts';

type Handler = Parameters<Boss['work']>[2];

const EXISTING = [
  ...QUEUE_DEFINITIONS.map((definition) => ({ name: definition.name, ...queueSettings(definition) })),
  { name: SCHEDULER_QUEUE, ...schedulerQueueSettings() },
];

const done = (): Promise<void> => Promise.resolve();

export function memoryBoss(): Boss {
  const handlers = new Map<string, Handler>();
  /** The last job of each queue: the next one runs after it. */
  const tails = new Map<string, Promise<unknown>>();
  let stopped = false;

  const run = async (name: string, id: string, data: object): Promise<unknown> => {
    // The sender's transaction goes on first.
    await nextTurn();
    const handler = stopped ? undefined : handlers.get(name);
    // A job that fails is dropped: the workers have logged why, and the round that sent it does not complete.
    return handler?.([{ id, data, retryCount: 0, signal: new AbortController().signal }]).catch(() => undefined);
  };

  return {
    start: done,
    stop: async () => {
      stopped = true;
      await Promise.all(tails.values());
    },
    work: (name, _options, handler) => {
      handlers.set(name, handler);
      return Promise.resolve(name);
    },
    on: () => undefined,
    createQueue: done,
    updateQueue: done,
    getQueues: (names) => Promise.resolve(EXISTING.filter((queue) => names.includes(queue.name))),
    getBamStatus: () => Promise.resolve([]),
    send: (name, data, options) => {
      const id = String(options.id);
      const before = tails.get(name) ?? Promise.resolve();
      tails.set(
        name,
        before.then(() => run(name, id, data)),
      );
      return Promise.resolve(id);
    },
    findJobs: () => Promise.resolve([]),
    deleteJob: done,
    cancel: done,
    schedule: done,
    unschedule: done,
  };
}
