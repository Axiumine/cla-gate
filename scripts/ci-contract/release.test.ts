// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { expression } from '../ci/lib/test-support.ts';
import { releaseProblems } from './release.ts';
import { workflowWithJobs } from './test-support.ts';

// E20-S09: the contract of the release flow, judged on small workflows with hostile shapes. scripts/ci-contract.test.ts applies
// it to the real release.yml and the four workflows it calls.

const RELEASE = '.github/workflows/release.yml';
const CI = '.github/workflows/ci.yml';
const INTEGRATION = '.github/workflows/integration.yml';

const VERSION_JOB = ['  version:', '    runs-on: ubuntu-24.04'];
const CALL_CI = ['  ci:', '    needs: version', '    uses: ./.github/workflows/ci.yml'];
const CALL_INTEGRATION = ['  integration:', '    needs: version', '    uses: ./.github/workflows/integration.yml'];
const PUBLISH = ['  publish:', '    needs: [version, ci, integration]', '    runs-on: ubuntu-24.04'];

/** A release.yml with the given jobs; the default is the smallest one that meets the contract. */
function releaseText(...jobs: readonly (readonly string[])[]): string {
  return workflowWithJobs(
    '{ push: { tags: ["v*"] } }',
    ...(jobs.length === 0 ? [VERSION_JOB, CALL_CI, CALL_INTEGRATION, PUBLISH] : jobs).flat(),
  );
}

const STATIC_JOB = ['  static:', '    name: static', '    runs-on: ubuntu-24.04'];
const MERGE_JOB = [
  '  coverage:',
  '    name: coverage',
  '    needs: [shards]',
  `    if: ${expression('always()')}`,
  '    runs-on: ubuntu-24.04',
  '    steps:',
  '      - run: test "$RESULT" = success',
  '        env:',
  `          RESULT: ${expression('needs.shards.result')}`,
];

/** A workflow that release.yml may call, with the given jobs. */
function calledText(on: string, ...jobs: readonly string[]): string {
  return workflowWithJobs(on, ...jobs);
}

const CI_TEXT = calledText(
  '{ workflow_call: , workflow_dispatch: }',
  ...STATIC_JOB,
  '  shards:',
  '    runs-on: ubuntu-24.04',
  ...MERGE_JOB,
);
const INTEGRATION_TEXT = calledText('[workflow_call, workflow_dispatch]', '  postgres:', '    runs-on: ubuntu-24.04');
const CI_FILE = { file: CI, text: CI_TEXT };
const INTEGRATION_FILE = { file: INTEGRATION, text: INTEGRATION_TEXT };
const CALLED = [CI_FILE, INTEGRATION_FILE];

/** The problems of a release.yml text against the two called files, or of the called files given. */
const problems = (release: string, called = CALLED) => releaseProblems({ file: RELEASE, text: release }, called);

const calledFile = (file: string, text: string) => [{ file, text }];

test('a release that publishes after every check, and called files whose jobs cannot be skipped, is clean', () => {
  expect(problems(releaseText())).toEqual([]);
});

test('publish may wait for more jobs than the contract names', () => {
  const publish = ['  publish:', '    needs: [version, ci, integration, extra]', '    runs-on: ubuntu-24.04'];
  expect(problems(releaseText(VERSION_JOB, CALL_CI, CALL_INTEGRATION, publish))).toEqual([]);
});

test('a release with no publish job is reported, and so is text that is not a workflow', () => {
  const missing = `${RELEASE}: has no job "publish"`;
  expect(problems(releaseText(VERSION_JOB, CALL_CI, CALL_INTEGRATION))).toEqual([missing]);
  expect(problems('just words')).toEqual([
    missing,
    `${CI}: no job of ${RELEASE} calls it, so its jobs never gate a release`,
    `${INTEGRATION}: no job of ${RELEASE} calls it, so its jobs never gate a release`,
  ]);
  expect(problems('on: push\njobs: [publish]\n')).toContain(missing);
});

