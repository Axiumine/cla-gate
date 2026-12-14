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
import { findOnPath } from './lib/test-support.ts';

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

test('the workflows are the three stages, the mutation gate, CodeQL, Scorecard and the source check of a promotion', () => {
  expect(FILES).toEqual([
    'candidate.yml',
    'ci.yml',
    'codeql.yml',
    'integration.yml',
    'mutation.yml',
    'promotion-source.yml',
    'scorecard.yml',
  ]);
});

/** The events of a workflow, with the filter of each one and without the inputs of a manual run. */
function triggers(name: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(workflow(name).on).map(([event, filter]) => [event, event === 'workflow_dispatch' ? null : filter]),
  );
}

test.each([
  // Pull requests into dev only: a promotion pull request carries code that already passed them, and its head commit holds the
  // checks of its stage.
  ['ci.yml', { pull_request: { branches: ['dev'] }, workflow_dispatch: null }],
  ['integration.yml', { push: { branches: ['dev'] }, workflow_dispatch: null }],
  ['candidate.yml', { push: { branches: ['testing'] }, workflow_dispatch: null }],
  // In no stage until it is faster: a release tag or a person starts it.
  ['mutation.yml', { push: { tags: ['v*'] }, workflow_dispatch: null }],
  // The one workflow that runs again on a commit it has judged: the push runs give code scanning its baseline of dev, of
  // testing (a promotion pull request is compared with the branch it goes into) and of the default branch.
  ['codeql.yml', { pull_request: null, push: { branches: ['dev', 'testing', 'main'] }, workflow_dispatch: null }],
  ['scorecard.yml', { push: { branches: ['main'] }, branch_protection_rule: null }],
  // Only the pull requests that promote: `edited` judges again a pull request whose base is changed.
  [
    'promotion-source.yml',
    { pull_request: { branches: ['testing', 'main'], types: ['opened', 'synchronize', 'reopened', 'edited'] } },
  ],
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
  ['integration.yml', ['postgres', 'e2e', 'caddy', 'container']],
  ['candidate.yml', ['semgrep', 'trivy', 'leaks', 'postgres-parity', 'server-soak', 'qodana']],
  ['mutation.yml', ['mutation']],
  ['promotion-source.yml', ['promotion-source']],
])('the jobs of %s are the ones of its stage', (name, jobs) => {
  expect(Object.keys(workflow(name).jobs)).toEqual(jobs);
});

/** What each branch requires, and the workflows whose runs report those checks on the commit before it gets there. */
const REQUIRED = [
  { branch: 'dev', checks: ['static', 'coverage', 'codeql'], from: ['ci.yml', 'codeql.yml'] },
  { branch: 'testing', checks: ['postgres', 'e2e'], from: ['integration.yml'] },
  { branch: 'main', checks: ['semgrep', 'trivy', 'qodana', 'leaks', 'postgres-parity'], from: ['candidate.yml'] },
];

// The source check of a promotion is no stage: it judges the pull request itself, and both promotion targets require it.
const PROMOTION_CHECK = 'promotion-source';
const PROTECTED = REQUIRED.map((stage) =>
  stage.branch === 'dev'
    ? stage
    : { ...stage, checks: [...stage.checks, PROMOTION_CHECK], from: [...stage.from, `${PROMOTION_CHECK}.yml`] },
);

test.each(PROTECTED)('every check that $branch requires is a job of its stage that cannot be skipped', (stage) => {
  const workflows = stage.from.map((name) => ({ file: file(name), text: repoText(file(name)) }));
  expect(requiredChecksProblems(workflows, stage.checks)).toEqual([]);
});

test('CLAUDE.md lists exactly those required checks, and no name is required twice', () => {
  const all = REQUIRED.flatMap((stage) => stage.checks);
  expect(new Set(all).size).toBe(all.length);
  expect(requiredJobNames(repoText('CLAUDE.md'))).toEqual([...all, PROMOTION_CHECK]);
});

// `postgres-parity` is required of `main` by the maintainer's decision of 2026-12-07, before it has proved stable.
test.each(['server-soak', 'container', 'caddy'])('%s is required of no branch', (job) => {
  expect(requiredJobNames(repoText('CLAUDE.md'))).not.toContain(job);
});

test('mutation is required of no branch until a full run takes 8 hours or less (the maintainer, 2026-12-07)', () => {
  expect(requiredJobNames(repoText('CLAUDE.md'))).not.toContain('mutation');
});

