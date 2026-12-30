// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { expression, findOnPath, readText, writeExecutable } from '../ci/lib/test-support.ts';
import { checkWorkflow } from '../ci/lib/workflow-guard.ts';
import { tempDir } from '../code-caps/test-support.ts';
import { compareNames } from '../code-caps/types.ts';
import {
  CANDIDATE_WORKFLOW,
  CI_WORKFLOWS,
  ciJob,
  ciJobs,
  ciTextOnSharedRunners,
  repoText,
  withoutQodanaJob,
} from '../semgrep-rules/test-support.ts';
import { yamlOf } from '../trivy-gate/test-support.ts';

// E20-S08: the `qodana` job of .github/workflows/candidate.yml. The job is a check of every release that fails closed: a
// token that cannot be read is red, never skipped. It waits for no job and has no condition (a job that needs another is skipped when that
// one fails, and a skipped job counts as a pass), and no step but the SARIF upload is conditional. The step with
// shell logic runs for real in bash (token-gate.test.ts); here are the job's place in the runner policy (docs/ci-runners.md),
// its steps, its pins and the one place where a secret may appear.

const job = ciJob('qodana');
const ciText = repoText(CANDIDATE_WORKFLOW);
// The text of the job itself: from its key to the end of the file (the job is the last one).
const jobText = ciText.slice(ciText.indexOf('\n  qodana:\n'));
const GATE = 'Read the Qodana token from Infisical (fail closed)';
const SCAN = 'Qodana scan';
const UPLOAD = 'Upload the Qodana findings (SARIF)';
const UPLOAD_CONDITION = expression("always() && steps.scan.outcome != 'skipped'");
const PICK_STEP = 'Pick the Qodana container user';

function step(name: string) {
  const found = job.steps.find((candidate) => candidate.name === name);
  if (found === undefined) {
    throw new Error(`the qodana job has no step ${name}`);
  }
  return found;
}

const workflow = z
  .object({
    on: z.record(z.string(), z.unknown()),
    jobs: z.record(z.string(), z.record(z.string(), z.unknown())),
  })
  .parse(yamlOf(CANDIDATE_WORKFLOW));
const linter = z.object({ linter: z.string() }).parse(yamlOf('qodana.yaml')).linter;

test('the job is named qodana, waits for no job, runs on the CI server and has a timeout', () => {
  expect(job.name).toBe('qodana');
  expect(job.needs).toBeUndefined();
  expect(job['runs-on']).toBe('runner4');
  expect(job['timeout-minutes']).toBe(30);
});

