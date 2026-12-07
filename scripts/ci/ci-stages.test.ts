// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { requiredChecksProblems, requiredJobNames } from '../ci-contract/required.ts';
import { compareNames } from '../code-caps/types.ts';
import { ciJob, ROOT, repoText } from '../semgrep-rules/test-support.ts';
import { yamlOf } from '../trivy-gate/test-support.ts';
import { expression, findOnPath } from './lib/test-support.ts';

// Where each check runs (CONTRIBUTING.md, "Branches"; docs/decisions.md). Each stage is a workflow file with its own `on:`,
// not a condition on a job, so a check runs because a commit moved to the branch that owns it, and only there. The commit
// then travels: `testing` and `main` require the checks that ran on it at the stage before.

const WORKFLOWS = '.github/workflows';
const file = (name: string) => `${WORKFLOWS}/${name}`;
// eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed directory of this repository
const FILES = fs.readdirSync(path.join(ROOT, WORKFLOWS)).toSorted(compareNames);

const workflowSchema = z.object({
  on: z.record(z.string(), z.unknown()),
  jobs: z.record(z.string(), z.unknown()),
});
const workflow = (name: string) => workflowSchema.parse(yamlOf(file(name)));

test('the workflows are the three stages, the mutation gate, CodeQL and Scorecard', () => {
  expect(FILES).toEqual(['candidate.yml', 'ci.yml', 'codeql.yml', 'integration.yml', 'mutation.yml', 'scorecard.yml']);
});

/** The events of a workflow, with the filter of each one and without the inputs of a manual run. */
function triggers(name: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(workflow(name).on).map(([event, filter]) => [event, event === 'workflow_dispatch' ? null : filter]),
  );
}

test.each([
  ['ci.yml', { pull_request: null, workflow_dispatch: null }],
  ['integration.yml', { push: { branches: ['dev'] }, workflow_dispatch: null }],
  ['candidate.yml', { push: { branches: ['testing'] }, workflow_dispatch: null }],
  // In no stage until it is faster: a release tag or a person starts it.
  ['mutation.yml', { push: { tags: ['v*'] }, workflow_dispatch: null }],
  // The one workflow that runs again on a commit it has judged: the push runs give code scanning its baseline of dev and
  // of the default branch.
  ['codeql.yml', { pull_request: null, push: { branches: ['dev', 'main'] }, workflow_dispatch: null }],
  ['scorecard.yml', { push: { branches: ['main'] }, branch_protection_rule: null }],
])('%s is started by exactly these events', (name, events) => {
  expect(triggers(name)).toEqual(events);
});

test('no workflow runs on a schedule: a check runs because a commit moved or got a release tag', () => {
  for (const name of FILES) {
    expect(Object.keys(workflow(name).on), name).not.toContain('schedule');
    expect(repoText(file(name)), name).not.toMatch(/^ *(?:- cron|tags-ignore):/m);
  }
});

test('a v* tag starts the mutation gate and nothing else (the maintainer, 2026-12-07)', () => {
  expect(FILES.filter((name) => /^ *tags:/m.test(repoText(file(name))))).toEqual(['mutation.yml']);
});

test('of the CI workflows only CodeQL runs on a push to main: nothing a branch has judged is run again', () => {
  const names = z.array(z.string()).optional();
  const push = z.object({ branches: names, tags: names }).nullable().optional();
  // A push filter with tags and no branches starts for no branch; one with neither starts for every branch.
  const onMain = FILES.filter((name) => {
    const filter = push.parse(workflow(name).on['push']);
    return filter !== undefined && (filter?.branches?.includes('main') ?? filter?.tags === undefined);
  });
  expect(onMain).toEqual(['codeql.yml', 'scorecard.yml']);
});

test.each([
  ['ci.yml', ['static', 'coverage-shard', 'coverage']],
  ['integration.yml', ['postgres-shard', 'postgres', 'e2e', 'caddy', 'container']],
  ['candidate.yml', ['semgrep', 'trivy', 'leaks', 'qodana']],
  ['mutation.yml', ['mutation']],
])('the jobs of %s are the ones of its stage', (name, jobs) => {
  expect(Object.keys(workflow(name).jobs)).toEqual(jobs);
});

