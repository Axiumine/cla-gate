// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { tempDir } from '../code-caps/test-support.ts';
import { STALE_AFTER_SECONDS } from './lib/ci-database.ts';
import { expression, findOnPath, readText, writeExecutable } from './lib/test-support.ts';

// The real-Postgres jobs: `postgres` of .github/workflows/integration.yml, and
// `postgres-parity` and `server-soak` of candidate.yml. Each uses a PostgreSQL of its own, a container set up as the shared
// server of the LAN was (`yarn ci:postgres start-shared`; the CI server reaches no LAN), so their steps are pinned here,
// line by line. What each run does is pinned in lib/postgres-tests-cli.test.ts, the roles in lib/postgres-cli.test.ts.

const ROOT = path.resolve(import.meta.dirname, '../..');
const stepSchema = z.object({
  name: z.string(),
  run: z.string().optional(),
  uses: z.string().optional(),
  if: z.string().optional(),
  shell: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  'continue-on-error': z.unknown().optional(),
});
const workflowSchema = z.object({
  env: z.record(z.string(), z.string()).optional(),
  jobs: z.record(z.string(), z.looseObject({ steps: z.array(stepSchema) })),
});

const FILES = ['ci.yml', 'integration.yml', 'candidate.yml', 'mutation.yml', 'codeql.yml', 'scorecard.yml'];
const workflows = FILES.map((file) => {
  const text = readText(path.join(ROOT, '.github/workflows', file));
  const parsed: unknown = parse(text);
  return { file, text, ...workflowSchema.parse(parsed) };
});
const jobs = workflows.flatMap((workflow) =>
  Object.entries(workflow.jobs).map(([id, job]) => ({ file: workflow.file, id, job })),
);

function jobNamed(id: string) {
  const found = jobs.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`no workflow has a job ${id}`);
  }
  return found.job;
}

const SHARED = 'Start the PostgreSQL 19 container that stands in for the shared server';
const PREPARE = 'Check the server and its roles (mask, version, leftovers)';
const LAN_TESTS = 'Real-Postgres tests as the CI role';
const PARITY_TESTS = 'Server tests as the CI role, one database per worker';
const REMOVE_SHARED = 'Remove the stand-in of the shared server';
const START = 'Start PostgreSQL 19 (random free loopback port)';
const SUMMARY = 'Record the server version in the job summary';
const ROLE_TESTS = 'Role tests against the container';
const STOP = 'Remove the PostgreSQL container';
const CONTROL = 'Positive control (the soak must fail on a leak, pass without one and report an error)';
const SOAK = 'Server memory soak as the CI role, with pg-boss';
const CLEANUP = expression("always() && env.CLA_PG_CONTAINER != ''");
// Each job, its workflow and the steps that follow the install.
const LAN_JOBS = [
  ['postgres', 'integration.yml', [SHARED, PREPARE, LAN_TESTS]],
  ['postgres-parity', 'candidate.yml', [SHARED, PREPARE, PARITY_TESTS]],
  ['server-soak', 'candidate.yml', [CONTROL, SHARED, PREPARE, SOAK]],
] as const;

test('no job has an environment, and no workflow names a database secret', () => {
  expect(jobs.filter(({ job }) => job['environment'] !== undefined)).toEqual([]);
  expect(workflows.filter(({ text }) => text.includes('CI_DATABASE_URL }}')).map(({ file }) => file)).toEqual([]);
});

// The URLs come from the start step through GITHUB_ENV, so no step of these jobs sets one.
test.each(LAN_JOBS)('%s makes its server, checks it and runs on it, with no variable of its own', (id) => {
  const steps = jobNamed(id).steps;
  expect(steps.find((step) => step.name === SHARED)).toEqual({ name: SHARED, run: 'yarn ci:postgres start-shared' });
  expect(steps.find((step) => step.name === PREPARE)).toEqual({ name: PREPARE, run: 'yarn ci:postgres lan' });
  expect(steps.filter((step) => step.env !== undefined)).toEqual([]);
  expect(jobNamed(id)['env']).toBeUndefined();
});

test('the tests and the soak run on the server of the start step', () => {
  expect(jobNamed('postgres').steps.find((step) => step.name === LAN_TESTS)?.run).toBe('yarn ci:postgres-tests lan');
  const parity = jobNamed('postgres-parity').steps.find((step) => step.name === PARITY_TESTS);
  expect(parity?.run).toBe('yarn ci:postgres-tests parity');
  // `exec` and no Yarn: the signals of a cancelled job reach the soak, which drops its database on them.
  expect(jobNamed('server-soak').steps.find((step) => step.name === SOAK)?.run).toBe(
    'exec node scripts/ci/postgres-tests.ts soak',
  );
});

test.each(LAN_JOBS)('%s runs on the CI server and cannot be skipped', (id, file) => {
  const job = jobNamed(id);
  expect(job['name']).toBe(id);
  expect(job['runs-on']).toBe('runner4');
  expect(job['needs']).toBeUndefined();
  expect(job['if']).toBeUndefined();
  expect(job['strategy']).toBeUndefined();
  expect(job['continue-on-error']).toBeUndefined();
  expect(job['permissions']).toBeUndefined();
  expect(job.steps.filter((step) => step['continue-on-error'] !== undefined)).toEqual([]);
  expect(job.steps.find((step) => step.name === 'Require the stage branch')).toBeUndefined();
  expect(jobs.filter((each) => each.id === id).map((each) => each.file)).toEqual([file]);
});

// The install scripts run before any database exists: the job installs first, and only then makes the server.
test.each(LAN_JOBS)('%s prepares the server after the install and before what uses it', (id, _file, after) => {
  const names = jobNamed(id).steps.map((step) => step.name);
  const install = names.indexOf('Install dependencies');
  expect(install).toBeGreaterThan(names.indexOf('Check out the repository'));
  expect(names.slice(install + 1, install + 1 + after.length)).toEqual(after);
});

