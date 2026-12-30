// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { compareNames } from '../code-caps/types.ts';
import { ROOT, repoText } from '../semgrep-rules/test-support.ts';
import { yamlOf } from '../trivy-gate/test-support.ts';
import { expression } from './lib/test-support.ts';

// The release flow (CONTRIBUTING.md, "Releases"; docs/decisions.md). main is the only branch: the git hooks gate every commit and
// every push, no pull request or push of a branch runs the CI workflows, and a pushed tag vX.Y.Z runs release.yml, which calls
// the four checking workflows in order and publishes only when all of them are green. ci.yml, integration.yml, candidate.yml
// and mutation.yml are reusable workflows (workflow_call, and workflow_dispatch for a run by hand): their `on:` holds no push
// and no pull request, so nothing else starts them. scripts/ci-contract.test.ts applies the contract that `publish` cannot run
// around a check; scripts/ci/ci-release.test.ts pins what the jobs of release.yml do.

const WORKFLOWS = '.github/workflows';
const file = (name: string) => `${WORKFLOWS}/${name}`;
// eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed directory of this repository
const FILES = fs.readdirSync(path.join(ROOT, WORKFLOWS)).toSorted(compareNames);

const workflowSchema = z.object({
  on: z.record(z.string(), z.unknown()),
  jobs: z.record(z.string(), z.unknown()),
  concurrency: z.looseObject({ group: z.string() }).optional(),
});
const workflow = (name: string) => workflowSchema.parse(yamlOf(file(name)));

// Built from parts: scripts/docker/no-publication.test.ts fails on the permission to write packages anywhere under scripts/.
const PACKAGES = 'packages';

/** The four workflows that release.yml calls, in the order it runs them: the three checks side by side, then the mutation gate. */
const CALLED = ['ci.yml', 'integration.yml', 'candidate.yml', 'mutation.yml'];

