// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// What would end the soak process from outside, a signal or an error nobody caught, ends it only after a clean-up. A run
// holds a database on a server others use, and `finally` blocks do not run when a process is killed. SIGKILL cannot be seen.
import process from 'node:process';
import { messageOf } from '../ci/lib/errors.ts';
import { exitCodeOf } from '../dev/lib/child-runner.ts';
import { EXIT_ERROR } from './runner.ts';

/** Ctrl-C and the cancel of a CI job, its timeout, a closed terminal. */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export type StopEvent = (typeof SIGNALS)[number] | 'uncaughtException';

/** The little of `process` that this needs. */
export interface Stops {
  readonly on: (event: StopEvent, listener: (cause: unknown) => void) => unknown;
  readonly off: (event: StopEvent, listener: (cause: unknown) => void) => unknown;
  readonly exit: (code: number) => void;
}

export const systemStops: Stops = {
  on: (event, listener) => process.on(event, listener),
  off: (event, listener) => process.off(event, listener),
  exit: (code) => process.exit(code),
};

/**
 * Until the returned function is called, the first signal or uncaught error runs `cleanUp` and then ends the process: with
 * 128 plus the signal's number, or with the code of a failed run. What follows while it cleans up is ignored.
 */
export function onStop(stops: Stops, cleanUp: (reason: string) => Promise<void>): () => void {
  let stopping = false;
  const stop = async (reason: string, code: number): Promise<void> => {
    if (!stopping) {
      stopping = true;
      // `cleanUp` says itself what it could not do.
      await cleanUp(reason).catch(() => undefined);
      stops.exit(code);
    }
  };
  const signals = SIGNALS.map((signal) => [signal, () => void stop(signal, exitCodeOf(null, signal))] as const);
  const crash = (error: unknown): void => void stop(`an uncaught error (${messageOf(error)})`, EXIT_ERROR);
  const listeners = [...signals, ['uncaughtException', crash] as const];
  for (const [event, listener] of listeners) {
    stops.on(event, listener);
  }
  return () => {
    for (const [event, listener] of listeners) {
      stops.off(event, listener);
    }
  };
}