test.each([
  ['always()', 'always()'],
  ['an expression', expression('always()')],
  ['success()', 'success()'],
  ['the literal false', 'false'],
  ['a condition on the ref', expression("github.ref_type == 'tag'")],
  ['an empty value', ''],
])(
  'a job-level if on publish (%s) is reported, even always(): it would publish after a failed check',
  (_what, condition) => {
    const publish = [...PUBLISH, `    if: ${JSON.stringify(condition)}`];
    expect(problems(releaseText(VERSION_JOB, CALL_CI, CALL_INTEGRATION, publish))).toEqual([
      `${RELEASE}: the job "publish" has a job-level if:, so it can run after a failed job or be skipped`,
    ]);
  },
);

const doesNotWait = (id: string) =>
  `${RELEASE}: the job "publish" does not need "${id}", so it could publish without waiting for it`;

test.each([
  ['version', '[ci, integration]', ['version']],
  ['a calling job', '[version, ci]', ['integration']],
  ['every job', '[]', ['version', 'ci', 'integration']],
  ['all but one, as text', 'ci', ['version', 'integration']],
])('publish that does not need %s is reported by name', (_what, needs, missing) => {
  const publish = ['  publish:', `    needs: ${needs}`, '    runs-on: ubuntu-24.04'];
  expect(problems(releaseText(VERSION_JOB, CALL_CI, CALL_INTEGRATION, publish))).toEqual(missing.map(doesNotWait));
});

test('publish with no needs at all waits for nothing', () => {
  const publish = ['  publish:', '    runs-on: ubuntu-24.04'];
  expect(problems(releaseText(VERSION_JOB, CALL_CI, CALL_INTEGRATION, publish))).toEqual(
    ['version', 'ci', 'integration'].map(doesNotWait),
  );
});

test('a job that calls a workflow is a job publish must wait for, whatever its id', () => {
  const extra = ['  slow-gate:', '    needs: [ci]', '    uses: ./.github/workflows/ci.yml'];
  expect(problems(releaseText(VERSION_JOB, CALL_CI, CALL_INTEGRATION, extra, PUBLISH))).toEqual([
    doesNotWait('slow-gate'),
  ]);
});

test.each([
  ['another repository', 'owner/repo/.github/workflows/ci.yml@main'],
  ['a file that is not given', './.github/workflows/other.yml'],
  ['the right file without ./', '.github/workflows/ci.yml'],
])('a job that calls %s is reported: only the workflow files given may be called', (_what, uses) => {
  const call = ['  extra:', '    needs: version', `    uses: ${uses}`];
  const publish = ['  publish:', '    needs: [version, ci, integration, extra]', '    runs-on: ubuntu-24.04'];
  expect(problems(releaseText(VERSION_JOB, CALL_CI, CALL_INTEGRATION, call, publish))).toEqual([
    `${RELEASE}: the job "extra" calls "${uses}", which is not one of the workflow files it must call`,
  ]);
});

test('a called file that nothing calls is reported: its jobs never gate a release', () => {
  expect(
    problems(
      releaseText(VERSION_JOB, CALL_CI, ['  publish:', '    needs: [version, ci]', '    runs-on: ubuntu-24.04']),
    ),
  ).toEqual([`${INTEGRATION}: no job of ${RELEASE} calls it, so its jobs never gate a release`]);
});

test.each([
  ['a string', 'workflow_call'],
  ['a list', '[push, workflow_call]'],
  ['a mapping with a filter', '{ workflow_call: { secrets: { T: { required: true } } } }'],
])('a called file with workflow_call as %s can be called', (_what, on) => {
  expect(
    problems(releaseText(), [
      CI_FILE,
      { file: INTEGRATION, text: calledText(on, '  postgres:', '    runs-on: ubuntu-24.04') },
    ]),
  ).toEqual([]);
});

test.each([
  ['push', 'push'],
  ['a list without it', '[push, workflow_dispatch]'],
  ['workflow_dispatch only', '{ workflow_dispatch: }'],
  ['a name that only looks like it', 'workflow_calls'],
])('a called file whose trigger is %s cannot be called, so it is reported', (_what, on) => {
  const text = calledText(on, '  postgres:', '    runs-on: ubuntu-24.04');
  expect(problems(releaseText(), [CI_FILE, { file: INTEGRATION, text }])).toEqual([
    `${INTEGRATION}: has no workflow_call trigger, so ${RELEASE} cannot call it`,
  ]);
});