test('the job asks for contents: read and an identity token for Infisical, has no condition and no job-level variable', () => {
  expect(job.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
  expect(ciText).toMatch(/^permissions:\n {2}contents: read\n/m);
  // A job that is skipped counts as a pass for the workflow that calls it: with no `needs` and no `if` nothing can skip it,
  // and scripts/ci-contract keeps it so.
  expect(job.if).toBeUndefined();
  expect(job.env).toBeUndefined();
});

test('the job has no container, no services and no environment, so rule R7 is met', () => {
  expect(Object.keys(workflow.jobs['qodana'] ?? {}).sort(compareNames)).toEqual([
    'name',
    'permissions',
    'runs-on',
    'steps',
    'timeout-minutes',
  ]);
});

test('the runner guard accepts candidate.yml, and no job of it runs on a GitHub-hosted runner', () => {
  expect(checkWorkflow(CANDIDATE_WORKFLOW, yamlOf(CANDIDATE_WORKFLOW))).toEqual([]);
  const hosted = Object.entries(workflow.jobs).filter(([, each]) => each['runs-on'] === 'ubuntu-24.04');
  expect(hosted).toEqual([]);
});

test('only a release or a run by hand runs Qodana: no pull request, and so no fork, ever reaches the job or its secret', () => {
  expect(ciJobs().filter(([id]) => id === 'qodana')).toHaveLength(1);
  expect(Object.keys(workflow.on).sort(compareNames)).toEqual(['workflow_call', 'workflow_dispatch']);
  expect(workflow.on['workflow_call']).toEqual({
    secrets: { INFISICAL_URL: { required: true }, INFISICAL_CA_CERTS: { required: true } },
  });
});

test('the steps are the preflight, the checkout, the token read, the standard setup, the scan and the SARIF upload, in that order', () => {
  expect(job.steps.map((each) => each.name)).toEqual([
    'Preflight (runner capabilities)',
    'Keep tool state in the runner temp directory',
    'Check out the repository',
    GATE,
    'Set up Node.js (version from .nvmrc)',
    'Enable Corepack',
    'Install dependencies',
    PICK_STEP,
    SCAN,
    UPLOAD,
  ]);
  expect(step(SCAN).id).toBe('scan');
  expect(step('Install dependencies').run).toBe('yarn install --immutable --mode=skip-build');
  expect(step('Check out the repository').with).toMatchObject({ 'persist-credentials': false, clean: true });
});

test('fail closed and nothing conditional: the token is read before any install, only the SARIF upload has an `if`, and nothing fails softly', () => {
  // The reader is a file of the repository, so the checkout comes first; no dependency is fetched before the token is there.
  expect(job.steps[3]?.name).toBe(GATE);
  for (const each of job.steps) {
    // The SARIF upload also runs after a failed scan, which is when the findings are wanted, and never when the scan
    // did not run (the gate failed, or an earlier step did). Every other step runs only after the ones before it succeeded.
    expect(each.if).toBe(each.name === UPLOAD ? UPLOAD_CONDITION : undefined);
  }
  expect(job.steps.filter((each) => each['continue-on-error'] !== undefined)).toEqual([]);
  expect(job.steps.filter((each) => (each.run ?? '').includes('${{'))).toEqual([]);
  // The raw text of the job, so that no spelling of a soft failure hides in a key the parser does not model. There is no
  // job-level `if` or `needs`, and no step reads an output of a gate step any more.
  expect(jobText).not.toContain('continue-on-error');
  expect(jobText).not.toContain('|| true');
  expect(jobText).not.toMatch(/^ {4}(if|needs):/m);
  expect(jobText).not.toMatch(/steps\.gate|outputs\.available/);
});

test('the SARIF upload runs only when the scan ran, and then also after its failure, and it only warns for a missing file', () => {
  expect(step(SCAN).id).toBe('scan');
  expect(step(UPLOAD).if).toBe(UPLOAD_CONDITION);
  expect(step(UPLOAD).with).toMatchObject({ 'if-no-files-found': 'warn', name: 'qodana-sarif' });
});

test('every action is pinned to a full commit SHA with its version in a comment', () => {
  const used = job.steps.flatMap((each) => (each.uses === undefined ? [] : [each.uses]));
  expect(used.map((each) => each.split('@')[0])).toEqual([
    'actions/checkout',
    'actions/setup-node',
    'JetBrains/qodana-action',
    'actions/upload-artifact',
  ]);
  for (const each of used) {
    expect(each).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  }
  expect(ciText).toMatch(/uses: JetBrains\/qodana-action@[0-9a-f]{40} # v2026\.\d+\.\d+$/m);
});

test('the scan runs the Qodana action for the whole project: no pull request mode, comment, upload or pushed fix', () => {
  const scan = step(SCAN);
  expect(scan.uses).toMatch(/^JetBrains\/qodana-action@/);
  expect(scan.with).toMatchObject({
    'pr-mode': false,
    'post-pr-comment': false,
    'upload-result': false,
    'push-fixes': 'none',
  });
  expect(scan.with?.['use-annotations']).toBe(false);
});

test('the linter image is the tag of qodana.yaml and also pinned by digest in the workflow', () => {
  const args = String(step(SCAN).with?.['args']);
  expect(args).toMatch(
    /^--linter jetbrains\/qodana-js:2026\.\d+@sha256:[0-9a-f]{64} \$\{\{ steps\.qodana-user\.outputs\.args }}$/,
  );
  expect(args.startsWith(`--linter ${linter}@sha256:`)).toBe(true);
});

test('Qodana gets no coverage report: no stage uploads one and nothing is downloaded into .qodana', () => {
  expect(job.steps.filter((each) => (each.uses ?? '').includes('download-artifact'))).toEqual([]);
  expect(CI_WORKFLOWS.filter((file) => /coverage-lcov|code-coverage|lcov\.info/.test(repoText(file)))).toEqual([]);
});

test('the way to Infisical is on the read step only, the token on the scan step only, and no other secret is used', () => {
  const uses = CI_WORKFLOWS.flatMap((file) =>
    [...repoText(file).matchAll(/\$\{\{ secrets\.(\w+)/g)].map((match) => match[1]),
  );
  expect(uses).toEqual(['INFISICAL_URL', 'INFISICAL_CA_CERTS']);
  expect(step(GATE).id).toBe('token');
  expect(step(GATE).env).toEqual({
    INFISICAL_URL: expression('secrets.INFISICAL_URL'),
    INFISICAL_CA_CERTS: expression('secrets.INFISICAL_CA_CERTS'),
    INFISICAL_IDENTITY_ID: expression('vars.INFISICAL_IDENTITY_ID'),
    INFISICAL_PROJECT_ID: expression('vars.INFISICAL_PROJECT_ID'),
    INFISICAL_ENVIRONMENT: expression('vars.INFISICAL_ENVIRONMENT'),
    REPOSITORY_FOLDER: '/cla-gate',
  });
  expect(step(SCAN).env).toEqual({ QODANA_TOKEN: expression('steps.token.outputs.token') });
  expect(job.steps.filter((each) => each.env !== undefined).map((each) => each.name)).toEqual([GATE, SCAN]);
});

test('every other job of the CI workflows sees no secret: the workflows without the qodana job name none', () => {
  const shared = ciTextOnSharedRunners();
  expect(shared).not.toMatch(/\$\{\{\s*secrets\./);
  expect(shared).not.toContain('\n  qodana:\n');
  for (const id of [
    'static',
    'coverage-shard',
    'coverage',
    'postgres',
    'postgres-parity',
    'server-soak',
    'semgrep',
    'trivy',
    'mutation',
    'e2e',
    'leaks',
  ]) {
    expect(shared).toContain(`\n  ${id}:\n`);
  }
});

test('the helper that cuts the job out stops at the next job, or at the end of the file', () => {
  const token = expression('secrets.T');
  const middle = `jobs:\n  a:\n    x: 1\n  qodana:\n    secrets: ${token}\n  # next\n  b:\n    y: 2\n`;
  // The comment lines between the two job keys go with the cut job: they are above the next job, not part of it.
  expect(withoutQodanaJob(middle)).toBe('jobs:\n  a:\n    x: 1\n  b:\n    y: 2\n');
  expect(withoutQodanaJob('jobs:\n  a:\n    x: 1\n  qodana:\n    z: 3\n')).toBe('jobs:\n  a:\n    x: 1');
  expect(withoutQodanaJob('jobs:\n  a:\n    x: 1\n')).toBe('jobs:\n  a:\n    x: 1\n');
});

test('the workflow comment records where the job runs, and that it is a check of every release that fails closed', () => {
  const header = ciText.slice(0, ciText.indexOf('\nname: Candidate'));
  expect(header).toContain('`qodana` (E20-S08) is the one job that holds a secret (QODANA_TOKEN)');
  expect(header).toContain('literal `runner4`');
  expect(header).toContain('release.yml calls this file');
  const comment = ciText.slice(ciText.lastIndexOf('# E20-S08: Qodana'), ciText.indexOf('\n  qodana:\n'));
  expect(comment).toContain('a check of every release that fails closed');
  expect(comment).toContain('the job reads from Infisical');
  expect(comment).toContain('release.yml hands to this file');
  expect(comment).toContain('Infisical does not answer a GitHub-hosted runner');
  expect(comment).toContain('a skipped job counts as a pass, which would make the gate fake');
  expect(comment).toContain('has no `needs` and no `if`');
  // The old wording said the opposite: an optional check that a missing token skips and leaves green.
  for (const old of [
    'optional',
    'never a required check',
    'maintainer-side',
    'ends green',
    'never blocked',
    'required check',
  ]) {
    expect(comment).not.toContain(old);
  }
});

test('qodana.yaml says the same: a check of every release that fails closed, never skipped', () => {
  const text = repoText('qodana.yaml');
  expect(text).toContain('Qodana is a check of every release that fails closed');
  expect(text).toContain('never skipped');
  expect(text).not.toMatch(/optional|never a required check|skips itself/);
});

/** Runs the step that picks the container user in bash with a stub `docker`, and returns its exit code and its output. */
function pickContainerAccount(securityOptions: string, code = 0) {
  const bin = tempDir();
  const output = path.join(bin, 'output');
  writeExecutable(path.join(bin, 'docker'), `#!/bin/sh\nprintf '%s\\n' '${securityOptions}'\nexit ${code}\n`);
  writeExecutable(output, '');
  const result = spawnSync(
    findOnPath('bash'),
    ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step(PICK_STEP).run ?? ''],
    {
      cwd: bin,
      env: { PATH: `${bin}:/usr/bin:/bin`, GITHUB_OUTPUT: output },
      encoding: 'utf8',
    },
  );
  return { code: result.status, output: readText(output) };
}

// A rootless daemon maps the container's root to the runner user, the only uid that can write the mounted results folder.
test('the scan runs as 0:0 on a rootless daemon, and as the default user on a rootful one', () => {
  expect(pickContainerAccount('[name=seccomp,profile=builtin name=rootless]')).toEqual({
    code: 0,
    output: 'args=--user 0:0\n',
  });
  expect(pickContainerAccount('[name=apparmor name=seccomp,profile=builtin]')).toEqual({ code: 0, output: '' });
});

test('a daemon that cannot be asked fails the step instead of picking a user', () => {
  expect(pickContainerAccount('', 1).code).not.toBe(0);
});
