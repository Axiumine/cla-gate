// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni

import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { isMapping } from './guard-types.ts';
import { expression } from './test-support.ts';
import { checkWorkflow, formatViolation } from './workflow-guard.ts';

const SELF = '[self-hosted, Linux, X64]';
const CI = '.github/workflows/ci.yml';
const RELEASE = '.github/workflows/release.yml';
const CODEQL = '.github/workflows/codeql.yml';

/** A workflow whose parts can be replaced; everything not replaced is valid for ci.yml. */
function workflow(parts: { on?: string; permissions?: string; job?: string; id?: string } = {}): string {
  const on = parts.on ?? 'on: pull_request';
  const permissions = parts.permissions ?? 'permissions:\n  contents: read';
  const job = parts.job ?? `    runs-on: ${SELF}\n    timeout-minutes: 15`;
  return `${on}\n${permissions}\njobs:\n  ${parts.id ?? 'build'}:\n${job}\n`;
}

/** The report lines for `text` as the file `file`. */
function lines(file: string, text: string): string[] {
  const parsed: unknown = parse(text);
  return checkWorkflow(file, parsed).map(formatViolation);
}

const R1_MESSAGE = 'runs-on must be the literal ubuntu-24.04 or the literal list [self-hosted, Linux, X64]';

test.each([
  ['ubuntu-24.04', '    runs-on: ubuntu-24.04'],
  ['a double-quoted ubuntu-24.04', '    runs-on: "ubuntu-24.04"'],
  ['a single-quoted ubuntu-24.04', "    runs-on: 'ubuntu-24.04'"],
  ['the flow list', `    runs-on: ${SELF}`],
  ['the block list', '    runs-on:\n      - self-hosted\n      - Linux\n      - X64'],
  ['the quoted flow list', '    runs-on: ["self-hosted", \'Linux\', "X64"]'],
  ['an anchored list', `    runs-on: &runner ${SELF}`],
])('R1 accepts %s', (_what, runsOn) => {
  expect(lines(CI, workflow({ job: `${runsOn}\n    timeout-minutes: 5` }))).toEqual([]);
});

test('R1 accepts an alias of an anchored list and an alias of a whole job', () => {
  const text = [
    'on: pull_request',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  first: &first',
    `    runs-on: &runner ${SELF}`,
    '    timeout-minutes: 5',
    '  second:',
    '    runs-on: *runner',
    '    timeout-minutes: 5',
    '  third: *first',
  ].join('\n');
  expect(lines(CI, text)).toEqual([]);
});

test.each([
  ['ubuntu-latest', '    runs-on: ubuntu-latest', '"ubuntu-latest"'],
  ['another ubuntu', '    runs-on: ubuntu-22.04', '"ubuntu-22.04"'],
  ['macos', '    runs-on: macos-latest', '"macos-latest"'],
  ['a matrix expression', `    runs-on: ${expression('matrix.os')}`, `"${expression('matrix.os')}"`],
  [
    'the fork ternary (shortened in the report)',
    `    runs-on: ${expression("github.event.pull_request.head.repo.fork && 'ubuntu-24.04' || 'self-hosted'")}`,
    `"${expression("github.event.pull_request.head.repo.fork && 'ubuntu-24.04' || 'self-host").slice(0, -3)}...`,
  ],
  ['self-hosted alone', '    runs-on: self-hosted', '"self-hosted"'],
  ['lower-case labels', '    runs-on: [self-hosted, linux, x64]', '["self-hosted","linux","x64"]'],
  ['a shorter list', '    runs-on: [self-hosted, Linux]', '["self-hosted","Linux"]'],
  ['a longer list', '    runs-on: [self-hosted, Linux, X64, gpu, big]', '["self-hosted","Linux","X64","gpu","big"]'],
  ['another custom label', '    runs-on: [self-hosted, Linux, X64, gpu]', '["self-hosted","Linux","X64","gpu"]'],
  [
    'the retired cla-ci label',
    '    runs-on: [self-hosted, Linux, X64, cla-ci]',
    '["self-hosted","Linux","X64","cla-ci"]',
  ],
  ['the labels in another order', '    runs-on: [Linux, self-hosted, X64]', '["Linux","self-hosted","X64"]'],
  ['ubuntu-24.04 in a list', '    runs-on: [ubuntu-24.04]', '["ubuntu-24.04"]'],
  ['the group form', '    runs-on:\n      group: default', '{"group":"default"}'],
  ['the labels form', '    runs-on:\n      labels: [self-hosted]', '{"labels":["self-hosted"]}'],
  ['a trailing space', '    runs-on: "ubuntu-24.04 "', '"ubuntu-24.04 "'],
  ['a non-string label', '    runs-on: [self-hosted, Linux, 64]', '["self-hosted","Linux",64]'],
  ['a number', '    runs-on: 24', '24'],
  ['an empty value', '    runs-on:', 'null'],
  ['no runs-on at all', '    name: no runner', 'nothing'],
])('R1 rejects %s', (_what, runsOn, shown) => {
  expect(lines(CI, workflow({ job: `${runsOn}\n    timeout-minutes: 5` }))).toEqual([
    `${CI}: job "build": R1 ${R1_MESSAGE}, found ${shown}`,
  ]);
});

