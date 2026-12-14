// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { dependabotProblems } from './ci-contract/dependabot.ts';
import { scriptProblems } from './ci-contract/package-scripts.ts';
import { releaseProblems } from './ci-contract/release.ts';
import { workflowFileNames, workflowProblems } from './ci-contract/workflow.ts';
import { ROOT, repoText } from './semgrep-rules/test-support.ts';

// E20-S09: the CI contract, applied to this repository. The rules live in scripts/ci-contract/ and have their own tests with
// hostile inputs; this file only proves that the real workflows, package.json and dependabot.yml meet them, so a change that
// breaks one fails here. There are no required checks (main takes direct pushes, the git hooks are the gate): the release is the
// gate, and the contract is that release.yml publishes only after every job of the four workflows it calls
// (scripts/ci/ci-stages.test.ts pins the flow itself).

const WORKFLOWS = '.github/workflows';
// eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed directory of this repository
const FILES = workflowFileNames(fs.readdirSync(path.join(ROOT, WORKFLOWS))).map((name) => `${WORKFLOWS}/${name}`);
const CI_FILE = `${WORKFLOWS}/ci.yml`;
const CODEQL_FILE = `${WORKFLOWS}/codeql.yml`;
const RELEASE_FILE = `${WORKFLOWS}/release.yml`;
const CALLED_FILES = ['ci.yml', 'integration.yml', 'candidate.yml', 'mutation.yml'].map(
  (name) => `${WORKFLOWS}/${name}`,
);

test('the repository has workflow files, and ci.yml, codeql.yml and release.yml are among them', () => {
  expect(FILES).toContain(CI_FILE);
  expect(FILES).toContain(CODEQL_FILE);
  expect(FILES).toContain(RELEASE_FILE);
});

test.each(FILES.map((file) => [file]))(
  '%s pins every action by SHA with a release comment and avoids pull_request_target',
  (file) => {
    expect(workflowProblems(file, repoText(file))).toEqual([]);
  },
);

test('release.yml publishes only after every check: publish waits for version and every called workflow, and no job of those can be skipped', () => {
  const called = CALLED_FILES.map((file) => ({ file, text: repoText(file) }));
  expect(releaseProblems({ file: RELEASE_FILE, text: repoText(RELEASE_FILE) }, called)).toEqual([]);
});

test('package.json keeps the script contracts of the gates', () => {
  expect(scriptProblems(repoText('package.json'))).toEqual([]);
});

test('dependabot.yml groups the lockstep packages: Playwright, Stryker and memlab', () => {
  expect(dependabotProblems(repoText('.github/dependabot.yml'))).toEqual([]);
});
