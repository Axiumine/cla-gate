// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { z } from 'zod';
import { checkWorkflow } from '../ci/lib/workflow-guard.ts';
import { repoText } from '../semgrep-rules/test-support.ts';
import { yamlOf } from '../trivy-gate/test-support.ts';

// OpenSSF Scorecard (.github/workflows/scorecard.yml). With publish_results the Scorecard API verifies the workflow and
// refuses the result when it breaks the "Workflow Restrictions" of ossf/scorecard-action, which no check of a pull request
// would show (the workflow does not run there). The strict schemas below are those restrictions.

const FILE = '.github/workflows/scorecard.yml';

const stepSchema = z.strictObject({
  name: z.string(),
  uses: z.string(),
  with: z.record(z.string(), z.unknown()),
});
// Strict: env, defaults, container, services or a `run:` step would fail to parse.
const workflowSchema = z.strictObject({
  name: z.literal('Scorecard'),
  on: z.strictObject({
    push: z.strictObject({ branches: z.array(z.string()) }),
    branch_protection_rule: z.null(),
    schedule: z.array(z.strictObject({ cron: z.string() })),
  }),
  permissions: z.record(z.string(), z.string()),
  concurrency: z.strictObject({ group: z.string(), 'cancel-in-progress': z.boolean() }),
  jobs: z.strictObject({
    scorecard: z.strictObject({
      name: z.string(),
      'runs-on': z.string(),
      'timeout-minutes': z.number(),
      permissions: z.record(z.string(), z.string()),
      steps: z.array(stepSchema),
    }),
  }),
});

const workflow = workflowSchema.parse(yamlOf(FILE));
const { scorecard } = workflow.jobs;

test('it runs on pushes to main, branch protection changes and a weekly schedule, never on pull requests', () => {
  expect(workflow.on.push.branches).toEqual(['main']);
  expect(workflow.on.schedule).toHaveLength(1);
  expect(workflow.on.schedule[0]?.cron).toMatch(/^\d{1,2} \d{1,2} \* \* [0-6]$/);
});

test('the workflow level only reads, and the job adds nothing but the OIDC token that signs the result', () => {
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(scorecard.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
  expect(repoText(FILE)).not.toMatch(/\$\{\{\s*secrets\./);
});

test('the job runs on a GitHub-hosted Ubuntu runner with a timeout, and the runner guard accepts the file', () => {
  expect(scorecard['runs-on']).toBe('ubuntu-24.04');
  expect(scorecard['timeout-minutes']).toBe(15);
  expect(checkWorkflow(FILE, yamlOf(FILE))).toEqual([]);
});

test('the steps are a checkout that keeps no token and Scorecard, both actions the API approves, pinned by SHA', () => {
  expect(scorecard.steps.map((step) => step.uses.replace(/@[0-9a-f]{40}$/, '@sha'))).toEqual([
    'actions/checkout@sha',
    'ossf/scorecard-action@sha',
  ]);
  expect(scorecard.steps[0]?.with).toEqual({ 'persist-credentials': false, clean: true });
});

test('the result is published, a rejected one fails the run, and no personal access token is passed', () => {
  expect(scorecard.steps[1]?.with).toEqual({
    results_file: 'scorecard.json',
    results_format: 'json',
    publish_results: true,
    fail_on_publish_error: true,
  });
});