test('a called file with no on: at all cannot be called either, so it is reported', () => {
  const text = 'jobs:\n  postgres:\n    runs-on: ubuntu-24.04\n';
  expect(problems(releaseText(), [CI_FILE, { file: INTEGRATION, text }])).toEqual([
    `${INTEGRATION}: has no workflow_call trigger, so ${RELEASE} cannot call it`,
  ]);
});

test.each([
  ['an expression', expression("github.event_name == 'push'")],
  ['a plain condition', "github.ref == 'refs/heads/main'"],
  ['the literal true', 'true'],
  ['an empty value', ''],
  ['always() with another condition', expression("always() && github.ref == 'refs/heads/main'")],
  ['not cancelled', expression('!cancelled()')],
  ['the literal text always', 'always'],
])('a job of a called file with a job-level if of %s can be skipped, so it is reported', (_what, condition) => {
  const text = calledText(
    'workflow_call',
    '  postgres:',
    `    if: ${JSON.stringify(condition)}`,
    '    runs-on: ubuntu-24.04',
  );
  expect(problems(releaseText(), [CI_FILE, { file: INTEGRATION, text }])).toEqual([
    `${INTEGRATION}: the job "postgres" (postgres) has a job-level if:, so it can be skipped and the release goes on without it`,
  ]);
});

test.each([
  ['the bare function', 'always()'],
  ['an expression', expression('always()')],
  ['an expression without spaces', ['$', '{{always()}}'].join('')],
  ['spaces around it', '  always()  '],
])('a job-level if of %s cannot skip a job that waits for nothing, so it is allowed', (_what, condition) => {
  const text = calledText(
    'workflow_call',
    '  postgres:',
    `    if: ${JSON.stringify(condition)}`,
    '    runs-on: ubuntu-24.04',
  );
  expect(problems(releaseText(), [CI_FILE, { file: INTEGRATION, text }])).toEqual([]);
});

test.each([
  ['true', 'true'],
  ['an expression', JSON.stringify(expression('vars.SOFT'))],
  ['the text false', '"false"'],
  ['nothing', ''],
])(
  'a job of a called file with continue-on-error: %s can fail without failing the release, so it is reported',
  (_what, value) => {
    const text = calledText(
      'workflow_call',
      '  postgres:',
      `    continue-on-error: ${value}`,
      '    runs-on: ubuntu-24.04',
    );
    expect(problems(releaseText(), [CI_FILE, { file: INTEGRATION, text }])).toEqual([
      `${INTEGRATION}: the job "postgres" (postgres) has continue-on-error, so it can fail and the release goes on`,
    ]);
  },
);

test('continue-on-error: false is the default and is allowed, in a called file and in release.yml', () => {
  const text = calledText('workflow_call', '  postgres:', '    continue-on-error: false', '    runs-on: ubuntu-24.04');
  const version = [...VERSION_JOB, '    continue-on-error: false'];
  expect(
    problems(releaseText(version, CALL_CI, CALL_INTEGRATION, PUBLISH), [CI_FILE, { file: INTEGRATION, text }]),
  ).toEqual([]);
});

test('a job of release.yml with continue-on-error is reported: a failure of it would not stop publish', () => {
  const soft = [...CALL_CI, '    continue-on-error: true'];
  expect(problems(releaseText(VERSION_JOB, soft, CALL_INTEGRATION, PUBLISH))).toEqual([
    `${RELEASE}: the job "ci" has continue-on-error, so it can fail and the release goes on`,
  ]);
});

const SKIPPED =
  'without a job-level if: always(), so it is skipped when one of them fails, and a skipped job counts as passing';

