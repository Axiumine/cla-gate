// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { tempDir } from '../code-caps/test-support.ts';
import { withoutLanSecret } from '../semgrep-rules/test-support.ts';
import { STALE_AFTER_SECONDS } from './lib/ci-database.ts';
import { expression, findOnPath, readText, writeExecutable } from './lib/test-support.ts';

// The real-Postgres jobs: `postgres` of .github/workflows/integration.yml (the required check of `testing`), and
// `postgres-parity` and `server-soak` of candidate.yml. They use the shared LAN server with the one secret of the shared
// runners, so where that secret goes is pinned here, line by line. What each run does is pinned in
// lib/postgres-tests-cli.test.ts.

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

const SECRET = expression('secrets.CI_DATABASE_URL');
const PREPARE = 'Prepare the LAN PostgreSQL server (mask, version, leftovers)';
const LAN_TESTS = 'Real-Postgres tests on the LAN server';
const PARITY_TESTS = 'Server tests on the LAN server, one database per worker';
const START = 'Start PostgreSQL 18 (random free loopback port)';
const SUMMARY = 'Record the server version in the job summary';
const ROLE_TESTS = 'Role tests against the container';
const STOP = 'Remove the PostgreSQL container';
const CONTROL = 'Positive control (the soak must fail on a leak, pass without one and report an error)';
const SOAK = 'Server memory soak on the LAN server, with pg-boss';
// Each job, its workflow, its stage branch and the steps that follow the install.
const LAN_JOBS = [
  ['postgres', 'integration.yml', 'refs/heads/dev', [PREPARE, LAN_TESTS]],
  ['postgres-parity', 'candidate.yml', 'refs/heads/testing', [PREPARE, PARITY_TESTS]],
  ['server-soak', 'candidate.yml', 'refs/heads/testing', [CONTROL, PREPARE, SOAK]],
] as const;

test('only the jobs of the LAN server use the environment ci-postgres, and no other job has an environment', () => {
  const withEnvironment = jobs.filter(({ job }) => job['environment'] !== undefined);
  expect(withEnvironment.map(({ file, id, job }) => [id, file, job['environment']])).toEqual(
    LAN_JOBS.map(([id, file]) => [id, file, 'ci-postgres']),
  );
});

test('each secret of the LAN server is in the env of one step: never in a job, a workflow, a command or an action', () => {
  const uses = workflows.flatMap(({ file, text }) =>
    text.split('\n').flatMap((line) => (line.includes('CI_DATABASE_URL }}') ? [[file, line.trim()]] : [])),
  );
  const pair = [`CI_DATABASE_URL: ${SECRET}`, `DATABASE_URL: ${SECRET}`];
  expect(uses).toEqual(LAN_JOBS.flatMap(([, file]) => pair.map((line) => [file, line])));
  const holders = jobs.flatMap(({ id, job }) =>
    job.steps.filter((step) => JSON.stringify(step).includes('secrets.CI_DATABASE_URL')).map((step) => [id, step]),
  );
  expect(holders).toEqual([
    ['postgres', { name: PREPARE, run: 'yarn ci:postgres lan', env: { CI_DATABASE_URL: SECRET } }],
    ['postgres', { name: LAN_TESTS, run: 'yarn ci:postgres-tests lan', env: { DATABASE_URL: SECRET } }],
    ['postgres-parity', { name: PREPARE, run: 'yarn ci:postgres lan', env: { CI_DATABASE_URL: SECRET } }],
    ['postgres-parity', { name: PARITY_TESTS, run: 'yarn ci:postgres-tests parity', env: { DATABASE_URL: SECRET } }],
    ['server-soak', { name: PREPARE, run: 'yarn ci:postgres lan', env: { CI_DATABASE_URL: SECRET } }],
    // `exec` and no Yarn: the signals of a cancelled job reach the soak, which drops its database on them.
    ['server-soak', { name: SOAK, run: 'exec node scripts/ci/postgres-tests.ts soak', env: { DATABASE_URL: SECRET } }],
  ]);
  for (const [id] of LAN_JOBS) {
    expect(jobNamed(id)['env'], id).toBeUndefined();
  }
});

