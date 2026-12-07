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

// The rule of docs/architecture.md, for the code where work left behind does harm: a background job, whose failure the queue
// acts on at once (it may run the job again, and the shutdown counts it as done), and any file that writes or enqueues, which
// would go on doing so after its caller was told it failed. A new fan-out there must not use a fail-fast wait. Reads that a
// person waits for are left alone on purpose: they answer the failure at once and change nothing. The scan reads one file at a
// time, so it does not follow a job into a helper of another directory that neither writes nor enqueues.
const JOB_PATHS =
  /^(?:adapters\/jobs|services\/(?:close-pr|dead-letter|evaluate-pr|finalise|merge-group|recheck|reporting|retention|sweep))\//;
const WRITES = /\b(?:insertInto|updateTable|deleteFrom|transaction|enqueue\w*)\s*[(<]/;
const FAIL_FAST = /\b(?:Promise\s*\.\s*(?:all|any)|mapConcurrently)\s*[(<]/;

test('no background job and no file that writes or enqueues waits for side-by-side work with a fail-fast wait', () => {
  const server = sourceTree(path.resolve(import.meta.dirname, '..'));
  const read = (file: string) =>
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: `file` comes from the listing of the server directory
    fs.readFileSync(path.join(server, file), 'utf8');
  const guarded = serverSources(server).filter((file) => JOB_PATHS.test(file) || WRITES.test(read(file)));
  expect(guarded).toEqual(
    expect.arrayContaining([
      'adapters/jobs/pending.ts',
      'adapters/jobs/workers.ts',
      'services/evaluate-pr/org-facts.ts',
      'services/merge-group/judge-merge-group.ts',
      'services/merge-group/member-discovery.ts',
      'services/audit.ts',
    ]),
  );
  expect(guarded.filter((file) => FAIL_FAST.test(read(file)))).toEqual([]);
});

test.each([
  'await Promise.all([first(), second()]);',
  'await Promise.any(attempts);',
  'await mapConcurrently(numbers, 5, evaluate);',
])('the scan sees the fail-fast wait in %s', (code) => {
  expect(FAIL_FAST.test(code)).toBe(true);
});

test.each(['await joinAll(group);', 'await Promise.allSettled(group);', 'await mapJoined(numbers, 5, evaluate);'])(
  'the scan lets %s through',
  (code) => {
    expect(FAIL_FAST.test(code)).toBe(false);
  },
);