test.each([
  ['ubuntu-24.04', 'ubuntu-24.04', []],
  ['the self-hosted list', SELF, ['R2']],
  ['ubuntu-latest', 'ubuntu-latest', ['R2']],
  ['an expression', expression('matrix.os'), ['R2']],
])('R2 in release, scorecard and CodeQL files: %s gives %j', (_what, runner, rules) => {
  const text = workflow({ job: `    runs-on: ${runner}\n    timeout-minutes: 5` });
  for (const file of [
    RELEASE,
    '.github/workflows/release.yaml',
    '.github/workflows/scorecard.yml',
    '.github/workflows/scorecard.yaml',
    '.github/workflows/Release.YML',
    CODEQL,
    '.github/workflows/codeql.yaml',
    '.github/workflows/CodeQL.YML',
  ]) {
    expect(lines(file, text).map((line) => /: (R\d) /.exec(line)?.[1])).toEqual(rules);
  }
});

test.each([
  ['release-please.yml'],
  ['release-notes.yml'],
  ['prerelease.yml'],
  ['publish-release.yaml'],
  ['scorecards.yml'],
  ['Scorecard-Weekly.YML'],
  ['codeql-analysis.yml'],
  ['advanced-CodeQL.YAML'],
])('R2 also applies when release, scorecard or codeql is only part of the name: %s', (name) => {
  const text = workflow({ job: `    runs-on: ${SELF}\n    timeout-minutes: 5` });
  expect(lines(`.github/workflows/${name}`, text).map((line) => /: (R\d) /.exec(line)?.[1])).toEqual(['R2']);
});

test.each([['ci.yml'], ['deploy.yml'], ['relay.yaml']])('R2 leaves %s alone', (name) => {
  const text = workflow({ job: `    runs-on: ${SELF}\n    timeout-minutes: 5` });
  expect(lines(`.github/workflows/${name}`, text)).toEqual([]);
});

test.each([
  ['a string', 'on: pull_request_target', ['pull_request_target']],
  ['a list', 'on: [push, pull_request_target]', ['pull_request_target']],
  ['a block list', 'on:\n  - workflow_run', ['workflow_run']],
  ['a mapping', 'on:\n  pull_request_target:\n    types: [opened]', ['pull_request_target']],
  [
    'workflow_run with workflows',
    'on:\n  workflow_run:\n    workflows: [CI]\n    types: [completed]',
    ['workflow_run'],
  ],
  ['both', 'on: [workflow_run, pull_request_target]', ['workflow_run', 'pull_request_target']],
  ['another case', 'on: Pull_Request_Target', ['Pull_Request_Target']],
])('R3 rejects the trigger as %s', (_what, on, names) => {
  const result = lines(CI, workflow({ on }));
  expect(result).toEqual(names.map((name) => `${CI}: workflow: R3 trigger ${name} is forbidden`));
});

test.each([
  ['pull_request'],
  ['[push, pull_request, workflow_dispatch]'],
  ['\n  push:\n    branches: [main]\n  schedule:\n    - cron: "0 3 * * 1"'],
  ['{ pull_request: { paths: ["pull_request_target"] } }'],
  [''],
])('R3 accepts the triggers %j', (on) => {
  expect(lines(CI, workflow({ on: `on: ${on}` }))).toEqual([]);
});

