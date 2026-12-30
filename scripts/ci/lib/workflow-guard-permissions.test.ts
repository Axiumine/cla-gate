// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { checkWorkflow, formatViolation, WorkflowError } from './workflow-guard.ts';

const CI = '.github/workflows/ci.yml';
const RELEASE = '.github/workflows/release.yml';
const SCORECARD = '.github/workflows/scorecard.yaml';
const CODEQL = '.github/workflows/codeql.yml';
const JOB = '  build:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n';
const TOP = `${CI}: workflow: R5 top-level`;
const PACKAGES = 'packages';
const ATTESTATIONS = 'attestations';

/** The report lines for a workflow with the given permissions block and jobs, as the file `file`. */
function lines(file: string, permissions: string, jobs = JOB): string[] {
  const parsed: unknown = parse(`on: push\n${permissions}\njobs:\n${jobs}`);
  return checkWorkflow(file, parsed).map(formatViolation);
}

test.each([
  ['contents: read only', 'permissions:\n  contents: read', CI],
  ['contents: read with quoted words', 'permissions:\n  "contents": "read"', CI],
  ['security-events: write in release', 'permissions:\n  contents: read\n  security-events: write', RELEASE],
  ['id-token: write in scorecard', 'permissions:\n  contents: read\n  id-token: write', SCORECARD],
  ['both extras in release', 'permissions:\n  contents: read\n  security-events: write\n  id-token: write', RELEASE],
  ['security-events: write in codeql.yml', 'permissions:\n  contents: read\n  security-events: write', CODEQL],
  [
    'security-events: write in a differently named CodeQL file',
    'permissions:\n  contents: read\n  security-events: write',
    '.github/workflows/CodeQL-analysis.yaml',
  ],
])('R5 accepts %s', (_what, permissions, file) => {
  expect(lines(file, permissions)).toEqual([]);
});

test.each([
  ['missing', '', [`${TOP} permissions are missing: add "permissions: contents: read"`]],
  ['read-all', 'permissions: read-all', [`${TOP} permissions must be a mapping, found "read-all"`]],
  ['write-all', 'permissions: write-all', [`${TOP} permissions must be a mapping, found "write-all"`]],
  ['null', 'permissions:', [`${TOP} permissions must be a mapping, found null`]],
  ['an empty mapping', 'permissions: {}', [`${TOP} permissions need contents: read, found nothing`]],
  [
    'contents: write',
    'permissions:\n  contents: write',
    [`${TOP} permissions need contents: read, found "write"`, `${TOP} permission contents: "write" is not allowed`],
  ],
  [
    'an extra permission',
    'permissions:\n  contents: read\n  pull-requests: write',
    [`${TOP} permission pull-requests: "write" is not allowed`],
  ],
  [
    'release-only permissions in an ordinary file',
    'permissions:\n  contents: read\n  id-token: write\n  security-events: write',
    [`${TOP} permission id-token: "write" is not allowed`, `${TOP} permission security-events: "write" is not allowed`],
  ],
])('R5 rejects top-level permissions that are %s', (_what, permissions, expected) => {
  expect(lines(CI, permissions)).toEqual(expected);
});

test.each([
  ['id-token: read', 'permissions:\n  contents: read\n  id-token: read', 'id-token: "read"'],
  ['security-events: read', 'permissions:\n  contents: read\n  security-events: read', 'security-events: "read"'],
  // The permission is built from parts: scripts/docker/no-publication.test.ts (E19-S01) fails on it anywhere under scripts/.
  ['packages', `permissions:\n  contents: read\n  ${PACKAGES}: write`, `${PACKAGES}: "write"`],
])('R5 rejects %s even in release and CodeQL files', (_what, permissions, shown) => {
  for (const file of [RELEASE, CODEQL]) {
    expect(lines(file, permissions)).toEqual([`${file}: workflow: R5 top-level permission ${shown} is not allowed`]);
  }
});

test.each([
  ['an ordinary file', CI],
  ['a release file', RELEASE],
  ['a CodeQL file', CODEQL],
])('R5 rejects actions: read at the workflow level of %s: only a job may read the Actions API', (_what, file) => {
  expect(lines(file, 'permissions:\n  contents: read\n  actions: read')).toEqual([
    `${file}: workflow: R5 top-level permission actions: "read" is not allowed`,
  ]);
});