test.each([
  ['one job as text', ['    needs: shards'], 'shards'],
  ['one job as a list', ['    needs: [shards]'], 'shards'],
  ['two jobs', ['    needs: [shards, build]'], 'shards, build'],
])(
  'a job of a called file that needs %s and has no if is skipped when they fail, so it is reported',
  (_what, needs, listed) => {
    const text = calledText(
      'workflow_call',
      '  coverage:',
      '    name: coverage',
      ...needs,
      '    runs-on: ubuntu-24.04',
    );
    expect(problems(releaseText(), [...calledFile(CI, text), INTEGRATION_FILE])).toEqual([
      `${CI}: the job "coverage" (coverage) needs ${listed} ${SKIPPED}`,
    ]);
  },
);

test('an empty needs list waits for nothing, so no if is needed', () => {
  const text = calledText('workflow_call', '  coverage:', '    needs: []', '    runs-on: ubuntu-24.04');
  expect(problems(releaseText(), [...calledFile(CI, text), INTEGRATION_FILE])).toEqual([]);
});

test('a job that runs always() and reads the result of every job it needs is clean, wherever the step reads it', () => {
  const text = calledText(
    'workflow_call',
    '  coverage:',
    '    needs: [shards, build]',
    `    if: ${expression('always()')}`,
    '    steps:',
    '      - run: echo "$RESULT"',
    '        env:',
    `          RESULT: ${expression('needs.shards.result')}`,
    '      - run: exit 1',
    `        if: ${expression("needs.build.result != 'success'")}`,
  );
  expect(problems(releaseText(), [...calledFile(CI, text), INTEGRATION_FILE])).toEqual([]);
});

test('a job that runs always() but never reads the result of a job it needs passes when that job fails, so it is reported', () => {
  const text = calledText(
    'workflow_call',
    '  coverage:',
    '    name: coverage',
    '    needs: [shards, build]',
    '    if: always()',
    '    steps:',
    '      - run: echo "$RESULT"',
    '        env:',
    `          RESULT: ${expression('needs.shards.result')}`,
  );
  expect(problems(releaseText(), [...calledFile(CI, text), INTEGRATION_FILE])).toEqual([
    `${CI}: the job "coverage" (coverage) runs with always() but no step reads needs.build.result, so it passes when build fails`,
  ]);
});

test('a job that runs always() and has no steps reads no result, so every job it needs is reported', () => {
  const text = calledText('workflow_call', '  coverage:', '    needs: shards', '    if: always()');
  expect(problems(releaseText(), [...calledFile(CI, text), INTEGRATION_FILE])).toEqual([
    `${CI}: the job "coverage" (coverage) runs with always() but no step reads needs.shards.result, so it passes when shards fails`,
  ]);
});

test('a job is named in a report by its name: and its id, which can differ', () => {
  const text = calledText('workflow_call', '  one:', '    name: Run the tests', '    if: false');
  expect(problems(releaseText(), [...calledFile(CI, text), INTEGRATION_FILE])).toEqual([
    `${CI}: the job "Run the tests" (one) has a job-level if:, so it can be skipped and the release goes on without it`,
  ]);
});

test('every problem of every file is reported, in the order: publish, unknown calls, soft jobs, then each called file', () => {
  const soft = [...CALL_CI, '    continue-on-error: true'];
  const stray = ['  stray:', '    uses: ./.github/workflows/gone.yml'];
  const publish = ['  publish:', '    if: false', '    runs-on: ubuntu-24.04'];
  const skippable = calledText('push', '  postgres:', '    if: false');
  expect(
    problems(releaseText(VERSION_JOB, soft, stray, publish), [CI_FILE, { file: INTEGRATION, text: skippable }]),
  ).toEqual([
    `${RELEASE}: the job "publish" has a job-level if:, so it can run after a failed job or be skipped`,
    doesNotWait('version'),
    doesNotWait('ci'),
    doesNotWait('stray'),
    `${RELEASE}: the job "stray" calls "./.github/workflows/gone.yml", which is not one of the workflow files it must call`,
    `${RELEASE}: the job "ci" has continue-on-error, so it can fail and the release goes on`,
    `${INTEGRATION}: no job of ${RELEASE} calls it, so its jobs never gate a release`,
    `${INTEGRATION}: has no workflow_call trigger, so ${RELEASE} cannot call it`,
    `${INTEGRATION}: the job "postgres" (postgres) has a job-level if:, so it can be skipped and the release goes on without it`,
  ]);
});