test.each([
  ['missing', '    runs-on: ubuntu-24.04', 'nothing'],
  ['zero', '    runs-on: ubuntu-24.04\n    timeout-minutes: 0', '0'],
  ['negative', '    runs-on: ubuntu-24.04\n    timeout-minutes: -5', '-5'],
  ['a string', '    runs-on: ubuntu-24.04\n    timeout-minutes: "15"', '"15"'],
  [
    'an expression',
    `    runs-on: ubuntu-24.04\n    timeout-minutes: ${expression('vars.T')}`,
    `"${expression('vars.T')}"`,
  ],
  ['empty', '    runs-on: ubuntu-24.04\n    timeout-minutes:', 'null'],
  ['just above the cap', '    runs-on: ubuntu-24.04\n    timeout-minutes: 61', '61'],
  ["GitHub's default for hosted runners", '    runs-on: ubuntu-24.04\n    timeout-minutes: 360', '360'],
  ['absurdly large', '    runs-on: ubuntu-24.04\n    timeout-minutes: 100000', '100000'],
  ['infinite', '    runs-on: ubuntu-24.04\n    timeout-minutes: .inf', 'null'],
  ['not a number', '    runs-on: ubuntu-24.04\n    timeout-minutes: .nan', 'null'],
])('R4 rejects a timeout-minutes that is %s', (_what, job, shown) => {
  expect(lines(CI, workflow({ job }))).toEqual([
    `${CI}: job "build": R4 timeout-minutes must be a positive number of at most 60, found ${shown}`,
  ]);
});

test.each([['1'], ['15'], ['0.5'], ['60']])('R4 accepts timeout-minutes: %s', (minutes) => {
  expect(lines(CI, workflow({ job: `    runs-on: ubuntu-24.04\n    timeout-minutes: ${minutes}` }))).toEqual([]);
});

// The one job with a longer cap (E20-S04): each shard of the mutation job repeats Stryker's initial run of the whole server
// suite, up to 240 minutes for the biggest shard on the slowest runner (stryker.config.mjs), plus the mutants. The cap is named
// by file and job, so nothing else gets it.
const LONG = '.github/workflows/mutation.yml';
const OTHER = '.github/workflows/other.yml';
const timeout = (minutes: string) => `    runs-on: ${SELF}\n    timeout-minutes: ${minutes}`;
const tooLong = (file: string, id: string, cap: number, found: string) =>
  `${file}: job "${id}": R4 timeout-minutes must be a positive number of at most ${cap}, found ${found}`;

test.each([['61'], ['180'], ['300']])(
  'R4 accepts timeout-minutes: %s for the mutation job of mutation.yml',
  (minutes) => {
    expect(lines(LONG, workflow({ id: 'mutation', job: timeout(minutes) }))).toEqual([]);
  },
);

test.each([['301'], ['360'], ['0'], ['-1'], ['"300"']])(
  'R4 rejects timeout-minutes: %s for the mutation job of mutation.yml, at most 300',
  (minutes) => {
    expect(lines(LONG, workflow({ id: 'mutation', job: timeout(minutes) }))).toEqual([
      tooLong(LONG, 'mutation', 300, minutes),
    ]);
  },
);

test.each([['61'], ['300']])(
  'R4 holds every other job of mutation.yml, and a job named mutation in another file, to 60 even at timeout-minutes: %s',
  (minutes) => {
    expect(lines(LONG, workflow({ id: 'build', job: timeout(minutes) }))).toEqual([
      tooLong(LONG, 'build', 60, minutes),
    ]);
    expect(lines(CI, workflow({ id: 'mutation', job: timeout(minutes) }))).toEqual([
      tooLong(CI, 'mutation', 60, minutes),
    ]);
    expect(lines(OTHER, workflow({ id: 'mutation', job: timeout(minutes) }))).toEqual([
      tooLong(OTHER, 'mutation', 60, minutes),
    ]);
  },
);

test('R4 and R1 are both reported, once each', () => {
  expect(lines(CI, workflow({ job: '    runs-on: ubuntu-latest' })).map((line) => /: (R\d) /.exec(line)?.[1])).toEqual([
    'R1',
    'R4',
  ]);
});

// R6 (release.yml): a job may call a reusable workflow, and only one of this directory.
const R6_TAIL =
  'job-level uses must name a workflow file of this directory (./.github/workflows/<name>.yml or .yaml, no @ref, no ..)';