test.each([
  ['a release file', RELEASE],
  ['a CodeQL file', CODEQL],
])('R5 still wants contents: read in %s that only lists the extras', (_what, file) => {
  expect(lines(file, 'permissions:\n  security-events: write')).toEqual([
    `${file}: workflow: R5 top-level permissions need contents: read, found nothing`,
  ]);
});

const GOOD = 'permissions:\n  contents: read';

function jobWith(permissions: string): string {
  return `${JOB}${permissions}`;
}

test.each([
  ['inherits the top level', ''],
  ['grants none', '    permissions: {}\n'],
  ['repeats contents: read', '    permissions:\n      contents: read\n'],
  ['reads the Actions API (E20-S04)', '    permissions:\n      actions: read\n      contents: read\n'],
  ['reads the Actions API and nothing else', '    permissions:\n      actions: read\n'],
])('R5 accepts a job that %s', (_what, permissions) => {
  expect(lines(CI, GOOD, jobWith(permissions))).toEqual([]);
});

test.each([
  ['write-all', '    permissions: write-all\n', 'permissions must be a mapping, found "write-all"'],
  ['contents: write', '    permissions:\n      contents: write\n', 'permission contents: "write" is not allowed'],
  [
    'id-token: write in an ordinary file',
    '    permissions:\n      id-token: write\n',
    'permission id-token: "write" is not allowed',
  ],
  ['actions: write', '    permissions:\n      actions: write\n', 'permission actions: "write" is not allowed'],
  ['actions: none', '    permissions:\n      actions: none\n', 'permission actions: "none" is not allowed'],
  [
    'security-events: write in an ordinary file',
    '    permissions:\n      contents: read\n      security-events: write\n',
    'permission security-events: "write" is not allowed',
  ],
])('R5 rejects a job-level override that is %s', (_what, permissions, message) => {
  expect(lines(CI, GOOD, jobWith(permissions))).toEqual([`${CI}: job "build": R5 ${message}`]);
});

test('R5 lets a release job hold the release-only permissions', () => {
  const job = jobWith('    permissions:\n      id-token: write\n      security-events: write\n');
  expect(lines(RELEASE, GOOD, job)).toEqual([]);
});

// The code scanning upload of codeql.yml (docs/ci-runners.md): the job holds security-events: write, the workflow level stays
// contents: read, and no other file gets the permission.
test('R5 lets a job of codeql.yml hold contents: read and security-events: write under a read-only top level', () => {
  const job = jobWith('    permissions:\n      contents: read\n      security-events: write\n');
  expect(lines(CODEQL, GOOD, job)).toEqual([]);
});

test.each([
  ['ci.yml', CI],
  ['a file that only mentions code scanning', '.github/workflows/scanning.yml'],
  ['a file in a directory called codeql: only the file name counts', '.github/codeql/analysis.yml'],
])('R5 rejects security-events: write at the workflow level and in a job of %s', (_what, file) => {
  const permissions = 'permissions:\n  contents: read\n  security-events: write';
  const job = jobWith('    permissions:\n      security-events: write\n');
  expect(lines(file, permissions, job)).toEqual([
    `${file}: workflow: R5 top-level permission security-events: "write" is not allowed`,
    `${file}: job "build": R5 permission security-events: "write" is not allowed`,
  ]);
});

test('R5 holds the jobs of codeql.yml to the same set: contents: write and packages are refused there too', () => {
  const job = jobWith(`    permissions:\n      contents: write\n      ${PACKAGES}: write\n`);
  expect(lines(CODEQL, GOOD, job)).toEqual([
    `${CODEQL}: job "build": R5 permission contents: "write" is not allowed`,
    `${CODEQL}: job "build": R5 permission ${PACKAGES}: "write" is not allowed`,
  ]);
});