test('server-soak proves that the soak can fail before it makes a server, and only the cleanup follows the soak', () => {
  const steps = jobNamed('server-soak').steps;
  expect(steps.find((step) => step.name === CONTROL)).toEqual({ name: CONTROL, run: 'yarn soak:control' });
  expect(steps.slice(-2).map((step) => step.name)).toEqual([SOAK, STOP]);
  expect(steps.filter((step) => step.if !== undefined).map((step) => [step.name, step.if])).toEqual([[STOP, CLEANUP]]);
});

// `postgres-parity` gates a release: a step with a condition could be left out and the job would still be green. Only the
// cleanup, after the tests, has one.
test('no step of postgres-parity but the cleanup has a condition, so it cannot be green without running its tests', () => {
  const steps = jobNamed('postgres-parity').steps;
  expect(steps.slice(-2).map((step) => step.name)).toEqual([PARITY_TESTS, STOP]);
  expect(steps.filter((step) => step.if !== undefined).map((step) => [step.name, step.if])).toEqual([[STOP, CLEANUP]]);
});

test('postgres runs the files of the CI role first, then the role files in a container of their own, which it always removes', () => {
  const steps = jobNamed('postgres').steps;
  const first = steps.findIndex((step) => step.name === LAN_TESTS);
  expect(steps.slice(first + 1).map((step) => [step.name, step.run?.split('\n')[0], step.env, step.if])).toEqual([
    [REMOVE_SHARED, 'yarn ci:postgres stop', undefined, undefined],
    [START, 'yarn ci:postgres start', undefined, undefined],
    [SUMMARY, 'set -eu', undefined, undefined],
    [ROLE_TESTS, 'yarn ci:postgres-tests roles', undefined, undefined],
    [STOP, 'yarn ci:postgres stop', undefined, CLEANUP],
  ]);
});

// The flags are set by the runner script for each run (lib/postgres-tests-cli.ts), so that no workflow can turn the role
// tests on against the shared server.
test('no workflow sets a flag of the test runs, and none names a fixed database port', () => {
  const code = workflows.flatMap(({ text }) => text.split('\n')).filter((line) => !line.trimStart().startsWith('#'));
  for (const flag of ['REQUIRE_REAL_POSTGRES', 'CLA_ROLE_TESTS', 'CLA_PG_PER_WORKER', 'CLA_TEST_CI_DATABASES']) {
    expect(
      code.filter((line) => line.includes(flag)),
      flag,
    ).toEqual([]);
  }
  expect(code.filter((line) => /\b5432\b/.test(line))).toEqual([]);
});

test('postgres and e2e start a superuser container, the three real-server jobs the stand-in of the shared server', () => {
  const starters = (command: string) =>
    jobs.filter(({ job }) => job.steps.some((step) => step.run === command)).map(({ id }) => id);
  expect(starters('yarn ci:postgres start')).toEqual(['postgres', 'e2e']);
  expect(starters('yarn ci:postgres start-shared')).toEqual(['postgres', 'postgres-parity', 'server-soak']);
});

test.each(LAN_JOBS)('%s ends long before the sweep of a later job may drop its databases', (id) => {
  const minutes = z.number().parse(jobNamed(id)['timeout-minutes']);
  expect(minutes * 60).toBeLessThan(STALE_AFTER_SECONDS);
});

/** Runs the summary step in bash with a stub `docker`, and returns what it printed, what it wrote and the docker call. */
function runSummary(docker: { readonly code: number; readonly stdout: string }) {
  const bin = tempDir();
  const calls = path.join(bin, 'docker-calls');
  const summary = path.join(bin, 'summary.md');
  writeExecutable(
    path.join(bin, 'docker'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\nprintf '%s\\n' '${docker.stdout}'\nexit ${docker.code}\n`,
  );
  const script = jobNamed('postgres').steps.find((step) => step.name === SUMMARY)?.run ?? '';
  const result = spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    cwd: bin,
    env: { PATH: `${bin}:/usr/bin:/bin`, CLA_PG_CONTAINER: 'cla-pg-12-1-ab12cd34', GITHUB_STEP_SUMMARY: summary },
    encoding: 'utf8',
  });
  return {
    code: result.status,
    out: result.stdout,
    summary: readIfThere(summary),
    calls: readIfThere(calls),
  };
}

function readIfThere(file: string): string {
  try {
    return readText(file);
  } catch {
    return '';
  }
}

test('the summary step asks the container of this run for select version() and writes it to the job summary', () => {
  const version = 'PostgreSQL 19.0 (stub) on x86_64-pc-linux-gnu';
  const { code, out, summary, calls } = runSummary({ code: 0, stdout: version });
  expect(code).toBe(0);
  expect(out).toBe(`${version}\n`);
  expect(summary).toBe(`### PostgreSQL server\n\n\`\`\`\n${version}\n\`\`\`\n`);
  expect(calls).toBe(
    'exec cla-pg-12-1-ab12cd34 psql --username postgres --no-psqlrc --tuples-only --no-align --command select version()\n',
  );
});

test('the summary step fails the job, and writes nothing, when the container cannot answer', () => {
  const { code, summary } = runSummary({ code: 1, stdout: '' });
  expect(code).not.toBe(0);
  expect(summary).toBe('');
});

test('the summary step uses the container name from the environment and nothing from the event', () => {
  const step = jobNamed('postgres').steps.find((each) => each.name === SUMMARY);
  expect(step?.run).toContain('"$CLA_PG_CONTAINER"');
  expect(step?.run).not.toContain('${{');
  expect(step?.shell).toBe('bash');
});
