// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Test helpers for E20-S01: a fake `fetch`, and the repository's own configuration files read and parsed once.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parse } from 'yaml';
import { z } from 'zod';
import { exists, expression, readText } from '../ci/lib/test-support.ts';
import { compareNames } from '../code-caps/types.ts';
import type { FetchLike } from './download.ts';

/** The smallest text that is a Semgrep rule file. */
export const RULE_FILE =
  'rules:\n- id: demo.rule\n  message: demo\n  languages: [typescript]\n  severity: ERROR\n  pattern: demo()\n';

/** A `fetch` that answers every URL with `body` and `status`, and records the URLs it was asked for. */
export function answering(body: string, status = 200): { fetchImpl: FetchLike; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl: FetchLike = (url) => {
    urls.push(url);
    return Promise.resolve(new Response(body, { status }));
  };
  return { fetchImpl, urls };
}

/** A `fetch` that answers per rule set: the entry for the last path segment of the URL, or a 404 when there is none. */
export function perRuleset(responses: Readonly<Record<string, Response | Error>>): FetchLike {
  return (url) => {
    const answer = new Map(Object.entries(responses)).get(url.slice(url.lastIndexOf('/') + 1));
    if (answer instanceof Error) {
      return Promise.reject(answer);
    }
    return Promise.resolve(answer ?? new Response('{"error":"not found"}', { status: 404 }));
  };
}

export const ROOT = path.resolve(import.meta.dirname, '../..');

/** The `semgrep` executable on the PATH of this process, or undefined where it is not installed. */
export const SEMGREP_BINARY = String(process.env['PATH'])
  .split(path.delimiter)
  .map((directory) => path.join(directory, 'semgrep'))
  .find(exists);

/** The names in a directory, in code point order. */
export function listDir(directory: string): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test helper: a path inside a temp directory
  return fs.readdirSync(directory).sort(compareNames);
}

/** A file of the repository, by repository-relative path. */
export function repoText(file: string): string {
  return readText(path.join(ROOT, file));
}

// The four workflows that release.yml calls for a pushed tag (CONTRIBUTING.md, "Releases"): the checks that the git hooks do
// not run. scripts/ci/ci-stages.test.ts pins which job is in which.
const CI_WORKFLOW = '.github/workflows/ci.yml';
export const INTEGRATION_WORKFLOW = '.github/workflows/integration.yml';
export const CANDIDATE_WORKFLOW = '.github/workflows/candidate.yml';
export const MUTATION_WORKFLOW = '.github/workflows/mutation.yml';
/** The four workflows that release.yml calls, the mutation gate last: every workflow whose jobs run the checks of the repository. */
export const CI_WORKFLOWS: readonly string[] = [
  CI_WORKFLOW,
  INTEGRATION_WORKFLOW,
  CANDIDATE_WORKFLOW,
  MUTATION_WORKFLOW,
];

/** `workflow` without its `qodana` job: the text from the job's key to the next job's key, or to the end of the file. */
export function withoutQodanaJob(workflow: string): string {
  return workflow.replace(/\n {2}qodana:\n[\s\S]*?(?=\n {2}[\w-]+:\n|$)/, '');
}

/**
 * The one secret that reaches the shared runners: the URL of the CI role on the LAN server, in the env of two steps of
 * `postgres`, of `postgres-parity` and of `server-soak` (docs/ci-runners.md, The LAN PostgreSQL server).
 * scripts/ci/ci-postgres-job.test.ts pins exactly where it is.
 */
const LAN_SECRET_LINE = /\n {10}(?:CI_)?DATABASE_URL: \$\{\{ secrets\.CI_DATABASE_URL }}(?=\n|$)/g;
const LAN_JOB = /\n {2}(?:postgres|postgres-parity|server-soak):\n[\s\S]*?(?=\n {2}[\w-]+:\n|$)/g;

/** `workflow` without the lines that hand the LAN secret to a step, in the jobs that may hold it and nowhere else. */
export function withoutLanSecret(workflow: string): string {
  return workflow.replace(LAN_JOB, (job) => job.replace(LAN_SECRET_LINE, ''));
}