test('the workflows are the release, the four it calls, the pull request gate, CodeQL, PR-Agent and Scorecard', () => {
  expect(FILES).toEqual([
    'candidate.yml',
    'ci.yml',
    'codeql.yml',
    'integration.yml',
    'mutation.yml',
    'pr-agent.yml',
    'pr.yml',
    'release.yml',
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
  // The four called workflows start from release.yml or from a person, and from nothing else: no pull_request, no push.
  ['ci.yml', { workflow_call: null, workflow_dispatch: null }],
  ['integration.yml', { workflow_call: null, workflow_dispatch: null }],
  // The only secrets a called workflow reads, the way to Infisical, handed over by release.yml.
  [
    'candidate.yml',
    {
      workflow_call: { secrets: { INFISICAL_URL: { required: true }, INFISICAL_CA_CERTS: { required: true } } },
      workflow_dispatch: null,
    },
  ],
  ['mutation.yml', { workflow_call: null, workflow_dispatch: null }],
  // The one workflow that starts on a tag, and on nothing else.
  ['release.yml', { push: { tags: ['v*'] } }],
  // The two that run on a branch: code scanning wants the analysis of main as the baseline of a pull request, and Scorecard
  // judges the default branch.
  ['codeql.yml', { pull_request: null, push: { branches: ['main'] }, workflow_dispatch: null }],
  ['scorecard.yml', { push: { branches: ['main'] }, branch_protection_rule: null }],
])('%s is started by exactly these events', (name, events) => {
  expect(triggers(name)).toEqual(events);
});

test.each(CALLED)(
  '%s has no pull_request, no push and no tag trigger: only release.yml or a person starts it',
  (name) => {
    const events = Object.keys(workflow(name).on);
    expect(events).toContain('workflow_call');
    expect(events).not.toContain('pull_request');
    expect(events).not.toContain('push');
    expect(repoText(file(name))).not.toMatch(/^ *(?:branches|tags):/m);
  },
);

test('no workflow runs on a schedule: a check runs because a person pushed a commit or a release tag', () => {
  for (const name of FILES) {
    expect(Object.keys(workflow(name).on), name).not.toContain('schedule');
    expect(repoText(file(name)), name).not.toMatch(/^ *(?:- cron|tags-ignore):/m);
  }
});

test('the pull request gate runs on the CI server, or on a GitHub-hosted runner for a fork', () => {
  const gate = z
    .looseObject({ 'runs-on': z.string() })
    .parse(new Map(Object.entries(workflow('pr.yml').jobs)).get('gate'));
  expect(gate['runs-on']).toBe(expression("github.event.pull_request.head.repo.fork && 'ubuntu-24.04' || 'runner4'"));
});

test('only release.yml starts on a tag, and only codeql.yml, pr-agent.yml and pr.yml on a pull request', () => {
  expect(FILES.filter((name) => /^ *tags:/m.test(repoText(file(name))))).toEqual(['release.yml']);
  expect(FILES.filter((name) => 'pull_request' in workflow(name).on)).toEqual(['codeql.yml', 'pr-agent.yml', 'pr.yml']);
});

test('of the workflows only CodeQL and Scorecard run on a push to a branch, and only to main: the hooks gate everything else', () => {
  const names = z.array(z.string()).optional();
  const push = z.object({ branches: names, tags: names }).nullable().optional();
  // A push filter with tags and no branches starts for no branch; one with neither starts for every branch.
  const onBranch = FILES.filter((name) => {
    const filter = push.parse(workflow(name).on['push']);
    return filter !== undefined && (filter?.branches !== undefined || filter?.tags === undefined);
  });
  expect(onBranch).toEqual(['codeql.yml', 'scorecard.yml']);
  for (const name of onBranch) {
    expect(push.parse(workflow(name).on['push'])?.branches, name).toEqual(['main']);
  }
});

test.each([
  ['ci.yml', ['static', 'coverage-shard', 'coverage']],
  ['integration.yml', ['postgres', 'e2e', 'caddy', 'container']],
  ['candidate.yml', ['semgrep', 'trivy', 'leaks', 'postgres-parity', 'server-soak', 'qodana']],
  ['mutation.yml', ['mutation']],
  ['release.yml', ['version', 'ci', 'integration', 'candidate', 'mutation', 'publish']],
])('the jobs of %s are the ones of its place in the flow', (name, jobs) => {
  expect(Object.keys(workflow(name).jobs)).toEqual(jobs);
});

// --------------------------------------------------------------------------- the order of the release

const releaseJob = z.looseObject({
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  uses: z.string().optional(),
  secrets: z.unknown().optional(),
  permissions: z.unknown().optional(),
  if: z.unknown().optional(),
  'continue-on-error': z.unknown().optional(),
});
const releaseJobs = z.record(z.string(), releaseJob).parse(workflow('release.yml').jobs);
const needsOf = (id: string) => [new Map(Object.entries(releaseJobs)).get(id)?.needs ?? []].flat();

test('release.yml reads the version first, then runs the three checks side by side, the mutation gate after them, and publishes last', () => {
  expect(needsOf('version')).toEqual([]);
  expect(needsOf('ci')).toEqual(['version']);
  expect(needsOf('integration')).toEqual(['version']);
  expect(needsOf('candidate')).toEqual(['version']);
  // The mutation gate takes many hours: it starts only once the three cheaper checks are green.
  expect(needsOf('mutation')).toEqual(['ci', 'integration', 'candidate']);
  expect(needsOf('publish')).toEqual(['version', 'ci', 'integration', 'candidate', 'mutation']);
});

test('the four jobs that call a workflow call one file each, of this directory, and the other two jobs call none', () => {
  expect(Object.entries(releaseJobs).map(([id, job]) => [id, job.uses])).toEqual([
    ['version', undefined],
    ['ci', './.github/workflows/ci.yml'],
    ['integration', './.github/workflows/integration.yml'],
    ['candidate', './.github/workflows/candidate.yml'],
    ['mutation', './.github/workflows/mutation.yml'],
    ['publish', undefined],
  ]);
});

test('no job of release.yml has a condition or can fail softly: a skipped or soft job would let publish run without a check', () => {
  for (const [id, job] of Object.entries(releaseJobs)) {
    expect(job.if, id).toBeUndefined();
    expect(job['continue-on-error'], id).toBeUndefined();
  }
});

// The real-server jobs start a PostgreSQL of their own (`yarn ci:postgres start-shared`), so no database secret is passed on.
test('release.yml hands candidate.yml the way to Infisical and no other secret, and no job inherits secrets', () => {
  expect(
    Object.entries(releaseJobs).flatMap(([id, job]) => (job.secrets === undefined ? [] : [[id, job.secrets]])),
  ).toEqual([
    [
      'candidate',
      {
        INFISICAL_URL: expression('secrets.INFISICAL_URL'),
        INFISICAL_CA_CERTS: expression('secrets.INFISICAL_CA_CERTS'),
      },
    ],
  ]);
  expect(repoText(file('release.yml')).match(/\bsecrets\.\w+/g)).toEqual([
    'secrets.INFISICAL_URL',
    'secrets.INFISICAL_CA_CERTS',
  ]);
  expect(repoText(file('release.yml'))).not.toMatch(/secrets: *inherit/);
});

test('release.yml holds contents: read, candidate adds the identity token, mutation actions: read, and publish alone writes', () => {
  expect(yamlOf(file('release.yml'))).toMatchObject({ permissions: { contents: 'read' } });
  expect(
    Object.entries(releaseJobs).flatMap(([id, job]) => (job.permissions === undefined ? [] : [[id, job.permissions]])),
  ).toEqual([
    ['candidate', { contents: 'read', 'id-token': 'write' }],
    ['mutation', { actions: 'read', contents: 'read' }],
    ['publish', { contents: 'write', [PACKAGES]: 'write', attestations: 'write', 'id-token': 'write' }],
  ]);
});

test('every workflow has a concurrency group of its own, so a called workflow never waits for the group of its caller', () => {
  const prefix = (name: string) => workflow(name).concurrency?.group.split('-').at(0);
  expect([...CALLED, 'release.yml'].map(prefix)).toEqual(['ci', 'integration', 'candidate', 'mutation', 'release']);
  expect(new Set([...CALLED, 'release.yml'].map((name) => workflow(name).concurrency?.group)).size).toBe(5);
  for (const name of [...CALLED, 'release.yml']) {
    expect(yamlOf(file(name)), name).toMatchObject({ concurrency: { 'cancel-in-progress': false } });
  }
});
