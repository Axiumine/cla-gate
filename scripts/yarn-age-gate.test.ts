// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import path from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { readText } from './ci/lib/test-support.ts';

// Hard rule 8: Yarn's one-day age gate is set in the repository, because a user-level `.yarnrc.yml` can set it to 0 and a
// project that relies on the default then has no gate. The schema keeps this key only, so a failure prints nothing else.

const SETTING = z.object({ npmMinimalAgeGate: z.unknown().optional() });
/** Yarn reads a number as minutes. */
const ONE_DAY = 24 * 60;

test('the repository sets the age gate to one day, so that no user-level setting can switch it off', () => {
  const config = SETTING.parse(parse(readText(path.join(import.meta.dirname, '..', '.yarnrc.yml'))));
  expect(config.npmMinimalAgeGate).toBe(ONE_DAY);
});