const calling = (uses: string, extra = '') => workflow({ job: `    uses: ${uses}\n${extra}` });
/** What the report shows for the value of `uses:` in this YAML text. */
function shownUses(text: string): string {
  const parsed: unknown = parse(`uses: ${text}`);
  return JSON.stringify(isMapping(parsed) ? parsed['uses'] : undefined);
}
const rejectedUses = (file: string, shown: string, id = 'build') =>
  `${file}: job "${id}": R6 ${R6_TAIL}, found ${shown}`;

test.each([
  ['a name with a dot', './.github/workflows/ci.yml'],
  ['one letter', './.github/workflows/a.yml'],
  ['the .yaml extension', './.github/workflows/mutation.yaml'],
  ['digits, underscore, hyphen and dots', './.github/workflows/My-flow_2.v1.yml'],
  ['a name starting with a dot', './.github/workflows/.hidden.yml'],
  ['a quoted value', '"./.github/workflows/integration.yml"'],
])('R6 accepts a job that calls %s, in any file and on any runner policy', (_what, uses) => {
  expect(lines(CI, calling(uses))).toEqual([]);
  expect(lines(RELEASE, calling(uses))).toEqual([]);
});

test.each([
  ['a workflow of another repository, pinned to a SHA', 'owner/repo/.github/workflows/x.yml@0123456789abcdef'],
  ['a workflow of another repository without a ref', 'owner/repo/.github/workflows/x.yml'],
  ['a workflow of this repository with a ref', './.github/workflows/x.yml@main'],
  ['a workflow of this repository with a SHA', './.github/workflows/x.yml@0123456789abcdef'],
  ['a path with a parent directory', './.github/workflows/../x.yml'],
  ['a path that leaves the directory', './.github/workflows/../../x.yml'],
  ['a name with two dots in a row', './.github/workflows/a..b.yml'],
  ['a name that is only dots before the extension', './.github/workflows/..yml'],
  ['a path without the leading ./', '.github/workflows/x.yml'],
  ['a path under another prefix', 'owner/repo./.github/workflows/x.yml'],
  ['a path under another directory', './.github/other/x.yml'],
  ['a path that only looks like .github', './xgithub/workflows/x.yml'],
  ['a path that only looks like workflows', './.github/workflowsx/x.yml'],
  ['a file in a subdirectory', './.github/workflows/sub/x.yml'],
  ['another extension', './.github/workflows/x.json'],
  ['an upper-case extension', './.github/workflows/x.YML'],
  ['a name that is only an extension', './.github/workflows/.yml'],
  ['an extension without a dot', './.github/workflows/xyml'],
  ['a space in the name', '"./.github/workflows/x y.yml"'],
  ['a trailing newline', '"./.github/workflows/x.yml\\n"'],
  ['an image', 'docker://alpine:3'],
  ['an empty string', '""'],
])('R6 rejects a job that calls %s', (_what, uses) => {
  const shown = shownUses(uses);
  expect(lines(CI, calling(uses))).toEqual([rejectedUses(CI, shown)]);
  expect(lines(RELEASE, calling(uses))).toEqual([rejectedUses(RELEASE, shown)]);
});

test.each([
  ['a number', '24', '24'],
  ['a boolean', 'true', 'true'],
  ['nothing', '', 'null'],
  ['a list', '[./.github/workflows/x.yml]', '["./.github/workflows/x.yml"]'],
  ['a mapping', '{ path: ./.github/workflows/x.yml }', '{"path":"./.github/workflows/x.yml"}'],
])('R6 rejects a job-level uses that is %s, not a string', (_what, uses, shown) => {
  expect(lines(CI, calling(uses))).toEqual([rejectedUses(CI, shown)]);
});

test('R6 names the job, and every calling job of a file is judged on its own', () => {
  const text = [
    'on: push',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  good:',
    '    uses: ./.github/workflows/ci.yml',
    '  bad:',
    '    uses: owner/repo/.github/workflows/x.yml@main',
    '  worse:',
    '    uses: ./.github/workflows/../x.yml',
  ].join('\n');
  expect(lines(CI, text)).toEqual([
    rejectedUses(CI, '"owner/repo/.github/workflows/x.yml@main"', 'bad'),
    rejectedUses(CI, '"./.github/workflows/../x.yml"', 'worse'),
  ]);
});

