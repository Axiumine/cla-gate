// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import path from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { CI_WORKFLOWS } from '../semgrep-rules/test-support.ts';
import { expression, readText } from './lib/test-support.ts';
import { checkWorkflow } from './lib/workflow-guard.ts';

// Pins what docs/ci-runners.md promises about the CI workflows (.github/workflows/ci.yml, integration.yml, candidate.yml
// and mutation.yml, the four that release.yml calls), beyond what the runner guard checks. Which job is in which workflow, and
// the order in which release.yml runs them, is pinned in ci-stages.test.ts.

const ROOT = path.resolve(import.meta.dirname, '../..');

const stepSchema = z.object({
  name: z.string(),
  uses: z.string().optional(),
  run: z.string().optional(),
  if: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});
// The two runners the guard allows (docs/ci-runners.md). The break-glass edit changes the first into the second.
const HOSTED = 'ubuntu-24.04';
const SELF_HOSTED_LINES = /runs-on: \[self-hosted, Linux, X64(?:, lan)?\]/g;
// The jobs that need the LAN PostgreSQL server: only the runners labelled `lan` reach it.
const LAN_JOBS = ['postgres', 'postgres-parity', 'server-soak'];
const runnerSchema = z.union([
  z.literal(HOSTED),
  z.tuple([z.literal('self-hosted'), z.literal('Linux'), z.literal('X64')]),
  z.tuple([z.literal('self-hosted'), z.literal('Linux'), z.literal('X64'), z.literal('lan')]),
]);
const jobSchema = z.object({
  name: z.string(),
  'runs-on': runnerSchema,
  'timeout-minutes': z.number(),
  steps: z.array(stepSchema),
  services: z.unknown().optional(),
});
const workflowSchema = z.object({ jobs: z.record(z.string(), jobSchema) });

function readYaml(file: string): unknown {
  const parsed: unknown = parse(readText(path.join(ROOT, file)));
  return parsed;
}

// `mutation` is a matrix job (E20-S04): each shard's job may take 300 minutes, the one cap above 60 that the runner
// guard allows (scripts/ci/lib/runner-rules.ts, R4, named by file and job). Every shard repeats Stryker's initial run of the
// whole server suite: 7003 tests took 12 minutes 37 seconds on a development machine on 2026-11-03 and more than the 20
// minutes it was given on a shared runner, and the biggest shard (15 338 tests) is 240 minutes at the slowest rate the shared
// runners showed in the nightly run of 2026-11-23, before the mutants; see the comment on the job in mutation.yml,
// stryker.config.mjs and docs/quality-gates.md (Testing, Stryker), which have the arithmetic and the measurements.
// `coverage-shard` is a matrix of four legs that each run a quarter of the suite (`vitest run --shard=i/4`): the whole suite
// (26 000 tests) did not fit the 45 minutes of `coverage` on the slowest shared runner (2026-11-06), which is about four times
// slower than the fastest, and a job cannot be given more than 60. A leg is meant to take 15 to 20 and has 40. `coverage`
// only merges the four reports (a checkout, an install and about a minute) and has 15.
// `postgres` runs the real-Postgres files only (about 5 minutes, unmeasured on the runner) and has 30; `postgres-parity` runs
// the rest of the server project on the LAN server (11 min 23 s in run 47944744399, 2026-12-08) and has 60.
// `leaks` runs memlab on four screen scenarios (E18-S12), 5 to 10 minutes each on a loaded development machine on 2026-11-06,
// next to the canary and the positive control, so it gets the 60 minutes the guard allows.
const LONG_JOBS = new Map([
  ['mutation', 300],
  ['postgres', 30],
  ['postgres-parity', 60],
  ['coverage-shard', 40],
  ['coverage', 15],
  ['leaks', 60],
  ['qodana', 30],
]);
// The one job on a GitHub-hosted machine: `qodana` holds a secret that stays off the shared runners (E20-S08,
// scripts/qodana-gate).
const GITHUB_HOSTED_JOBS = ['qodana'];

const stages = CI_WORKFLOWS.map((file) => ({
  file,
  text: readText(path.join(ROOT, file)),
  jobs: Object.entries(workflowSchema.parse(readYaml(file)).jobs),
}));
const jobs = new Map(stages.flatMap((stage) => stage.jobs));
const sharedJobs = () => [...jobs.entries()].filter(([id]) => !GITHUB_HOSTED_JOBS.includes(id));
const allSteps = [...jobs.values()].flatMap((job) => job.steps);

function jobNamed(id: string) {
  const job = jobs.get(id);
  if (job === undefined) {
    throw new Error(`no CI workflow has a job ${id}`);
  }
  return job;
}

test('the job ids are unique across the CI workflows, and every job has its exact name', () => {
  expect(jobs.size).toBe(stages.reduce((sum, stage) => sum + stage.jobs.length, 0));
  expect([...jobs.entries()].map(([id, job]) => [id, job.name])).toEqual([
    ['static', 'static'],
    ['coverage-shard', `coverage shard (${expression('matrix.index')}/4)`],
    ['coverage', 'coverage'],
    ['postgres', 'postgres'],
    ['e2e', 'e2e'],
    ['caddy', 'caddy'],
    ['container', 'container'],
    ['semgrep', 'semgrep'],
    ['trivy', 'trivy'],
    ['leaks', 'leaks'],
    ['postgres-parity', 'postgres-parity'],
    ['server-soak', 'server-soak'],
    ['qodana', 'qodana'],
    ['mutation', `mutation (${expression('matrix.shard')})`],
  ]);
});