/** What each branch requires, and the workflows whose runs report those checks on the commit before it gets there. */
const REQUIRED = [
  { branch: 'dev', checks: ['static', 'coverage', 'codeql'], from: ['ci.yml', 'codeql.yml'] },
  { branch: 'testing', checks: ['postgres', 'e2e'], from: ['integration.yml'] },
  { branch: 'main', checks: ['semgrep', 'trivy', 'qodana', 'leaks'], from: ['candidate.yml'] },
];

test.each(REQUIRED)('every check that $branch requires is a job of its stage that cannot be skipped', (stage) => {
  const workflows = stage.from.map((name) => ({ file: file(name), text: repoText(file(name)) }));
  expect(requiredChecksProblems(workflows, stage.checks)).toEqual([]);
});

test('CLAUDE.md lists exactly those required checks, and no name is required twice', () => {
  const all = REQUIRED.flatMap((stage) => stage.checks);
  expect(new Set(all).size).toBe(all.length);
  expect(requiredJobNames(repoText('CLAUDE.md'))).toEqual(all);
});

test('mutation is required of no branch until a full run takes 8 hours or less (the maintainer, 2026-12-07)', () => {
  expect(requiredJobNames(repoText('CLAUDE.md'))).not.toContain('mutation');
});

// --------------------------------------------------------------------------- the stable name of the postgres shards

const closing = ciJob('postgres');
const CLOSING_STEP = 'Require every shard to have passed';

test('postgres closes the shard matrix: it runs always(), on GitHub-hosted ubuntu-24.04, and reads their result', () => {
  expect(closing.name).toBe('postgres');
  expect(closing.needs).toBe('postgres-shard');
  expect(closing.if).toBe(expression('always()'));
  expect(closing['runs-on']).toBe('ubuntu-24.04');
  expect(closing['timeout-minutes']).toBe(5);
  expect(closing.permissions).toBeUndefined();
  expect(closing.steps.map((each) => each.name)).toEqual([CLOSING_STEP]);
  expect(closing.steps[0]?.if).toBeUndefined();
  expect(closing.steps[0]?.['continue-on-error']).toBeUndefined();
  expect(closing.steps[0]?.env).toEqual({ SHARDS_RESULT: expression('needs.postgres-shard.result') });
  expect(closing.steps[0]?.run).not.toContain('${{');
});

/** Runs the closing step in bash the way the runner does, with exactly the variables given. */
function closingStep(variables: Readonly<Record<string, string>>) {
  const script = closing.steps[0]?.run ?? '';
  const result = spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    env: { PATH: path.dirname(findOnPath('bash')), ...variables },
    encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout };
}

test('every postgres shard passed: the check is green and says so', () => {
  expect(closingStep({ SHARDS_RESULT: 'success' })).toEqual({ status: 0, out: 'every PostgreSQL shard passed\n' });
});

test.each(['failure', 'cancelled', 'skipped', '', 'Success', 'success '])(
  'postgres shards that ended as %j make the check red and name the result',
  (result) => {
    const run = closingStep({ SHARDS_RESULT: result });
    expect(run.status).toBe(1);
    expect(run.out).toBe(
      `::error title=PostgreSQL::the postgres shards ended as '${result}', not 'success', so the check fails\n`,
    );
  },
);

test('an unset result is red, not an "unbound variable" of set -u', () => {
  const run = closingStep({});
  expect(run.status).toBe(1);
  expect(run.out).toContain('::error title=PostgreSQL::');
});

// --------------------------------------------------------------------------- a stage runs on its own branch only
// `workflow_dispatch` can start a stage on any branch, and a check counts for its commit wherever it ran. So a job of a
// stage fails there before anything of the commit runs. A step and not an `if` on the job: a skipped job counts as passed.

const GUARD = 'Require the stage branch';
const STAGE_BRANCHES = [
  ['integration.yml', 'refs/heads/dev'],
  ['candidate.yml', 'refs/heads/testing'],
] as const;

/** The jobs of a stage that check out the commit: all but the closing job of the shards, which fails when they do. */
const guarded = (name: string) =>
  Object.keys(workflow(name).jobs)
    .filter((id) => id !== 'postgres')
    .map((id) => ({ id, job: ciJob(id) }));

