// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import process from 'node:process';
import { defineConfig } from 'vitest/config';
import { scriptsProject, serverProject, smokeProject, webProject } from './vitest.projects.ts';

// Thresholds are 100% and the exclusion list is fixed (docs/quality-gates.md, Thresholds): never add to it. The entries
// beyond tests, declarations, e2e and the leak scenarios are test setup files: the Vitest globalSetup file, which runs in
// the main process where V8 coverage cannot see it, and the setup file of the `web` project (E17-S01). The MSW handlers of the
// web tests are written in helpers that are covered (src/web/test-support/render.tsx, src/web/api/test-support.ts), so no
// entry exempts a directory of them: an entry that matches no file would exempt whatever is put there later.
// The projects are `scripts`, `server` and `web` (vitest.projects.ts), and `smoke` when SMOKE=1 (E19-S08).
// With DATABASE_URL set, the server project runs against that Postgres instead of PGlite (see global-setup.ts). One
// shared database per run means one test file at a time.
const realPostgres = (process.env['DATABASE_URL'] ?? '') !== '';
// The container smoke test needs Docker and minutes, so it is a project of `yarn smoke` (SMOKE=1) and of nothing else.
const smoke = process.env['SMOKE'] === '1';

export default defineConfig({
  test: {
    fileParallelism: !realPostgres,
    // The tooling tests start real processes (Semgrep, Trivy, ESLint, git, Stryker); on a busy machine that takes longer than
    // the default 5 s and failed whole pre-push runs without a wrong result. The limit only tells slow from hung. The `server`
    // project sets its own, and the scripts scope of the mutation gate does not read this file.
    testTimeout: 60_000,
    projects: [scriptsProject, serverProject, webProject, ...(smoke ? [smokeProject] : [])],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}', 'scripts/**/*.ts'],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.d.ts',
        '**/global-setup.ts',
        '**/vitest.setup.ts',
        'e2e/**',
        'tests/leaks/**',
      ],
      thresholds: { 100: true },
      // lcov is the machine-readable report for tools run by hand (a local Qodana run, an editor). No CI job reads it: Qodana
      // runs on the candidate stage without a coverage input (E20-S08).
      reporter: ['text', 'lcov'],
    },
  },
});
