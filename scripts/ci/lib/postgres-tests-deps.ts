// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import path from 'node:path';
import { runChild } from '../../dev/lib/child-runner.ts';
import type { TestsDeps } from './postgres-tests-cli.ts';
import { realPostgresFiles } from './real-postgres-files.ts';

const ROOT = path.resolve(import.meta.dirname, '../../..');

/** The real dependencies: the test files of this checkout and a child with inherited output. */
export const systemDeps: TestsDeps = {
  files: () => realPostgresFiles(ROOT),
  run: runChild,
};