test('a calling job gets no R1, R2, R4 or R7: it has no runs-on, no timeout-minutes and no container of its own', () => {
  const uses = '    uses: ./.github/workflows/ci.yml\n    needs: [a, b]\n    with:\n      x: 1\n    secrets: inherit\n';
  expect(lines(CI, workflow({ job: uses }))).toEqual([]);
  // Even the fields that would be violations in an ordinary job: GitHub itself rejects them on a call.
  const odd = `${uses}    runs-on: ubuntu-latest\n    timeout-minutes: 0\n    container: node:24\n    services:\n      db:\n        image: x\n`;
  for (const file of [CI, RELEASE, '.github/workflows/mutation.yml']) {
    expect(lines(file, workflow({ job: odd }))).toEqual([]);
  }
});

test('a calling job is still held to R5: its permissions stay inside the allowed set', () => {
  const uses = '    uses: ./.github/workflows/ci.yml\n';
  expect(lines(CI, workflow({ job: `${uses}    permissions:\n      actions: read\n      contents: read\n` }))).toEqual(
    [],
  );
  expect(lines(CI, workflow({ job: `${uses}    permissions:\n      contents: write\n` }))).toEqual([
    `${CI}: job "build": R5 permission contents: "write" is not allowed`,
  ]);
  // R6 and R5 are both reported, R6 first.
  const both = `    uses: owner/repo/.github/workflows/x.yml@v1\n    permissions: write-all\n`;
  expect(lines(CI, workflow({ job: both }))).toEqual([
    rejectedUses(CI, '"owner/repo/.github/workflows/x.yml@v1"'),
    `${CI}: job "build": R5 permissions must be a mapping, found "write-all"`,
  ]);
});

const R7_TAIL =
  'is not supported by this guard: start containers through scripts/ci/ (random loopback port, docs/ci-runners.md)';

test.each([
  ['an image', '    container: node:24', ['container']],
  [
    'a privileged container with a bind mount',
    '    container:\n      image: node:24\n      options: --privileged -v /:/host',
    ['container'],
  ],
  [
    'a service with a fixed well-known port',
    '    services:\n      db:\n        image: postgres:19\n        ports: ["5432:5432"]',
    ['services'],
  ],
  ['both', '    container: node:24\n    services:\n      db:\n        image: postgres:19', ['container', 'services']],
  ['an empty value', '    services:', ['services']],
])('R7 rejects a job with %s, on any runner', (_what, extra, keys) => {
  for (const runner of ['ubuntu-24.04', SELF]) {
    const job = `    runs-on: ${runner}\n    timeout-minutes: 5\n${extra}`;
    expect(lines(CI, workflow({ job }))).toEqual(
      keys.map((key) => `${CI}: job "build": R7 job-level ${key} ${R7_TAIL}`),
    );
  }
});

test('R7 does not look at steps', () => {
  const steps = '    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    steps:\n      - run: echo container services';
  expect(lines(CI, workflow({ job: steps }))).toEqual([]);
});

const ROUTING = expression(
  "github.event.pull_request.user.login == 'dependabot[bot]' && 'dependabot-ci' || 'ubuntu-24.04'",
);
const routedJob = (runsOn: string) => workflow({ job: `    runs-on: "${runsOn}"\n    timeout-minutes: 5` });

test.each(['.github/workflows/pr.yml', '.github/workflows/pr-agent.yml', CODEQL])(
  'the Dependabot routing expression is accepted in %s',
  (file) => {
    expect(lines(file, routedJob(ROUTING))).toEqual([]);
  },
);

test.each([
  [CI, 'R1'],
  [RELEASE, 'R2'],
  ['.github/workflows/scorecard.yml', 'R2'],
  ['.github/workflows/codeql-analysis.yml', 'R2'],
  ['.github/workflows/other.yml', 'R1'],
])('the Dependabot routing expression is refused in %s', (file, rule) => {
  expect(lines(file, routedJob(ROUTING))).toEqual([expect.stringContaining(`${rule} runs-on must be`)]);
});

test.each([
  ['another label', ROUTING.replace('dependabot-ci', 'cla-ci')],
  ['another test', ROUTING.replace("== 'dependabot[bot]'", "!= 'dependabot[bot]'")],
  ['another fallback', ROUTING.replace('ubuntu-24.04', 'ubuntu-latest')],
])('a routing expression with %s is refused', (_what, runsOn) => {
  expect(lines('.github/workflows/pr.yml', routedJob(runsOn))).toEqual([expect.stringContaining('R1 runs-on must be')]);
});