test.each(STAGE_BRANCHES)('every job of %s fails right after the checkout unless the ref is %s', (name, ref) => {
  const scripts = new Set<string>();
  expect(guarded(name)).toHaveLength(4);
  for (const { id, job } of guarded(name)) {
    const names = job.steps.map((each) => each.name);
    const at = names.indexOf(GUARD);
    expect(at, id).toBe(names.indexOf('Check out the repository') + 1);
    expect(job.if, id).toBeUndefined();
    expect(job['continue-on-error'], id).toBeUndefined();
    const step = job.steps.at(at);
    expect(step?.if, id).toBeUndefined();
    expect(step?.['continue-on-error'], id).toBeUndefined();
    expect(step?.env, id).toEqual({ STAGE_REF: ref });
    expect(step?.run, id).not.toContain('${{');
    scripts.add(step?.run ?? '');
  }
  expect(scripts.size).toBe(1);
});

/** Runs the guard of the first job of a stage in bash, with exactly the variables given and the stage's own STAGE_REF. */
function guardStep(name: string, variables: Readonly<Record<string, string>>) {
  const step = guarded(name)[0]?.job.steps.find((each) => each.name === GUARD);
  const env = z.object({ STAGE_REF: z.string() }).parse(step?.env);
  const result = spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step?.run ?? ''], {
    env: { PATH: path.dirname(findOnPath('bash')), ...env, ...variables },
    encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout };
}

test.each(STAGE_BRANCHES)('the guard of %s lets %s through, silently', (name, ref) => {
  expect(guardStep(name, { GITHUB_REF: ref })).toEqual({ status: 0, out: '' });
});

test.each(
  STAGE_BRANCHES.flatMap(([name, ref]) =>
    [
      'refs/heads/main',
      'refs/heads/feature',
      `${ref}2`,
      `${ref}/x`,
      ref.replace('refs/heads/', 'refs/tags/'),
      'refs/pull/1/merge',
      ...STAGE_BRANCHES.map(([, other]) => other).filter((other) => other !== ref),
      '',
    ].map((other) => [name, other] as const),
  ),
)('the guard of %s is red for the ref %j and names it', (name, ref) => {
  const run = guardStep(name, { GITHUB_REF: ref });
  expect(run.status).toBe(1);
  expect(run.out).toContain('::error title=Stage branch::');
  expect(run.out).toContain(`not for '${ref}'`);
});

test.each(STAGE_BRANCHES)('the guard of %s is red when the runner gives no ref at all', (name) => {
  expect(guardStep(name, {}).status).toBe(1);
});

// --------------------------------------------------------------------------- the maintainer commands

const contexts = z.object({ strict: z.boolean(), contexts: z.array(z.string()) });
// PATCH writes the checks alone, PUT the whole protection of a branch.
const protection = z.union([
  contexts,
  z.object({ required_status_checks: contexts }).transform((all) => all.required_status_checks),
]);

/** What the commands of CONTRIBUTING.md write for each branch: the body of each `gh api` call on its protection. */
function maintainerCommands() {
  const parts = repoText('CONTRIBUTING.md').split("--input - <<'JSON'\n");
  return parts.slice(1).flatMap((body, index) => {
    const before = parts.at(index) ?? '';
    const command = before.slice(before.lastIndexOf('\n') + 1);
    const branch = /branches\/(\w+)\/protection/.exec(command)?.[1];
    const json: unknown = branch === undefined ? undefined : JSON.parse(body.slice(0, body.indexOf('JSON')));
    return branch === undefined ? [] : [{ branch, ...protection.parse(json) }];
  });
}

// Nothing runs `static` or `coverage` again after a merge, and a squash or rebase merge gives dev a new commit. Only a
// strict `dev` (the pull request is up to date with it) makes that commit's tree the one the checks judged.
test('the maintainer commands require exactly the checks of each branch, and a pull request up to date with dev', () => {
  expect(maintainerCommands()).toEqual(
    REQUIRED.map((stage) => ({ branch: stage.branch, strict: stage.branch === 'dev', contexts: stage.checks })),
  );
});
