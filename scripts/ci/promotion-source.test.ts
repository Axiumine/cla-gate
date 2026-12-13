// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { yamlOf } from '../trivy-gate/test-support.ts';
import { findOnPath } from './lib/test-support.ts';

// The check of the source branch of a promotion (CONTRIBUTING.md, "Branches"): the step of the workflow, run by bash with
// the variables GitHub would give it.

const step = z.object({ env: z.record(z.string(), z.string()), run: z.string() });
const workflow = z
  .object({ jobs: z.object({ 'promotion-source': z.object({ steps: z.tuple([step]) }) }) })
  .parse(yamlOf('.github/workflows/promotion-source.yml'));
const [check] = workflow.jobs['promotion-source'].steps;

const OWN = 'Axiumine/cla-gate';

function judge(base: string, head: string, headRepository = OWN) {
  const result = spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', check.run], {
    env: {
      PATH: path.dirname(findOnPath('bash')),
      BASE_BRANCH: base,
      HEAD_BRANCH: head,
      HEAD_REPOSITORY: headRepository,
      REPOSITORY: OWN,
    },
    encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout };
}

test('the branch names reach the script as variables, never as part of its text', () => {
  const expression = (value: string) => `\${{ ${value} }}`;
  expect(check.env).toEqual({
    BASE_BRANCH: expression('github.base_ref'),
    HEAD_BRANCH: expression('github.head_ref'),
    HEAD_REPOSITORY: expression('github.event.pull_request.head.repo.full_name'),
    REPOSITORY: expression('github.repository'),
  });
  expect(check.run).not.toContain('${{');
});

test.each([
  ['testing', 'dev'],
  ['main', 'testing'],
])('a pull request into %s from %s passes, silently', (base, head) => {
  expect(judge(base, head)).toEqual({ status: 0, out: '' });
});

test.each([
  ['testing', 'feature', 'dev'],
  ['testing', 'main', 'dev'],
  ['testing', 'dev2', 'dev'],
  ['testing', 'Dev', 'dev'],
  ['testing', '', 'dev'],
  ['main', 'dev', 'testing'],
  ['main', 'feature', 'testing'],
])('a pull request into %s from "%s" fails and names the branch it must come from', (base, head, source) => {
  expect(judge(base, head)).toEqual({
    status: 1,
    out: `::error::a pull request into ${base} must come from the branch ${source} of this repository\n`,
  });
});

test.each([
  ['testing', 'dev'],
  ['main', 'testing'],
])('a pull request into %s from the %s branch of a fork fails', (base, head) => {
  expect(judge(base, head, 'somebody/cla-gate').status).toBe(1);
  expect(judge(base, head, '').status).toBe(1);
});

test.each(['dev', 'feature', ''])('the base "%s" is not one this check judges, so it fails', (base) => {
  expect(judge(base, 'dev').status).toBe(1);
});