// The other tests of the repository scan the shared runners' text for secrets after this cut: it must not cut more.
test('the secret scan forgives those two lines in those jobs and nothing else', () => {
  const lines = `          CI_DATABASE_URL: ${SECRET}\n          DATABASE_URL: ${SECRET}\n`;
  const job = (id: string, body: string) => `jobs:\n  ${id}:\n    env:\n${body}  next:\n    x: 1\n`;
  for (const [id] of LAN_JOBS) {
    expect(withoutLanSecret(job(id, lines))).toBe(job(id, ''));
    const others = [
      `          OTHER: ${SECRET}\n`,
      `          DATABASE_URL: ${expression('secrets.OTHER')}\n`,
      `      DATABASE_URL: ${SECRET}\n`,
      `          DATABASE_URL: ${SECRET} x\n`,
    ];
    for (const other of others) {
      expect(withoutLanSecret(job(id, other))).toBe(job(id, other));
    }
  }
  for (const id of ['e2e', 'postgres2', 'postgres-other', 'server-soak2']) {
    expect(withoutLanSecret(job(id, lines))).toBe(job(id, lines));
  }
});

test.each(LAN_JOBS)(
  '%s runs on the shared self-hosted runner of the LAN, on its stage branch, and cannot be skipped',
  (id, file, ref) => {
    const job = jobNamed(id);
    expect(job['name']).toBe(id);
    expect(job['runs-on']).toEqual(['self-hosted', 'Linux', 'X64', 'cla-ci']);
    expect(job['needs']).toBeUndefined();
    expect(job['if']).toBeUndefined();
    expect(job['strategy']).toBeUndefined();
    expect(job['continue-on-error']).toBeUndefined();
    expect(job['permissions']).toBeUndefined();
    expect(job.steps.filter((step) => step['continue-on-error'] !== undefined)).toEqual([]);
    expect(job.steps.find((step) => step.name === 'Require the stage branch')?.env).toEqual({ STAGE_REF: ref });
    expect(jobs.filter((each) => each.id === id).map((each) => each.file)).toEqual([file]);
  },
);

// The install scripts and everything before them never see the secret, and the stage guard comes first.
test.each(LAN_JOBS)('%s prepares the server after the install and before what uses it', (id, _file, _ref, after) => {
  const names = jobNamed(id).steps.map((step) => step.name);
  const install = names.indexOf('Install dependencies');
  expect(install).toBeGreaterThan(names.indexOf('Require the stage branch'));
  expect(names.slice(install + 1, install + 1 + after.length)).toEqual(after);
});

test('server-soak proves that the soak can fail before it runs it, without the secret, and ends with it', () => {
  const steps = jobNamed('server-soak').steps;
  expect(steps.find((step) => step.name === CONTROL)).toEqual({ name: CONTROL, run: 'yarn soak:control' });
  expect(steps.at(-1)?.name).toBe(SOAK);
  expect(steps.filter((step) => step.if !== undefined)).toEqual([]);
});

// `postgres-parity` is a required check of `main`: a step with a condition could be left out and the job would still be green.
// That it fails without the secret is pinned in lib/postgres-tests-cli.test.ts, and on another ref in ci-stages.test.ts.
test('no step of postgres-parity has a condition, so it cannot be green without running its tests', () => {
  expect(jobNamed('postgres-parity').steps.filter((step) => step.if !== undefined)).toEqual([]);
});

test('postgres runs the LAN files first, then the role files in a container of its own, which it always removes', () => {
  const steps = jobNamed('postgres').steps;
  const first = steps.findIndex((step) => step.name === LAN_TESTS);
  expect(steps.slice(first + 1).map((step) => [step.name, step.run?.split('\n')[0], step.env, step.if])).toEqual([
    [START, 'yarn ci:postgres start', undefined, undefined],
    [SUMMARY, 'set -eu', undefined, undefined],
    [ROLE_TESTS, 'yarn ci:postgres-tests roles', undefined, undefined],
    [STOP, 'yarn ci:postgres stop', undefined, expression("always() && env.CLA_PG_CONTAINER != ''")],
  ]);
  expect(jobNamed('postgres-parity').steps.at(-1)?.name).toBe(PARITY_TESTS);
  expect(jobNamed('postgres-parity').steps.filter((step) => step.run?.includes('ci:postgres start'))).toEqual([]);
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

test('the database of every other job comes from a container: only postgres and e2e start one', () => {
  const starters = jobs
    .filter(({ job }) => job.steps.some((step) => step.run === 'yarn ci:postgres start'))
    .map(({ id }) => id);
  expect(starters).toEqual(['postgres', 'e2e']);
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
  const version = 'PostgreSQL 18.6 (stub) on x86_64-pc-linux-gnu';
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
