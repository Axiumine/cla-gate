// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The real-Postgres runs of CI (`yarn ci:postgres-tests lan|roles|parity|soak`): the three test runs and the memory soak of
// the server, what each one runs, with which flags, and what it refuses to do. The flags are set here and nowhere else, and
// each run sets all of them, so that nothing left in the environment of a job can turn the role tests on against a server
// that others use.
import { CI_DATABASES } from './ci-database.ts';
import type { Env } from './env.ts';
import { variable } from './env.ts';
import { reportLines } from './errors.ts';
import type { Io } from './io.ts';
import type { RealPostgresFiles } from './real-postgres-files.ts';

export interface TestsDeps {
  readonly files: () => RealPostgresFiles;
  /** Runs a command with `env` added to the environment, stdio inherited; resolves with its exit code. */
  readonly run: (command: string, args: readonly string[], env: Readonly<Record<string, string>>) => Promise<number>;
}

const USAGE = 'usage: ci-postgres-tests <lan|roles|parity|soak>';

/** Workers of the parity run, each with a database of its own: the CI role may hold 100 connections. */
export const PARITY_WORKERS = 4;

interface TestRun {
  /** What is spawned; `yarn` when not given. */
  readonly command?: 'node';
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** Every flag of every run: `''` is "off", because each flag counts only as `1`. */
function flags(on: { readonly roles?: true; readonly ci?: true; readonly perWorker?: true }) {
  return {
    REQUIRE_REAL_POSTGRES: '1',
    CLA_ROLE_TESTS: on.roles === true ? '1' : '',
    [CI_DATABASES]: on.ci === true ? '1' : '',
    CLA_PG_PER_WORKER: on.perWorker === true ? '1' : '',
  };
}

const SERVER = ['vitest', 'run', '--project', 'server'] as const;
const SOAK = ['--expose-gc', 'scripts/soak/soak.ts', 'server'] as const;

/** A list that came out empty would make Vitest run everything, or leave nothing out of the parallel run. */
function required(files: readonly string[]): readonly string[] {
  if (files.length === 0) {
    throw new Error('no real-Postgres test file was found: refusing to run');
  }
  return files;
}

/** The role tests create, alter and drop roles: only the job's own container on the loopback interface may take them. */
function requireOwnContainer(env: Env): void {
  const host = URL.parse(variable(env, 'DATABASE_URL'))?.hostname;
  if (host !== '127.0.0.1' || variable(env, 'CLA_PG_CONTAINER') === '') {
    throw new Error(
      'the role tests run only on the container of `ci:postgres start` (CLA_PG_CONTAINER, DATABASE_URL on 127.0.0.1)',
    );
  }
}

/** Without it the suite would run on PGlite and every real-Postgres test would fail one by one. */
function requireDatabaseUrl(env: Env): void {
  if (variable(env, 'DATABASE_URL') === '') {
    throw new Error('DATABASE_URL is empty');
  }
}

const PLANS = new Map<string, (env: Env, files: RealPostgresFiles) => TestRun>([
  ['lan', (_env, { lan }) => ({ args: [...SERVER, ...required(lan)], env: flags({ ci: true }) })],
  [
    'roles',
    (env, { roles }) => {
      requireOwnContainer(env);
      return { args: [...SERVER, ...required(roles)], env: flags({ roles: true }) };
    },
  ],
  [
    'parity',
    // The `server` project itself leaves the listed files out when CLA_PG_PER_WORKER=1 (vitest.projects.ts).
    (_env, { lan, roles }) => {
      required(lan);
      required(roles);
      return { args: [...SERVER, `--maxWorkers=${PARITY_WORKERS}`], env: flags({ ci: true, perWorker: true }) };
    },
  ],
  // No test run: the soak (scripts/soak/), whose database gets CI's name so that a later job can sweep it. It is what
  // `yarn soak` runs, without Yarn in between: Yarn leaves SIGINT to the process group, and a cancelled job signals only
  // the first process of its step, from which `runChild` hands the signal on so that the soak can drop its database.
  ['soak', () => ({ command: 'node', args: SOAK, env: flags({ ci: true }) })],
]);

/** Exit code: the one of Vitest, 1 when the run is refused, 2 usage. */
export async function runPostgresTestsCli(argv: readonly string[], env: Env, io: Io, deps: TestsDeps): Promise<number> {
  const [mode = ''] = argv;
  const plan = argv.length === 1 ? PLANS.get(mode) : undefined;
  if (plan === undefined) {
    io.err(USAGE);
    return 2;
  }
  try {
    requireDatabaseUrl(env);
    const run = plan(env, deps.files());
    return await deps.run(run.command ?? 'yarn', run.args, run.env);
  } catch (error) {
    reportLines('ci-postgres-tests', mode, error).forEach((line) => {
      io.err(line);
    });
    return 1;
  }
}
