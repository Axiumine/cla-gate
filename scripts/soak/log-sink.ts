// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Where the log of the soaked server goes: nowhere. Only the message of the first few errors and failed jobs is kept, never
// their other fields, so that a round can fail on them and say why without printing anything logged beside the message.
import { z } from 'zod';

/**
 * pino's `error` level and above, and the warnings that say a job did not do its work: the queue would retry it later, so
 * the round could look done without it (services/job-run.ts, services/dead-letter/).
 */
const ERROR_LINE = /"level":(?:50|60)[,}]|"msg":"(?:job\.failed|job\.payload_invalid|dead_letter\.failed)"/;
const ERRORS_KEPT = 3;
const errorLine = z.object({ msg: z.string() });

export interface LogSink {
  readonly write: (line: string) => void;
  /** The messages of the first errors and failed jobs. */
  readonly errors: readonly string[];
}

/** `keep` is given every line too: the control uses it to leak on purpose. */
export function logSink(keep?: (line: string) => void): LogSink {
  const errors: string[] = [];
  const write = (line: string): void => {
    keep?.(line);
    if (ERROR_LINE.test(line) && errors.length < ERRORS_KEPT) {
      errors.push(errorLine.parse(JSON.parse(line)).msg);
    }
  };
  return { write, errors };
}
