// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { findOnPath, readText, writeExecutable } from '../ci/lib/test-support.ts';
import { tempDir } from '../code-caps/test-support.ts';
import { ciJob } from '../semgrep-rules/test-support.ts';

// E20-S08: the step of the `qodana` job that reads the token, run for real in bash with a stub `python3` in the place of the
// Infisical reader: it fails closed. The gate must never end green without a token: a job that is skipped, or ends green,
// would let a release go out without the scan. The job runs when release.yml calls candidate.yml and by hand only.

const job = ciJob('qodana');
const GATE = 'Read the Qodana token from Infisical';

function script(prefix: string): string {
  const found = job.steps.find((candidate) => candidate.name.startsWith(prefix))?.run;
  if (found === undefined) {
    throw new Error(`the qodana job has no run step starting with ${prefix}`);
  }
  return found;
}

/**
 * Runs the step in bash, as the runner does (`set -e` and pipefail). The stub `python3` notes its arguments, prints `value`
 * (without single quotes) and exits with `code`.
 */
function gate(value: string, code = 0) {
  const bin = tempDir();
  const output = path.join(bin, 'output');
  const asked = path.join(bin, 'asked');
  const stub = `#!/bin/sh\necho "$@" > '${asked}'\nprintf '%s' '${value}'\nexit ${code}\n`;
  writeExecutable(path.join(bin, 'python3'), stub);
  writeExecutable(output, '');
  const result = spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script(GATE)], {
    cwd: bin,
    env: { PATH: `${bin}:/usr/bin:/bin`, GITHUB_OUTPUT: output },
    encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout, output: readText(output), asked: readText(asked) };
}

/** The annotation lines of the output: the step prints exactly one. */
function lines(out: string): string[] {
  return out.split('\n').filter((line) => line !== '');
}

test('with a token the step masks it, then hands it on as its output and nothing else', () => {
  expect(gate('perm.Ab_1-9')).toEqual({
    status: 0,
    out: '::add-mask::perm.Ab_1-9\n',
    output: 'token=perm.Ab_1-9\n',
    asked: '-I .github/tools/read-infisical-secret.py QODANA_TOKEN\n',
  });
});

test('a reader that fails: one error annotation that says the job fails closed, and no output', () => {
  const result = gate('', 1);
  expect(result.status).toBe(1);
  expect(result.output).toBe('');
  expect(lines(result.out)).toHaveLength(1);
  expect(result.out).toMatch(/^::error title=Qodana token missing::QODANA_TOKEN could not be read from Infisical /);
  expect(result.out).toContain('fails closed');
  expect(result.out).toContain('red instead of skipped');
});

test.each([
  ['an empty value', ''],
  ['two words', 'one two'],
  ['a second line', 'first\nsecond'],
  ['an assignment', 'a=b'],
  ['a command', '$(id)'],
])('a value that is not one line of token characters (%s) is refused and never printed', (_what, value) => {
  const result = gate(value);
  expect(result.status).toBe(1);
  expect(result.output).toBe('');
  expect(lines(result.out)).toHaveLength(1);
  expect(result.out).toMatch(/^::error title=Qodana token unusable::/);
  expect(result.out).not.toContain('add-mask');
});

test('the step has no way to end green without a token: no notice, no warning, no soft exit', () => {
  const text = script(GATE);
  expect(text).not.toContain('::notice');
  expect(text).not.toContain('::warning');
  expect(text).not.toMatch(/exit 0|\|\| true/);
  // Every error path exits non-zero, so the number of `exit 1` equals the number of error annotations.
  expect(text.match(/::error/g)).toHaveLength(2);
  expect(text.match(/exit 1/g)).toHaveLength(2);
});
