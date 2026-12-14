// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { calledJobProblems, type Entry, failsSoftly, neededBy, parsed } from './jobs.ts';

// E20-S09: the contract of the release flow (CONTRIBUTING.md, "Releases"). release.yml calls the four reusable workflows
// (ci.yml, integration.yml, candidate.yml, mutation.yml) and its `publish` job publishes the image and the GitHub Release. The
// release is only as strong as that chain, so the contract fails when a way for `publish` to run without a check appears:
//  - `publish` has a job-level `if`, or does not `needs` the `version` job and every job that calls a workflow;
//  - a called workflow is never called, is called but has no `workflow_call` trigger, or is missing from the files given;
//  - a job of a called workflow has a job-level `if` that can skip it, or `continue-on-error`: a skipped job and a failed job
//    that may fail count as a pass for the workflow that calls them, so the release would go on without the check;
//  - a job that waits for others (`needs:`) does not run `always()` and read their results: it is skipped when one of them
//    fails or is cancelled, and a skipped job counts as passing, so `coverage`, which merges the reports of the
//    `coverage-shard` jobs, would let a failed shard through. The one `if:` a job may have is `always()`.

/** The job of release.yml that publishes, and the one that reads the version from the tag: `publish` waits for it. */
const PUBLISH = 'publish';
const VERSION = 'version';

export interface WorkflowText {
  /** The repository-relative path, as `.github/workflows/ci.yml`. */
  readonly file: string;
  readonly text: string;
}

/** The jobs of release.yml that call a workflow, with the file they call. */
function callers(jobs: readonly Entry[]): { id: string; uses: string }[] {
  return jobs.flatMap(([id, job]) => (job.uses === undefined ? [] : [{ id, uses: job.uses }]));
}

/** What is wrong with the `publish` job of release.yml: a condition, or a job it does not wait for. */
function publishProblems(file: string, jobs: readonly Entry[]): string[] {
  const publish = jobs.find(([id]) => id === PUBLISH)?.[1];
  if (publish === undefined) {
    return [`${file}: has no job "${PUBLISH}"`];
  }
  const waits = new Set(neededBy(publish));
  const must = [VERSION, ...callers(jobs).map(({ id }) => id)];
  return [
    ...(Object.hasOwn(publish, 'if')
      ? [`${file}: the job "${PUBLISH}" has a job-level if:, so it can run after a failed job or be skipped`]
      : []),
    ...[...new Set(must)]
      .filter((id) => !waits.has(id))
      .map((id) => `${file}: the job "${PUBLISH}" does not need "${id}", so it could publish without waiting for it`),
  ];
}

/** What is wrong with a workflow that release.yml calls, given the calling jobs: not called at all, no trigger, or a weak job. */
function calledFileProblems(release: string, called: WorkflowText, calling: readonly { uses: string }[]): string[] {
  const { jobs, events } = parsed(called.text);
  return [
    ...(calling.some(({ uses }) => uses === `./${called.file}`)
      ? []
      : [`${called.file}: no job of ${release} calls it, so its jobs never gate a release`]),
    ...(events.includes('workflow_call')
      ? []
      : [`${called.file}: has no workflow_call trigger, so ${release} cannot call it`]),
    ...jobs.flatMap((entry) => calledJobProblems(called.file, entry)),
  ];
}

/**
 * What is wrong with the release flow, one sentence each: `release` is release.yml and `called` the workflow files it is meant
 * to call. Empty when `publish` waits for everything and every called job really gates it.
 */
export function releaseProblems(release: WorkflowText, called: readonly WorkflowText[]): string[] {
  const { jobs } = parsed(release.text);
  const calling = callers(jobs);
  const known = new Set(called.map(({ file }) => `./${file}`));
  const unknown = calling
    .filter(({ uses }) => !known.has(uses))
    .map(
      ({ id, uses }) =>
        `${release.file}: the job "${id}" calls "${uses}", which is not one of the workflow files it must call`,
    );
  const soft = jobs
    .filter(([, job]) => failsSoftly(job))
    .map(([id]) => `${release.file}: the job "${id}" has continue-on-error, so it can fail and the release goes on`);
  return [
    ...publishProblems(release.file, jobs),
    ...unknown,
    ...soft,
    ...called.flatMap((each) => calledFileProblems(release.file, each, calling)),
  ];
}
