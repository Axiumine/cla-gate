// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Which request of the server gets which answer of fake-github-answers.ts.
import { z } from 'zod';
import {
  type Answer,
  type Call,
  checkRun,
  comment,
  created,
  type FakeGitHubWorld,
  ok,
  pullCommits,
  pullRequest,
} from './fake-github-answers.ts';

type Route = readonly [pattern: RegExp, answer: (call: Call) => Answer];

/** Matched against `METHOD /path`; the first route that fits answers. A repository is `/repos/<owner>/<name>`. */
const ROUTES: readonly Route[] = [
  [/^GET \/app$/, ({ world }) => ok({ id: world.appId, slug: 'cla-soak', owner: world.owner, permissions: {} })],
  [
    /^POST \/app\/installations\/(\d+)\/access_tokens$/,
    () => created({ token: 'ghs_soak-made-up', expires_at: new Date(Date.now() + 3_600_000).toISOString() }),
  ],
  [
    /^GET \/repositories\/\d+$/,
    ({ world: { repository } }) => ok({ id: repository.id, full_name: repository.fullName }),
  ],
  [/^GET \/repos\/[\w.-]+\/[\w.-]+\/pulls\/(\d+)$/, pullRequest],
  [/^GET \/repos\/[\w.-]+\/[\w.-]+\/pulls\/(\d+)\/commits$/, pullCommits],
  [/^GET \/repos\/[\w.-]+\/[\w.-]+\/commits\/[0-9a-f]+\/check-runs$/, () => ok({ total_count: 0, check_runs: [] })],
  [
    /^POST \/repos\/[\w.-]+\/[\w.-]+\/check-runs$/,
    ({ world, body }) => created(checkRun(world, Number.parseInt(String(body['head_sha']), 16), body['status'])),
  ],
  [
    /^(?:GET|PATCH) \/repos\/[\w.-]+\/[\w.-]+\/check-runs\/(\d+)$/,
    ({ world, ids: [id = 0], body }) => ok(checkRun(world, id, body['status'] ?? 'in_progress')),
  ],
  [/^GET \/repos\/[\w.-]+\/[\w.-]+\/issues\/(\d+)\/comments$/, () => ok([])],
  [/^POST \/repos\/[\w.-]+\/[\w.-]+\/issues\/(\d+)\/comments$/, comment],
];

const requestBody = z.record(z.string(), z.unknown());

function bodyOf(init: RequestInit | undefined): Readonly<Record<string, unknown>> {
  return requestBody.parse(typeof init?.body === 'string' ? JSON.parse(init.body) : {});
}

/** What GitHub answers to `METHOD /path`, or undefined when no route fits. */
export function answerOf(world: FakeGitHubWorld, request: string, init: RequestInit | undefined): Answer | undefined {
  for (const [pattern, route] of ROUTES) {
    const match = pattern.exec(request);
    if (match !== null) {
      return route({ world, ids: match.slice(1).map(Number), body: bodyOf(init) });
    }
  }
  return undefined;
}
