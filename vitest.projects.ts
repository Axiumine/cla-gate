// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import process from 'node:process';
import { configDefaults, type TestProjectInlineConfiguration } from 'vitest/config';
import { realPostgresFiles } from './scripts/ci/lib/real-postgres-files.ts';

// The Vitest projects, defined once for the two configs that use them: vitest.config.ts (every project, with coverage)
// and vitest.stryker.config.ts (the server project only, for the mutation gate of E20-S04). Adding a project here puts it
// in both unless the second one is told otherwise (the web project is in the first only: it needs jsdom, which Stryker
// cannot drive; the smoke project is in the first only, and only with SMOKE=1).

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Whether test files may run at the same time. With DATABASE_URL set they share one database, whose `public` schema every
 * test empties, so they run one at a time, unless CLA_PG_PER_WORKER=1 gives every worker a database of its own.
 */
export function filesInParallel(env: Environment): boolean {
  return (env['DATABASE_URL'] ?? '') === '' || env['CLA_PG_PER_WORKER'] === '1';
}

/**
 * What the `server` project leaves out: the web tests and, on a real server with a database per worker, the files that use
 * the database of the run itself or change roles (they run one at a time, `yarn ci:postgres-tests lan` and `roles`).
 * It is done here because Vitest's own `--exclude` reaches no project, only the root configuration.
 */
export function serverExclude(env: Environment, root: string): string[] {
  const base = [...configDefaults.exclude, 'src/web/**'];
  if ((env['DATABASE_URL'] ?? '') === '' || env['CLA_PG_PER_WORKER'] !== '1') {
    return base;
  }
  const { lan, roles } = realPostgresFiles(root);
  return [...base, ...lan, ...roles];
}

/** The tooling tests under scripts/. */
export const scriptsProject: TestProjectInlineConfiguration = {
  extends: true,
  test: {
    name: 'scripts',
    environment: 'node',
    include: ['scripts/**/*.test.ts'],
    // The tooling tests start real processes (Semgrep, Trivy, ESLint, git, Stryker); on a busy machine that takes longer
    // than the default 5 s. The limit only tells slow from hung. It is here and not in vitest.config.ts so that the
    // scripts scope of the mutation gate, which does not read that file, has it too.
    testTimeout: 60_000,
  },
};

/** The server and shared code tests under src/. With DATABASE_URL set they run against that Postgres (global-setup.ts). */
export const serverProject: TestProjectInlineConfiguration = {
  extends: true,
  test: {
    name: 'server',
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // The web tests (src/web) run in the `web` project, in jsdom.
    exclude: serverExclude(process.env, import.meta.dirname),
    // The second one writes the data directories every PGlite of the tests starts from, instead of running initdb.
    globalSetup: ['src/server/adapters/db/global-setup.ts', 'src/server/adapters/db/snapshot-setup/test-support.ts'],
    // PGlite boots a WASM Postgres (about 0.1 s from a copy, 0.5 s with initdb) and CI runners are slow.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
};

/** The web app tests under src/web (E17-S01): jsdom, Testing Library and an MSW server that refuses unhandled requests. */
export const webProject: TestProjectInlineConfiguration = {
  extends: true,
  test: {
    name: 'web',
    environment: 'jsdom',
    // The page address of every test. jsdom's own default carries port 3000, which nothing in this repository uses or listens on.
    environmentOptions: { jsdom: { url: 'http://localhost/' } },
    include: ['src/web/**/*.test.{ts,tsx}'],
    setupFiles: ['src/web/test-support/vitest.setup.ts'],
    // Vitest turns every .css import into an empty module. The stylesheets are read as text (`?raw`) by the tests of the design
    // tokens (E17-S05), which parse them, so that form alone is let through.
    css: { include: [/\.css\?raw$/] },
  },
};

/**
 * The container smoke test (E19-S08, `yarn smoke`): it builds the image and starts the operator stack with Docker, so it is
 * part of no other run. vitest.config.ts adds it when SMOKE=1, which `yarn smoke` sets. One stack serves every file of it
 * (the global setup starts it, the files connect to it), so the files run one after the other, and the timeouts are those of
 * a real build and a real database, not of a unit test.
 */
export const smokeProject: TestProjectInlineConfiguration = {
  extends: true,
  test: {
    name: 'smoke',
    environment: 'node',
    include: ['tests/smoke/**/*.test.ts'],
    globalSetup: ['tests/smoke/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    // A cold image build happens in the global setup, which this limit may cover; the job's own timeout is the real bound.
    hookTimeout: 600_000,
  },
};
