// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test, vi } from 'vitest';
import {
  codeOf,
  connectedClient,
  createDatabase,
  dropDatabase,
  openAdmin,
  pause,
  removeDatabase,
  serverNowMs,
} from './pg-database.ts';
import { fakeServer, sqlError } from './test-support.ts';

const IN_USE = sqlError('55006', 'database is being accessed by other users');
const DENIED = sqlError('42501', 'permission denied');
const waits: number[] = [];
const wait = (ms: number) => {
  waits.push(ms);
  return Promise.resolve();
};

test('the SQLSTATE of a database error, and nothing for any other value', () => {
  expect(codeOf(IN_USE)).toBe('55006');
  expect(codeOf(new Error('x'))).toBeUndefined();
  expect(codeOf({ code: '55006' })).toBeUndefined();
  expect(codeOf(undefined)).toBeUndefined();
});

test("the server's time is read from the server, in milliseconds", async () => {
  const server = fakeServer([], () => [{ seconds: 1_800_000_000.5 }]);
  await expect(serverNowMs(server)).resolves.toBe(1_800_000_000_500);
  expect(server.statements).toEqual(['select extract(epoch from now())::float8 as seconds']);
});

test.each([[[]], [[{ seconds: '1800000000' }]], [[{}]]])('an answer of %j is no time', async (rows) => {
  await expect(serverNowMs(fakeServer([], () => rows))).rejects.toThrow();
});

test('a database is copied from template0 and dropped without force, with its name quoted', async () => {
  const server = fakeServer();
  await createDatabase(server, 'odd"name', wait);
  await dropDatabase(server, 'odd"name', wait);
  expect(server.statements).toEqual([
    'create database "odd""name" template template0',
    'drop database if exists "odd""name"',
  ]);
});

test('a database in use is tried again, with a longer wait each time, until it works', async () => {
  waits.length = 0;
  const server = fakeServer([IN_USE, IN_USE]);
  await dropDatabase(server, 'db', wait);
  expect(server.statements).toHaveLength(3);
  expect(waits).toEqual([500, 1000]);
});

test('a database that stays in use fails after six attempts with the error of the server', async () => {
  waits.length = 0;
  const server = fakeServer(Array.from({ length: 6 }, () => IN_USE));
  await expect(dropDatabase(server, 'db', wait)).rejects.toBe(IN_USE);
  expect(server.statements).toHaveLength(6);
  expect(waits).toEqual([500, 1000, 2000, 4000, 8000]);
});

test('any other error is not tried again', async () => {
  waits.length = 0;
  const server = fakeServer([DENIED]);
  await expect(createDatabase(server, 'db', wait)).rejects.toBe(DENIED);
  expect(server.statements).toHaveLength(1);
  expect(waits).toEqual([]);
});

test('a database of the run that stays in use is dropped with force, and only then', async () => {
  const server = fakeServer(Array.from({ length: 6 }, () => IN_USE));
  await removeDatabase(server, 'db', wait);
  expect(server.statements.slice(-2)).toEqual([
    'drop database if exists "db"',
    'drop database if exists "db" with (force)',
  ]);
  const quiet = fakeServer();
  await removeDatabase(quiet, 'db', wait);
  expect(quiet.statements).toEqual(['drop database if exists "db"']);
});

test('an error that force cannot mend is passed on', async () => {
  const server = fakeServer([DENIED]);
  await expect(removeDatabase(server, 'db', wait)).rejects.toBe(DENIED);
  expect(server.statements).toEqual(['drop database if exists "db"']);
});

test('a client is connected with a listener for errors on the idle connection', async () => {
  const listeners: ((error: Error) => void)[] = [];
  const connect = vi.fn(() => Promise.resolve());
  const client = {
    connect,
    on: (_event: 'error', listener: (error: Error) => void) => listeners.push(listener),
  };
  await expect(connectedClient(client)).resolves.toBe(client);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(listeners).toHaveLength(1);
  expect(() => listeners[0]?.(new Error('connection lost'))).not.toThrow();
});

test('openAdmin really connects: a port nothing listens on is refused', async () => {
  await expect(openAdmin('postgres://u:p@127.0.0.1:1/postgres')).rejects.toThrow('ECONNREFUSED');
});

test('pause resolves after the time given', async () => {
  vi.useFakeTimers();
  try {
    let done = false;
    const waiting = pause(5000).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
