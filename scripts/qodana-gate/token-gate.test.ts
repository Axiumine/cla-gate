// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { expect, test } from 'vitest';
import { findOnPath } from '../ci/lib/test-support.ts';
import { ciJob } from '../semgrep-rules/test-support.ts';

// E20-S08: the step of the `qodana` job that holds shell logic, run for real in bash: it requires the token and fails closed.
// The variable is the one the workflow expression produces: HAS_TOKEN is the text 'true' or 'false'. The gate must never end
// green without a token: a job that is skipped, or ends green, would let a release go out without the scan. The
// job runs when release.yml calls candidate.yml and by hand only, so there is no fork pull request to tell apart.

const job = ciJob('qodana');
const GATE = 'Require QODANA_TOKEN';

function script(prefix: string): string {
  const found = job.steps.find((candidate) => candidate.name.startsWith(prefix))?.run;
  if (found === undefined) {
    throw new Error(`the qodana job has no run step starting with ${prefix}`);
  }
  return found;
}

/** Runs the gate step in bash, as the runner does (`set -e` and pipefail), with exactly the variables given. */
function gate(variables: Readonly<Record<string, string>>) {
  const result = spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script(GATE)], {
    env: { PATH: String(process.env['PATH']), ...variables },
    encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

/** The annotation lines of the output: the step prints exactly one, or nothing. */
function lines(out: string): string[] {
  return out.split('\n').filter((line) => line !== '');
}

test('with a token the gate passes, and the step says nothing', () => {
  expect(gate({ HAS_TOKEN: 'true' })).toEqual({ status: 0, out: '', err: '' });
});

test('no token: the step fails with one error annotation that names QODANA_TOKEN and says the job fails closed', () => {
  const result = gate({ HAS_TOKEN: 'false' });
  expect(result.status).toBe(1);
  expect(result.err).toBe('');
  expect(lines(result.out)).toHaveLength(1);
  expect(result.out).toMatch(/^::error title=Qodana token missing::the secret QODANA_TOKEN is empty or not visible /);
  expect(result.out).toContain('fails closed');
  expect(result.out).toContain('red instead of skipped');
  expect(result.out).not.toContain('Dependabot');
});

test.each([
  ['an empty value', ''],
  ['the word yes', 'yes'],
  ['the number one', '1'],
  ['a capital letter', 'True'],
  ['a trailing space', 'true '],
  ['a leading space', ' true'],
  ['a line end', 'true\n'],
])('a HAS_TOKEN that is not exactly true (%s) never counts as a token', (_what, value) => {
  const result = gate({ HAS_TOKEN: value });
  expect(result.status).toBe(1);
  expect(lines(result.out)).toHaveLength(1);
  expect(result.out).toMatch(/^::error title=Qodana token missing::/);
});

test('an unset variable is red with the same clear message, not "unbound variable" from set -u', () => {
  const result = gate({});
  expect(result.status).toBe(1);
  expect(result.err).toBe('');
  expect(lines(result.out)).toHaveLength(1);
  expect(result.out).toMatch(/^::error title=Qodana token missing::the secret QODANA_TOKEN /);
});

test('the step has no way to end green without a token: no notice, no output file, no soft exit', () => {
  const text = script(GATE);
  expect(text).not.toContain('::notice');
  expect(text).not.toContain('::warning');
  expect(text).not.toContain('GITHUB_OUTPUT');
  expect(text).not.toMatch(/exit 0|\|\| true/);
  // Every error path exits non-zero, so the number of `exit 1` equals the number of error annotations.
  expect(text.match(/::error/g)).toHaveLength(1);
  expect(text.match(/exit 1/g)).toHaveLength(1);
});