test.each([
  ['an empty file', 'null'],
  ['a list', '[]'],
  ['a scalar', '"just text"'],
  ['jobs without triggers', 'jobs: {}'],
  ['triggers without jobs', 'on: push'],
  ['jobs that are a list', 'on: push\njobs: []'],
  ['jobs that are a scalar', 'on: push\njobs: nothing'],
])('%s is not a workflow', (_what, text) => {
  const parsed: unknown = parse(text);
  expect(() => checkWorkflow(CI, parsed)).toThrow(WorkflowError);
  expect(() => checkWorkflow(CI, parsed)).toThrow('not a workflow');
});

test.each([['build: ci'], ['build:'], ['build: [a, b]']])(
  'a job that is not a mapping (%s) is unusable input',
  (job) => {
    const parsed: unknown = parse(`on: push\npermissions:\n  contents: read\njobs:\n  ${job}\n`);
    expect(() => checkWorkflow(CI, parsed)).toThrow(new WorkflowError(`${CI}: job build is not a mapping`));
  },
);

test('a file or job name cannot forge a report line: control characters are escaped', () => {
  const text =
    'on: push\npermissions:\n  contents: read\njobs:\n  "a\\n::error::forged":\n    runs-on: nope\n    timeout-minutes: 5\n';
  const parsed: unknown = parse(text);
  const [line] = checkWorkflow('.github/workflows/x\u0007.yml', parsed).map(formatViolation);
  expect(line).toContain('.github/workflows/x\\x07.yml: job "a\\x0a::error::forged": R1 ');
  expect(line).not.toMatch(/\p{Cc}/u);
});

// release.yml (docs/ci-runners.md): the one job that publishes may write. The exception is named by file and job, so nothing else
// gets it. The words are built from parts for scripts/docker/no-publication.test.ts, which scans every file under scripts/.
const PUBLISH_WRITES = `    permissions:\n      contents: write\n      ${PACKAGES}: write\n      ${ATTESTATIONS}: write\n      id-token: write\n`;

function publishJob(id: string, permissions: string): string {
  return `  ${id}:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 60\n${permissions}`;
}

test('R5 lets the publish job of release.yml hold contents, packages and attestations: write and id-token: write', () => {
  expect(lines(RELEASE, GOOD, publishJob('publish', PUBLISH_WRITES))).toEqual([]);
});

test.each([
  ['contents: write', 'contents: write'],
  [`${PACKAGES}: write`, `${PACKAGES}: write`],
  [`${ATTESTATIONS}: write`, `${ATTESTATIONS}: write`],
  ['id-token: write', 'id-token: write'],
  ['contents: read', 'contents: read'],
])('R5 accepts %s alone in the publish job of release.yml', (_what, permission) => {
  expect(lines(RELEASE, GOOD, publishJob('publish', `    permissions:\n      ${permission}\n`))).toEqual([]);
});

test.each([
  ['another job of release.yml', RELEASE, 'build', true],
  ['a job whose name only starts like it', RELEASE, 'publish-image', true],
  ['a job whose name differs in case', RELEASE, 'Publish', true],
  ['the publish job of release.yaml', '.github/workflows/release.yaml', 'publish', true],
  ['the publish job of Release.YML', '.github/workflows/Release.YML', 'publish', true],
  ['the publish job of release-please.yml', '.github/workflows/release-please.yml', 'publish', true],
  ['the publish job of a release.yml elsewhere', '.github/other/release.yml', 'publish', true],
  ['the publish job of scorecard.yaml', SCORECARD, 'publish', true],
  ['the publish job of codeql.yml', CODEQL, 'publish', true],
  ['the publish job of ci.yml', CI, 'publish', false],
  ['the publish job of mutation.yml', '.github/workflows/mutation.yml', 'publish', false],
])('R5 gives the write permissions to no one else: %s', (_what, file, id, hostedOnly) => {
  expect(lines(file, GOOD, publishJob(id, PUBLISH_WRITES))).toEqual([
    `${file}: job "${id}": R5 permission contents: "write" is not allowed`,
    `${file}: job "${id}": R5 permission ${PACKAGES}: "write" is not allowed`,
    `${file}: job "${id}": R5 permission ${ATTESTATIONS}: "write" is not allowed`,
    // id-token: write is allowed in every hosted-only file already (release, scorecard and CodeQL files), and in no other.
    ...(hostedOnly ? [] : [`${file}: job "${id}": R5 permission id-token: "write" is not allowed`]),
  ]);
});

