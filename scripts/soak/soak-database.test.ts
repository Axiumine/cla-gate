// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { sql } from 'kysely';
import { pino } from 'pino';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { Boss } from '../../src/server/adapters/jobs/boss.ts';
import { completing, runWorld } from '../../src/server/services/job-run-fixture/test-support.ts';
import { testConfig } from '../../src/server/test-support.ts';
import { memoryBoss } from './memory-boss.ts';
import { openRehearsalDatabase } from './rehearsal-database.ts';
import { jobQueueOn } from './soak-database.ts';

test('the rehearsal database is a migrated PGlite that the server is handed', async () => {
  const database = await openRehearsalDatabase();
  onTestFinished(async () => {
    await database.owner.destroy();
  });
  const { rows } = await sql<{ count: string }>`select count(*) as count from webhook_deliveries`.execute(
    database.owner,
  );
  expect(Number(rows[0]?.count)).toBe(0);
  expect(database.boot.createDb?.(testConfig({}), pino({ level: 'silent' }))).toBe(database.owner);
  await expect(database.drop()).resolves.toBeUndefined();
});

test('the application queue runs on the pg-boss it is given and polls twice a second', async () => {
  const boss = memoryBoss();
  const work = vi.fn<Boss['work']>((name) => Promise.resolve(name));
  const createBoss = vi.fn(() => ({ ...boss, work }));
  const { deps } = runWorld((registry) => {
    registry.register('sync-installation', completing());
  });
  const queue = await jobQueueOn(createBoss)(testConfig({}), pino({ level: 'silent' }), { ...deps, concurrency: 3 });
  await queue.stop();
  expect(createBoss).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ connectionString: testConfig({}).databaseUrl.reveal() }),
  );
  expect(work.mock.calls[0]?.[1]).toMatchObject({ localConcurrency: 3, pollingIntervalSeconds: 0.5 });
});
