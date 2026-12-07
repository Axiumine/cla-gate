// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { setImmediate as nextTurn } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { missingQueues } from '../../src/server/adapters/jobs/queue-check.ts';
import { QUEUE_DEFINITIONS, queueSettings, SCHEDULER_QUEUE } from '../../src/server/adapters/jobs/queues.ts';
import { memoryBoss } from './memory-boss.ts';

const OPTIONS = { localConcurrency: 1, batchSize: 1 as const, perJobResults: true as const };

type Job = Parameters<Parameters<ReturnType<typeof memoryBoss>['work']>[2]>[0][number];

test('every queue of the application exists, as the start of the real queue checks', async () => {
  const boss = memoryBoss();
  expect(await missingQueues(boss)).toEqual([]);
  const first = QUEUE_DEFINITIONS[0].name;
  expect((await boss.getQueues([first, SCHEDULER_QUEUE])).map((queue) => queue.name)).toEqual([first, SCHEDULER_QUEUE]);
});

test('jobs run after the send resolves, one after the other in the order of their queue', async () => {
  const boss = memoryBoss();
  const events: string[] = [];
  await boss.work('a', OPTIONS, async ([job]) => {
    events.push(`start ${job?.id} ${JSON.stringify(job?.data)} ${job?.retryCount} ${job?.signal.aborted}`);
    await nextTurn();
    await nextTurn();
    events.push(`end ${job?.id}`);
    return [];
  });
  expect(await boss.send('a', { n: 1 }, { id: 'one' })).toBe('one');
  await boss.send('a', { n: 2 }, { id: 'two' });
  expect(events).toEqual([]);
  await boss.stop();
  // Stopping waits for the jobs that were sent; the ones that had not started do not start.
  expect(events).toEqual([]);

  const again = memoryBoss();
  const done: string[] = [];
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await again.work('a', OPTIONS, async ([job]: Job[]) => {
    done.push(`start ${job?.id}`);
    await gate;
    done.push(`end ${job?.id}`);
    return [];
  });
  await again.send('a', {}, { id: 'one' });
  await again.send('a', {}, { id: 'two' });
  await nextTurn();
  await nextTurn();
  expect(done).toEqual(['start one']);
  release();
  for (let turn = 0; turn < 5; turn += 1) {
    await nextTurn();
  }
  expect(done).toEqual(['start one', 'end one', 'start two', 'end two']);
  await again.stop();
});

test('a stop waits for the job that is running', async () => {
  const boss = memoryBoss();
  const events: string[] = [];
  await boss.work('a', OPTIONS, async () => {
    events.push('start');
    await nextTurn();
    await nextTurn();
    events.push('end');
    return [];
  });
  await boss.send('a', {}, { id: 'one' });
  await nextTurn();
  await boss.stop();
  expect(events).toEqual(['start', 'end']);
});

test('a job that fails does not stop the next one, and a queue without a worker drops its jobs', async () => {
  const boss = memoryBoss();
  const ran: unknown[] = [];
  await boss.work('a', OPTIONS, ([job]) => {
    ran.push(job?.id);
    return Promise.reject(new Error('boom'));
  });
  await boss.send('a', {}, { id: 'one' });
  await boss.send('a', {}, { id: 'two' });
  await boss.send('nobody', {}, { id: 'three' });
  for (let turn = 0; turn < 5; turn += 1) {
    await nextTurn();
  }
  expect(ran).toEqual(['one', 'two']);
  await boss.stop();
});

test('the rest of the queue does nothing and answers', async () => {
  const boss = memoryBoss();
  boss.on('error', () => undefined);
  await boss.start();
  const settings = queueSettings(QUEUE_DEFINITIONS[0]);
  await boss.createQueue('a', settings);
  await boss.updateQueue('a', { ...settings, deadLetter: SCHEDULER_QUEUE });
  await boss.deleteJob('a', 'one', { db: { executeSql: () => Promise.resolve({ rows: [] }) } });
  await boss.cancel('a', ['one']);
  await boss.schedule('a', '* * * * *', {});
  await boss.unschedule('a');
  expect(await boss.findJobs('a', {})).toEqual([]);
  expect(await boss.getBamStatus()).toEqual([]);
});