test('every job but qodana runs on the shared self-hosted runners, the LAN ones on `lan`, qodana on ubuntu-24.04, and each has a timeout', () => {
  for (const [id, job] of sharedJobs()) {
    const lan = LAN_JOBS.includes(id) ? ['lan'] : [];
    expect(job['runs-on'], id).toEqual(['self-hosted', 'Linux', 'X64', ...lan]);
  }
  expect(GITHUB_HOSTED_JOBS.map((id) => jobNamed(id)['runs-on'])).toEqual([HOSTED]);
  for (const [id, job] of [...jobs.entries()]) {
    expect(job['timeout-minutes']).toBeGreaterThan(0);
    // The mutation shards (E20-S04), the leak scenarios (E20-S07, three browser runs and a download) and Qodana (E20-S08, a
    // 1 GiB linter image) are the long jobs; the guard caps every job at 60, the mutation job at 300 (R4).
    expect(job['timeout-minutes']).toBeLessThanOrEqual(LONG_JOBS.get(id) ?? 20);
  }
});

test('the break-glass edit (every runs-on becomes ubuntu-24.04) still passes the pins and the runner guard', () => {
  // Idempotent on purpose: after the break-glass edit itself, the files already say ubuntu-24.04 and this test must still pass.
  for (const stage of stages) {
    const hosted = stage.text.replaceAll(SELF_HOSTED_LINES, `runs-on: ${HOSTED}`);
    const parsed: unknown = parse(hosted);
    const runners = Object.values(workflowSchema.parse(parsed).jobs).map((job) => job['runs-on']);
    expect(runners, stage.file).toEqual(Array.from({ length: stage.jobs.length }, () => HOSTED));
    expect(checkWorkflow(stage.file, parsed), stage.file).toEqual([]);
  }
});

test('every third-party action is pinned to a full commit SHA, and every checkout drops its credentials', () => {
  const used = allSteps.flatMap((step) => (step.uses === undefined ? [] : [step]));
  expect(used.length).toBeGreaterThan(0);
  for (const step of used) {
    // `owner/repo@sha`, or `owner/repo/path@sha` for an action inside a repository (actions/cache/restore).
    const [action = '', sha = ''] = (step.uses ?? '').split('@');
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(action.split('/').length).toBeGreaterThanOrEqual(2);
    for (const segment of action.split('/')) {
      expect(segment).toMatch(/^[\w.-]+$/);
    }
  }
  const checkouts = used.filter((step) => step.uses?.startsWith('actions/checkout@'));
  expect(checkouts).toHaveLength(jobs.size);
  for (const step of checkouts) {
    expect(step.with).toMatchObject({ 'persist-credentials': false, clean: true });
  }
});

test('the postgres job has no service container and publishes no port by itself', () => {
  const code = stages
    .flatMap((stage) => stage.text.split('\n'))
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  expect(jobNamed('postgres').services).toBeUndefined();
  expect(code).not.toContain('services:');
  expect(code).not.toContain('ports:');
  expect(code).not.toContain('5432');
});

test('every job on the shared runners starts with the preflight and keeps tool state in the runner temp directory', () => {
  // A job on a GitHub-hosted machine, which is thrown away after the run, needs neither: qodana starts with its own gate.
  for (const [, job] of sharedJobs()) {
    expect(job.steps[0]?.name).toBe('Preflight (runner capabilities)');
    expect(job.steps[1]?.name).toBe('Keep tool state in the runner temp directory');
    expect(job.steps[1]?.run).toContain('COREPACK_HOME=$RUNNER_TEMP/corepack');
    expect(job.steps[1]?.run).toContain('YARN_GLOBAL_FOLDER=$RUNNER_TEMP/yarn');
  }
});

test('only the postgres, e2e, caddy and container jobs need, and check for, a Docker daemon', () => {
  const docker = ['postgres', 'e2e', 'caddy', 'container'];
  for (const [id, job] of [...jobs.entries()]) {
    expect(job.steps[0]?.run?.includes('docker info')).toBe(docker.includes(id));
  }
});

test('the static job runs the runner guard, with the same script as the push gate', () => {
  expect(jobNamed('static').steps.map((step) => step.run)).toContain('yarn ci:runners');
  const lefthook = z
    .object({
      gate: z.object({
        jobs: z.array(z.object({ group: z.object({ jobs: z.array(z.object({ run: z.string() })) }).optional() })),
      }),
    })
    .parse(readYaml('lefthook.yml'));
  const hookRuns = lefthook.gate.jobs.flatMap((job) => job.group?.jobs.map((inner) => inner.run) ?? []);
  expect(hookRuns).toContain('yarn ci:runners');
  const manifest = z.object({ scripts: z.record(z.string(), z.string()) }).parse(readYaml('package.json'));
  expect(new Map(Object.entries(manifest.scripts)).get('ci:runners')).toBe('node scripts/ci/check-runners.ts');
});