// --------------------------------------------------------------------------- a stage runs on its own branch only
// `workflow_dispatch` can start a stage on any branch, and a check counts for its commit wherever it ran. So a job of a
// stage fails there before anything of the commit runs. A step and not an `if` on the job: a skipped job counts as passed.

const GUARD = 'Require the stage branch';
const STAGE_BRANCHES = [
  ['integration.yml', 'refs/heads/dev'],
  ['candidate.yml', 'refs/heads/testing'],
] as const;
const JOB_COUNTS = new Map([
  ['integration.yml', 4],
  ['candidate.yml', 6],
]);

/** The jobs of a stage: each one checks out the commit. */
const guarded = (name: string) => Object.keys(workflow(name).jobs).map((id) => ({ id, job: ciJob(id) }));

test.each(STAGE_BRANCHES)('every job of %s fails right after the checkout unless the ref is %s', (name, ref) => {
  const scripts = new Set<string>();
  expect(guarded(name)).toHaveLength(JOB_COUNTS.get(name) ?? 0);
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

const rule = z.object({ type: z.string(), parameters: z.record(z.string(), z.unknown()).optional() });
const ruleset = z.object({
  name: z.string(),
  target: z.literal('branch'),
  enforcement: z.literal('active'),
  bypass_actors: z.array(z.unknown()),
  conditions: z.object({ ref_name: z.object({ include: z.array(z.string()), exclude: z.array(z.string()) }) }),
  rules: z.array(rule),
});
const pullRequest = z.object({
  allowed_merge_methods: z.array(z.string()),
  required_approving_review_count: z.number(),
  required_review_thread_resolution: z.boolean(),
});
const statusChecks = z.object({
  strict_required_status_checks_policy: z.boolean(),
  required_status_checks: z.array(z.object({ context: z.string(), integration_id: z.number() })),
});
/** The app id of GitHub Actions: a required check that only Actions may report. */
const ACTIONS = 15_368;

/** The body of each `gh api -X POST …/rulesets` of CONTRIBUTING.md that requires status checks. */
function maintainerRulesets() {
  return repoText('CONTRIBUTING.md')
    .split("gh api -X POST repos/Axiumine/cla-gate/rulesets --input - <<'JSON'\n")
    .slice(1)
    .map((body): unknown => JSON.parse(body.slice(0, body.indexOf('JSON'))))
    .filter((json) =>
      z
        .object({ rules: z.array(rule) })
        .parse(json)
        .rules.some((one) => one.type === 'required_status_checks'),
    )
    .map((json) => ruleset.parse(json));
}

const parametersOf = (each: z.infer<typeof ruleset>, type: string) =>
  each.rules.find((one) => one.type === type)?.parameters;

// Nothing runs `static` or `coverage` again after a merge, and a squash or rebase merge gives dev a new commit. Only a
// strict `dev` (the pull request is up to date with it) makes that commit's tree the one the checks judged. A promotion is a
// merge commit, so `testing` and `main` allow nothing else and must not require a linear history.
test('the maintainer commands write one ruleset per branch, with the checks and the merge method of that branch', () => {
  const written = maintainerRulesets().map((each) => {
    const reviews = pullRequest.parse(parametersOf(each, 'pull_request'));
    const checks = statusChecks.parse(parametersOf(each, 'required_status_checks'));
    return {
      name: each.name,
      refs: each.conditions.ref_name,
      bypass: each.bypass_actors,
      rules: each.rules.map((one) => one.type),
      merge: reviews.allowed_merge_methods,
      approvals: reviews.required_approving_review_count,
      resolved: reviews.required_review_thread_resolution,
      strict: checks.strict_required_status_checks_policy,
      checks: checks.required_status_checks,
    };
  });
  expect(written).toEqual(
    PROTECTED.map(({ branch, checks }) => ({
      name: branch,
      refs: { include: [`refs/heads/${branch}`], exclude: [] },
      bypass: [],
      rules: [
        'deletion',
        'non_fast_forward',
        ...(branch === 'dev' ? ['required_linear_history'] : []),
        'pull_request',
        'required_status_checks',
      ],
      merge: branch === 'dev' ? ['squash', 'rebase'] : ['merge'],
      approvals: 0,
      resolved: true,
      strict: branch === 'dev',
      checks: checks.map((context) => ({ context, integration_id: ACTIONS })),
    })),
  );
});