const PR_AGENT_FILE = '.github/workflows/pr-agent.yml';
// Built from parts: scripts/docker/no-publication.test.ts fails on the permission to write packages anywhere under scripts/.
const EXTRA = 'packages';
const REVIEW_CALL = 'Axiumine/qodo-stack/.github/workflows/pr-agent-review.yml@v1';
const WRITES = '      contents: read\n      issues: write\n      pull-requests: write';
const review = (uses = REVIEW_CALL, writes = WRITES, id = 'pr-agent', permissions = 'permissions: {}') =>
  workflow({ id, permissions, job: `    permissions:\n${writes}\n    uses: ${uses}` });

test('the review call of pr-agent.yml passes with its permissions and an empty top level', () => {
  expect(lines(PR_AGENT_FILE, review())).toEqual([]);
});

test.each([
  ['in another file', '.github/workflows/ci.yml', review()],
  ['under another job name', PR_AGENT_FILE, review(REVIEW_CALL, WRITES, 'other')],
  ['at another tag', PR_AGENT_FILE, review(REVIEW_CALL.replace('@v1', '@v2'))],
  ['on a branch', PR_AGENT_FILE, review(REVIEW_CALL.replace('@v1', '@main'))],
  ['of another workflow', PR_AGENT_FILE, review(REVIEW_CALL.replace('pr-agent-review', 'other'))],
])('the same call %s is refused (R6) and gets no write permission (R5)', (_what, file, text) => {
  const report = lines(file, text).join('\n');
  expect(report).toContain('R6 job-level uses must name');
  expect(report).toContain('R5 permission issues: "write" is not allowed');
  expect(report).toContain('R5 permission pull-requests: "write" is not allowed');
});

test.each([
  [
    'contents: write',
    'permission contents: "write" is not allowed',
    WRITES.replace('contents: read', 'contents: write'),
  ],
  ['one more write', `permission ${EXTRA}: "write" is not allowed`, `${WRITES}\n      ${EXTRA}: write`],
])('the review call may not hold %s', (_what, message, writes) => {
  expect(lines(PR_AGENT_FILE, review(REVIEW_CALL, writes))).toEqual([expect.stringContaining(message)]);
});

test('a job with steps in pr-agent.yml gets no write permission, whatever its name', () => {
  const job = `    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    permissions:\n      issues: write`;
  const text = workflow({ id: 'pr-agent', permissions: 'permissions: {}', job });
  expect(lines(PR_AGENT_FILE, text)).toEqual([expect.stringContaining('R5 permission issues: "write" is not allowed')]);
});

test.each([
  ['an empty one in another file', CI, 'permissions: {}'],
  ['a write in pr-agent.yml', PR_AGENT_FILE, 'permissions:\n  issues: write'],
])('the top-level permissions exemption does not cover %s', (_what, file, permissions) => {
  expect(lines(file, workflow({ permissions }))).not.toEqual([]);
});

const LAN = '[self-hosted, Linux, X64, lan]';
const LAN_PLACES = [
  ['.github/workflows/integration.yml', 'postgres'],
  ['.github/workflows/candidate.yml', 'postgres-parity'],
  ['.github/workflows/candidate.yml', 'server-soak'],
] as const;
const onRunner = (id: string, runsOn: string) =>
  workflow({ id, job: `    runs-on: ${runsOn}\n    timeout-minutes: 30` });

test.each(LAN_PLACES)('%s job %s asks for a runner with `lan` (or the break-glass ubuntu-24.04)', (file, id) => {
  expect(lines(file, onRunner(id, LAN))).toEqual([]);
  expect(lines(file, onRunner(id, 'ubuntu-24.04'))).toEqual([]);
  expect(lines(file, onRunner(id, SELF))).toEqual([expect.stringContaining(`R1 runs-on must be`)]);
});

test.each([
  ['another job of the same file', '.github/workflows/candidate.yml', 'semgrep'],
  ['the same job name in another file', CI, 'postgres'],
])('the `lan` list is refused for %s', (_what, file, id) => {
  expect(lines(file, onRunner(id, LAN))).toEqual([expect.stringContaining('R1 runs-on must be')]);
});
