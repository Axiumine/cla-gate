// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni

/**
 * The one exemption of the workflow guard and of the pinning contract (maintainer's decision, 2026-12-24): the review job of
 * pr-agent.yml calls the organisation's reusable workflow and lets it comment on the pull request. Exact on every point, file,
 * job, `uses` and permissions: the organisation's runner group admits that workflow by its tag only, so it is not pinned by SHA.
 */
export const PR_AGENT = {
  file: '.github/workflows/pr-agent.yml',
  job: 'pr-agent',
  uses: 'Axiumine/qodo-stack/.github/workflows/pr-agent-review.yml@v1',
  /** On top of `contents: read`, for that job only. */
  writes: new Map([
    ['issues', 'write'],
    ['pull-requests', 'write'],
  ]),
} as const;

/** Whether `uses` of the job `job` of `file` is the exempted call. */
export function isPrAgentCall(file: string, job: string, uses: unknown): boolean {
  return file === PR_AGENT.file && job === PR_AGENT.job && uses === PR_AGENT.uses;
}
