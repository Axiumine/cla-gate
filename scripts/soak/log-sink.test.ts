// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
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