/**
 * The text of the CI workflows without the `qodana` job (E20-S08), which holds a secret and runs on a GitHub-hosted
 * machine, and without the two lines of the LAN secret. What is left is everything that runs on the shared self-hosted
 * runners, where no other secret may appear.
 */
export function ciTextOnSharedRunners(): string {
  return CI_WORKFLOWS.map((file) => withoutLanSecret(withoutQodanaJob(repoText(file)))).join('\n');
}

/**
 * The one line on the shared runners that may name GITHUB_TOKEN (E20-S04): the environment of the `decide` step of the
 * `mutation` job, which asks the Actions API (read only) whether a shard can be skipped. The job has `actions: read` and
 * `contents: read`, expires with the run and never runs on a pull request; scripts/mutation-gate/skip-job.test.ts pins all
 * three. Every other job on the shared runners still holds no token.
 */
const DECIDE_TOKEN_LINE = `          GITHUB_TOKEN: ${expression('github.token')}\n`;

/** `ciTextOnSharedRunners()` without that one line, for the jobs that must not name GITHUB_TOKEN anywhere. */
export function ciTextWithoutJobToken(): string {
  return ciTextOnSharedRunners().replace(DECIDE_TOKEN_LINE, '');
}

/** The lines of a configuration file that are not comments or blank. */
export function activeLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

function repoYaml(file: string): unknown {
  return parse(repoText(file));
}

/** The `scripts` of package.json. */
export const SCRIPTS = new Map(
  Object.entries(
    z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(repoText('package.json'))).scripts,
  ),
);

const stepSchema = z.object({
  name: z.string(),
  id: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  if: z.string().optional(),
  'continue-on-error': z.unknown().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.unknown()).optional(),
});
const jobSchema = z.object({
  name: z.string(),
  needs: z.unknown().optional(),
  if: z.unknown().optional(),
  // The shared self-hosted list, or the one literal ubuntu-24.04 of the qodana job (E20-S08).
  'runs-on': z.union([z.string(), z.array(z.string())]),
  'timeout-minutes': z.number(),
  'continue-on-error': z.unknown().optional(),
  permissions: z.unknown().optional(),
  env: z.unknown().optional(),
  steps: z.array(stepSchema),
});
const workflowSchema = z.object({ jobs: z.record(z.string(), jobSchema) });
// release.yml (CONTRIBUTING.md, "Releases"): a job that calls a reusable workflow has no steps, no runner and no name; the called
// file's own jobs are read in their own file. Its other jobs may leave the name out: no branch requires a check by that name.
const callingJobSchema = z.looseObject({ uses: z.string() });
const anyJobSchema = z.union([
  callingJobSchema.transform(() => undefined),
  jobSchema.extend({ name: z.string().optional() }),
]);
const anyWorkflowSchema = z.object({ jobs: z.record(z.string(), anyJobSchema) });

/** Every file directly inside .github/workflows, parsed, without the jobs that only call a reusable workflow. */
export function workflows() {
  const names = fs.readdirSync(path.join(ROOT, '.github/workflows'));
  return names.map((name) => {
    const { jobs } = anyWorkflowSchema.parse(repoYaml(`.github/workflows/${name}`));
    const own = Object.entries(jobs).filter(
      (entry): entry is [string, NonNullable<(typeof entry)[1]>] => entry[1] !== undefined,
    );
    return { name, jobs: Object.fromEntries(own) };
  });
}

/** The jobs of the CI workflows as `[id, job]`, in the order of `CI_WORKFLOWS` and of each file. */
export function ciJobs() {
  return CI_WORKFLOWS.flatMap((file) => Object.entries(workflowSchema.parse(repoYaml(file)).jobs));
}

/** The job `id` of the CI workflows (a zod error when there is none). */
export function ciJob(id: string) {
  return jobSchema.parse(new Map(ciJobs()).get(id));
}
