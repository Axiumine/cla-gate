// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import process from 'node:process';
import { expect, onTestFinished, test, vi } from 'vitest';
import { freePort, UNREACHABLE_DATABASE_URL } from './test-support.ts';

// main.ts runs on import: these tests are its boot test. It is imported fresh each time, from the environment. Its job
// queue is pg-boss on DATABASE_URL, which needs a real PostgreSQL: the module that starts it is replaced by a fake queue
// (the default is tested in boot-queue.test.ts). The database is node-postgres on DATABASE_URL, and the start-up check
// (E19-S02) would wait for it: it is replaced by PGlite (the check and its failure are tested in boot-database.test.ts).

async function importMain(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  vi.resetModules();
  vi.doMock('./adapters/jobs/runtime.ts', async () => {
    const { fakeJobQueue } = await import('./test-support.ts');
    return { startJobQueue: () => Promise.resolve(fakeJobQueue()) };
  });
  vi.doMock('./adapters/db/pg.ts', async (importOriginal) => {
    const { freshPgliteDatabase } = await import('./adapters/db/snapshot/test-support.ts');
    return { ...(await importOriginal<typeof import('./adapters/db/pg.ts')>()), createPgDatabase: freshPgliteDatabase };
  });
  onTestFinished(() => {
    vi.doUnmock('./adapters/db/pg.ts');
    vi.doUnmock('./adapters/jobs/runtime.ts');
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });
  return import('./main.ts');
}

test('main boots the server from process.env and shuts down on SIGTERM', async () => {
  const before = process.listenerCount('SIGTERM');
  const { server } = await importMain({
    DATABASE_URL: UNREACHABLE_DATABASE_URL,
    HOST: '127.0.0.1',
    PORT: String(await freePort()),
    LOG_LEVEL: 'silent',
  });
  expect(server?.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect((await fetch(`${server?.address}/healthz`)).status).toBe(200);
  expect(process.listenerCount('SIGTERM')).toBe(before + 1);
  process.emit('SIGTERM');
  await vi.waitFor(async () => {
    await expect(fetch(`${server?.address}/healthz`)).rejects.toThrow();
  });
  expect(process.listenerCount('SIGTERM')).toBe(before);
  expect(process.exitCode).toBeUndefined();
});

test('main reports an invalid environment and exits with code 1', async () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const { server } = await importMain({ DATABASE_URL: '', PORT: '99999' });
  expect(server).toBeUndefined();
  expect(process.exitCode).toBe(1);
  expect(stderr.mock.calls.map(([chunk]) => String(chunk).split(':')[0])).toEqual(['DATABASE_URL', 'PORT']);
});
