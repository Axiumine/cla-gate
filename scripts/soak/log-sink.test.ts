// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { createLogger } from '../../src/server/adapters/http/logger.ts';
import { runJob } from '../../src/server/services/job-run.ts';
import { JOBS, queuedJob, runWorld } from '../../src/server/services/job-run-fixture/test-support.ts';
import { logSink } from './log-sink.ts';

const line = (level: number, msg: string): string => `{"level":${level},"secret":"not to be kept","msg":"${msg}"}\n`;

test('only the messages of errors and worse are kept, and only the first three', () => {
  const sink = logSink();
  for (const [level, msg] of [
    [30, 'info'],
    [40, 'warning'],
    [50, 'first'],
    [60, 'second'],
    [50, 'third'],
    [50, 'fourth'],
  ] as const) {
    sink.write(line(level, msg));
  }
  expect(sink.errors).toEqual(['first', 'second', 'third']);
});

test('every line is handed on to whoever asked for them', () => {
  const lines: string[] = [];
  const sink = logSink((each) => lines.push(each));
  sink.write(line(30, 'a'));
  sink.write(line(50, 'b'));
  expect(lines).toEqual([line(30, 'a'), line(50, 'b')]);
});

test('a job that failed is kept, although the job wrapper logs it as a warning', async () => {
  const sink = logSink();
  const { deps } = runWorld((registry) => {
    registry.register('sync-installation', () => Promise.reject(new Error('GitHub said no')));
  });
  const logger = createLogger({ logLevel: 'info' }, { write: sink.write });
  const run = runJob('sync-installation', queuedJob(JOBS.syncInstallation), { ...deps, logger });
  await expect(run).rejects.toThrow('GitHub said no');
  expect(sink.errors).toEqual(['job.failed']);
});

test.each(['job.payload_invalid', 'dead_letter.failed'])('the warning %s is a job that did not do its work', (msg) => {
  const sink = logSink();
  sink.write(line(40, msg));
  expect(sink.errors).toEqual([msg]);
});
