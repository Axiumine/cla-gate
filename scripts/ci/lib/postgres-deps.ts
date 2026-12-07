// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { realExec } from './exec.ts';
import type { LanDeps } from './lan-postgres.ts';
import { openAdmin } from './pg-database.ts';
import { pickSystemFreePort } from './ports.ts';
import type { StartDeps } from './postgres-container.ts';

export interface CliDeps extends StartDeps, LanDeps {
  readonly randomHex: (bytes: number) => string;
}

/** The real dependencies: docker on PATH, crypto randomness, a bind probe on 127.0.0.1, the wall clock, node-postgres. */
export const systemDeps: CliDeps = {
  connect: openAdmin,
  exec: realExec,
  pickPort: pickSystemFreePort,
  sleep: (ms) => delay(ms),
  now: () => Date.now(),
  randomHex: (bytes) => randomBytes(bytes).toString('hex'),
  appendFile: (file, text) => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- GITHUB_ENV or GITHUB_STEP_SUMMARY, set by the Actions runner
    fs.appendFileSync(file, text);
  },
};
