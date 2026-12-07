// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { serverSources } from '../adapters/db/tenant-scan/test-support.ts';
import { sourceTree } from '../source-tree/test-support.ts';
import { joinAll } from './join-all.ts';

/** Everything that is ready to run has run: no promise chain is left half way. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Whether `work` has resolved or rejected, asked as often as the test likes. */
function watch(work: Promise<unknown>): () => boolean {
  let over = false;
  const end = () => {
    over = true;
  };
  work.then(end, end);
  return () => over;
}

test('the values come in the order of the work, whichever finishes first', async () => {
  const first = Promise.withResolvers<number>();
  const joined = joinAll([first.promise, Promise.resolve('second')]);
  await settled();
  first.resolve(1);
  await expect(joined).resolves.toEqual([1, 'second']);
  await expect(joinAll([])).resolves.toEqual([]);
});

test.each([
  [
    'resolves',
    (held: PromiseWithResolvers<number>) => {
      held.resolve(1);
    },
  ],
  [
    'rejects too',
    (held: PromiseWithResolvers<number>) => {
      held.reject(new Error('later'));
    },
  ],
])(
  'a failure is not thrown while other work is still running, and stays the one thrown when that work %s',
  async (_end, finish) => {
    const held = Promise.withResolvers<number>();
    const failure = new Error('first');
    const joined = joinAll([held.promise, Promise.reject(failure)]);
    const over = watch(joined);
    await settled();
    expect(over()).toBe(false);
    finish(held);
    await expect(joined).rejects.toBe(failure);
  },
);

// The rule of the server (docs/architecture.md): a new fan-out that used the built-in would leave work behind again.
test('no file of the server but this one waits for side-by-side work with the built-in that abandons it', () => {
  const server = sourceTree(path.resolve(import.meta.dirname, '..'));
  const sources = serverSources(server);
  expect(sources.length).toBeGreaterThan(100);
  const users = sources.filter((file) =>
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: `file` comes from the listing of the server directory
    /\bPromise\s*\.\s*(?:all|any)\s*[(<]/.test(fs.readFileSync(path.join(server, file), 'utf8')),
  );
  expect(users).toEqual(['services/join-all.ts']);
});