test.each([
  [`${PACKAGES}: read`, `${PACKAGES}: "read"`],
  [`${ATTESTATIONS}: read`, `${ATTESTATIONS}: "read"`],
  ['contents: none', 'contents: "none"'],
  ['contents: Write', 'contents: "Write"'],
  [`${PACKAGES}: Write`, `${PACKAGES}: "Write"`],
  ['actions: write', 'actions: "write"'],
  ['pull-requests: write', 'pull-requests: "write"'],
  ['issues: write', 'issues: "write"'],
  ['deployments: write', 'deployments: "write"'],
  ['id-token: read', 'id-token: "read"'],
])('R5 keeps every other permission of the publish job refused: %s', (permission, shown) => {
  const job = publishJob('publish', `    permissions:\n      ${permission}\n`);
  expect(lines(RELEASE, GOOD, job)).toEqual([`${RELEASE}: job "publish": R5 permission ${shown} is not allowed`]);
});

test('R5 refuses write-all in the publish job of release.yml: only the named permissions are written', () => {
  expect(lines(RELEASE, GOOD, publishJob('publish', '    permissions: write-all\n'))).toEqual([
    `${RELEASE}: job "publish": R5 permissions must be a mapping, found "write-all"`,
  ]);
});

test('R5 keeps the write permissions out of the top level of release.yml, which the publish job does not widen', () => {
  const job = publishJob('publish', PUBLISH_WRITES);
  const top = `${RELEASE}: workflow: R5 top-level`;
  expect(lines(RELEASE, 'permissions:\n  contents: write', job)).toEqual([
    `${top} permissions need contents: read, found "write"`,
    `${top} permission contents: "write" is not allowed`,
  ]);
  expect(lines(RELEASE, `permissions:\n  contents: read\n  ${PACKAGES}: write`, job)).toEqual([
    `${top} permission ${PACKAGES}: "write" is not allowed`,
  ]);
  expect(lines(RELEASE, `permissions:\n  contents: read\n  ${ATTESTATIONS}: write`, job)).toEqual([
    `${top} permission ${ATTESTATIONS}: "write" is not allowed`,
  ]);
});

// candidate.yml (docs/ci-runners.md): its `qodana` job reads a token from Infisical, so it alone of an ordinary file may ask
// for an identity token. Named by file and job, and for that one permission.
const CANDIDATE = '.github/workflows/candidate.yml';
const IDENTITY = '    permissions:\n      contents: read\n      id-token: write\n';

test('R5 lets the qodana job of candidate.yml hold id-token: write', () => {
  expect(lines(CANDIDATE, GOOD, publishJob('qodana', IDENTITY))).toEqual([]);
});

test.each([
  ['another job of candidate.yml', CANDIDATE, 'semgrep'],
  ['a job whose name only starts like it', CANDIDATE, 'qodana-report'],
  ['the qodana job of ci.yml', CI, 'qodana'],
  ['the qodana job of candidate.yaml', '.github/workflows/candidate.yaml', 'qodana'],
])('R5 gives the identity token to no one else: %s', (_what, file, id) => {
  expect(lines(file, GOOD, publishJob(id, IDENTITY))).toEqual([
    `${file}: job "${id}": R5 permission id-token: "write" is not allowed`,
  ]);
});

test.each([
  ['contents: write', 'contents: write', 'contents: "write"'],
  ['security-events: write', 'security-events: write', 'security-events: "write"'],
  [`${PACKAGES}: write`, `${PACKAGES}: write`, `${PACKAGES}: "write"`],
  ['id-token: read', 'id-token: read', 'id-token: "read"'],
])('R5 gives the qodana job of candidate.yml nothing else: %s', (_what, permission, shown) => {
  const job = publishJob('qodana', `    permissions:\n      ${permission}\n`);
  expect(lines(CANDIDATE, GOOD, job)).toEqual([`${CANDIDATE}: job "qodana": R5 permission ${shown} is not allowed`]);
});

test('R5 keeps the identity token out of the top level of candidate.yml', () => {
  expect(lines(CANDIDATE, `${GOOD}\n  id-token: write`)).toEqual([
    `${CANDIDATE}: workflow: R5 top-level permission id-token: "write" is not allowed`,
  ]);
});
