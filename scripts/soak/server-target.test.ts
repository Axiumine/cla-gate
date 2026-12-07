// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { randomUUID } from 'node:crypto';
import { expect, onTestFinished, test, vi } from 'vitest';
import { CAROL, FRANK } from '../../e2e/support/world/people.ts';
import { memoryBoss } from './memory-boss.ts';
import { openRehearsalDatabase } from './rehearsal-database.ts';
import { authorOf } from './server-settings.ts';
import { assertNothingUnexpected, openServerTarget, type ServerTargetOptions } from './server-target.ts';
import { settle } from './settle.ts';
import type { SoakDatabase } from './soak-database.ts';

// The real server, booted on PGlite with the queue in memory: what a round does and what makes it fail.

const LOAD = { pullRequests: 4, reads: 1 };

async function watched(database: Promise<SoakDatabase> = openRehearsalDatabase()) {
  const real = await database;
  const drop = vi.fn(real.drop);
  return { database: { ...real, drop }, drop };
}

async function open(options: ServerTargetOptions) {
  const target = await openServerTarget(options);
  let closed = false;
  const close = async (): Promise<void> => {
    closed = true;
    await target.close();
  };
  onTestFinished(async () => {
    if (!closed) {
      await target.close();
    }
  });
  return { round: target.round, close };
}

test('pull requests of someone who signed pass, those of someone who did not fail', () => {
  expect([authorOf(1001), authorOf(1002)]).toEqual([CAROL.githubId, FRANK.githubId]);
});

test('a round opens new pull requests and waits until every one has its verdict', async () => {
  const { database, drop } = await watched();
  const lines: string[] = [];
  const waits: number[] = [];
  const target = await open({
    database,
    load: LOAD,
    keep: (line) => lines.push(line),
    githubSleep: (milliseconds) => {
      waits.push(milliseconds);
      return Promise.resolve();
    },
  });
  const verdicts = async () =>
    database.owner
      .selectFrom('pr_evaluations')
      .select(['pr_number', 'result'])
      .where('pr_number', '>=', 1000)
      .orderBy('pr_number')
      .execute();
  await target.round(0);
  expect(await verdicts()).toEqual([
    { pr_number: 1000, result: 'failure' },
    { pr_number: 1001, result: 'success' },
    { pr_number: 1002, result: 'failure' },
    { pr_number: 1003, result: 'success' },
  ]);
  await target.round(1);
  expect((await verdicts()).map((row) => row.pr_number)).toEqual([1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007]);
  // The spacing of the writes to GitHub went to the wait that was given: the server took it from the boot.
  expect(waits.length).toBeGreaterThan(0);
  expect(lines.some((line) => line.includes('"msg":"evaluate_pr.evaluated"'))).toBe(true);
  expect(drop).not.toHaveBeenCalled();
  await target.close();
  expect(drop).toHaveBeenCalledOnce();
});

test('a round whose jobs are never worked is an error, after the time it was given', async () => {
  const deaf = () => ({ ...memoryBoss(), work: (name: string) => Promise.resolve(name) });
  const { database } = await watched(openRehearsalDatabase(deaf));
  const target = await open({ database, load: LOAD, settleTimeoutMs: 300 });
  const started = Date.now();
  await expect(target.round(0)).rejects.toThrow('the jobs did not finish: of 4, 0 processed, 0 judged');
  expect(Date.now() - started).toBeGreaterThanOrEqual(300);
});

test('an error the server logs fails the round and is named by its message only', async () => {
  const { database } = await watched();
  const createJobQueue: SoakDatabase['boot']['createJobQueue'] = (config, logger, workers) => {
    for (const number of [1, 2, 3, 4]) {
      logger.error({ secret: 'not to be printed' }, `made.up_${number}`);
    }
    return database.boot.createJobQueue(config, logger, workers);
  };
  const target = await open({ database: { ...database, boot: { ...database.boot, createJobQueue } }, load: LOAD });
  await expect(target.round(0)).rejects.toThrow(
    /^unexpected in round: GitHub requests \[\], errors \[made\.up_1, made\.up_2, made\.up_3\]$/,
  );
  await expect(target.close()).rejects.toThrow(/^unexpected after the rounds: /);
});

