// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { expect, test } from 'vitest';
import { tempDir } from '../code-caps/test-support.ts';
import { ciJobs } from '../semgrep-rules/test-support.ts';
import { exists, findOnPath, readText, writeExecutable } from './lib/test-support.ts';

// Runs the "Keep tool state" and "Enable Corepack" steps of the CI workflows (.github/workflows/ci.yml, integration.yml,
// candidate.yml and mutation.yml) for real, in bash, against a stub npm: the shared runner user's home directory, /tmp
// and the tool-cache Node must stay untouched.

const jobs = new Map(ciJobs());

function script(job: string, step: string): string {
  const run = jobs.get(job)?.steps.find((candidate) => candidate.name === step)?.run;
  if (run === undefined) {
    throw new Error(`job ${job} has no step ${step}`);
  }
  return run;
}

/** A runner's temp directory, the two files the runner provides, and a stub npm that records what it was asked to do. */
function runner(extra: Readonly<Record<string, string>> = {}) {
  const temp = tempDir();
  const bin = tempDir();
  const files = { env: path.join(temp, 'github-env'), path: path.join(temp, 'github-path') };
  const log = path.join(bin, 'calls');
  const template = path.join(bin, 'corepack-template');
  writeExecutable(template, `#!/bin/sh\necho "corepack $*" >> '${log}'\n`);
  const npm = `#!/bin/sh\necho "npm $*" >> '${log}'\nmkdir -p "$4/bin"\ncp '${template}' "$4/bin/corepack"\n`;
  writeExecutable(path.join(bin, 'npm'), npm);
  const env = {
    PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`,
    RUNNER_TEMP: temp,
    GITHUB_ENV: files.env,
    GITHUB_PATH: files.path,
    ...extra,
  };
  const run = (text: string) =>
    spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', text], { env, encoding: 'utf8' });
  return { temp, files, log, run };
}

const JOBS = [
  ['static'],
  ['coverage-shard'],
  ['coverage'],
  ['postgres'],
  ['postgres-parity'],
  ['server-soak'],
  ['semgrep'],
  ['trivy'],
  ['e2e'],
  ['caddy'],
  ['container'],
  ['mutation'],
  ['leaks'],
  ['qodana'],
];

test.each(JOBS)('the %s job sends every tool directory to the runner temp directory', (job) => {
  const { temp, files, run } = runner();
  expect(run(script(job, 'Keep tool state in the runner temp directory')).status).toBe(0);
  expect(readText(files.env).trim().split('\n')).toEqual([
    `COREPACK_HOME=${temp}/corepack`,
    `YARN_GLOBAL_FOLDER=${temp}/yarn`,
    `npm_config_cache=${temp}/npm`,
    `XDG_DATA_HOME=${temp}/xdg-data`,
    `XDG_CACHE_HOME=${temp}/xdg-cache`,
    `TMPDIR=${temp}/tmp`,
  ]);
  expect(exists(path.join(temp, 'tmp'))).toBe(true);
});

test.each(JOBS)('the %s job installs Corepack into a prefix of its own and puts that prefix on the PATH', (job) => {
  const { temp, files, log, run } = runner();
  const result = run(script(job, 'Enable Corepack'));
  expect(result.status).toBe(0);
  const prefix = `${temp}/npm-global`;
  expect(readText(log).trim().split('\n')).toEqual([
    `npm install --global --prefix ${prefix} corepack@0.36.0`,
    `corepack enable --install-directory ${prefix}/bin`,
  ]);
  expect(readText(files.path)).toBe(`${prefix}/bin\n`);
});

// The workspace of a runner of the CI server outlives a run: a hook an earlier run installed would fail the next checkout.
test.each(JOBS)('the %s job removes the git hooks left in its workspace before the checkout', (job) => {
  const workspace = tempDir();
  const hooks = path.join(workspace, '.git', 'hooks');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a directory of this test's own temp workspace
  fs.mkdirSync(hooks, { recursive: true });
  writeExecutable(path.join(hooks, 'post-checkout'), '#!/bin/sh\nexit 1\n');
  const { run } = runner({ GITHUB_WORKSPACE: workspace });
  expect(run(script(job, 'Keep tool state in the runner temp directory')).status).toBe(0);
  expect(exists(hooks)).toBe(false);
  expect(exists(path.join(workspace, '.git'))).toBe(true);
});