test('an error logged after the last round fails the run when the server is closed', async () => {
  const { database, drop } = await watched();
  const createJobQueue: SoakDatabase['boot']['createJobQueue'] = async (config, logger, workers) => {
    const queue = await database.boot.createJobQueue(config, logger, workers);
    const stop = () => {
      logger.error('made.up_late');
      return queue.stop();
    };
    return { ...queue, stop };
  };
  const target = await openServerTarget({
    database: { ...database, boot: { ...database.boot, createJobQueue } },
    load: LOAD,
  });
  await target.round(0);
  await expect(target.close()).rejects.toThrow(
    /^unexpected after the rounds: GitHub requests \[\], errors \[made\.up_late\]$/,
  );
  expect(drop).toHaveBeenCalledOnce();
});

test('a request that GitHub does not know is as unexpected as an error', () => {
  const github = { unknown: () => ['GET /user'] };
  const asked = () => {
    assertNothingUnexpected({ github, errors: [] }, 'after the rounds');
  };
  expect(asked).toThrow('unexpected after the rounds: GitHub requests [GET /user], errors []');
  const quiet = () => {
    assertNothingUnexpected({ github: { unknown: () => [] }, errors: [] }, 'in round');
  };
  expect(quiet).not.toThrow();
});

test('a pull request of someone whose signature does not count is an error, not a verdict like any other', async () => {
  const { database } = await watched();
  const target = await open({ database, load: LOAD });
  const { id } = await database.owner.selectFrom('users').select('id').limit(1).executeTakeFirstOrThrow();
  await database.owner
    .updateTable('signatures')
    .set({ revoked_at: new Date(), revoked_by: id })
    .where('revoked_at', 'is', null)
    .execute();
  await expect(target.round(0)).rejects.toThrow(/^pull request 100[13] was judged failure, expected success$/);
});

test('a pull request that passed although it had to fail is an error too', async () => {
  const { database } = await watched();
  const target = await open({ database, load: LOAD });
  await target.round(0);
  const waiting = { owner: database.owner, deliveries: [randomUUID()], timeoutMs: 0 };
  await expect(settle({ ...waiting, verdicts: new Map([[1001, 'failure']]) })).rejects.toThrow(
    'pull request 1001 was judged success, expected failure',
  );
});

test('a start that fails is reported as such, even when the database then cannot be removed', async () => {
  const { database } = await watched();
  const broken = {
    ...database,
    boot: { ...database.boot, createJobQueue: () => Promise.reject(new Error('no queue')) },
    drop: () => Promise.reject(new Error('still there')),
  };
  await expect(openServerTarget({ database: broken, load: LOAD })).rejects.toThrow(/the server did not start/);
});

test('a server that does not start is an error, and its database is removed', async () => {
  const { database, drop } = await watched();
  const broken = {
    ...database,
    boot: { ...database.boot, createJobQueue: () => Promise.reject(new Error('no queue')) },
  };
  await expect(openServerTarget({ database: broken, load: LOAD })).rejects.toThrow(/the server did not start: \S/);
  expect(drop).toHaveBeenCalledOnce();
});

test('the database is removed even when the server does not close', async () => {
  const { database, drop } = await watched();
  const createJobQueue: SoakDatabase['boot']['createJobQueue'] = async (config, logger, workers) => {
    const queue = await database.boot.createJobQueue(config, logger, workers);
    return { ...queue, stop: () => Promise.reject(new Error('stuck')) };
  };
  const target = await openServerTarget({
    database: { ...database, boot: { ...database.boot, createJobQueue } },
    load: LOAD,
  });
  await target.close().catch(() => undefined);
  expect(drop).toHaveBeenCalledOnce();
});
