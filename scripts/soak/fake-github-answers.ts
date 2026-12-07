// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The answers of the GitHub of the soak (fake-github.ts). Every answer is made from the request: a pull request's number is
// its head SHA (in hex) and the id of its Check Run, so no call needs to remember another one.

/** The only origin the server calls GitHub on. */
export const GITHUB_ORIGIN = 'https://api.github.com';

export interface FakeGitHubWorld {
  /** `GITHUB_APP_ID`, and the account that owns the App. */
  readonly appId: number;
  readonly owner: { readonly id: number; readonly type: 'User' | 'Organization' };
  /** The one repository whose pull requests are evaluated. */
  readonly repository: { readonly id: number; readonly fullName: string };
  /** The numeric id of the person who opened a pull request and wrote its commit. */
  readonly authorOf: (prNumber: number) => number;
}

const BASE_SHA = 'b'.repeat(40);

export function headShaOf(prNumber: number): string {
  return prNumber.toString(16).padStart(40, '0');
}

export interface Call {
  readonly world: FakeGitHubWorld;
  /** What the groups of the route's pattern matched, as numbers. */
  readonly ids: readonly number[];
  /** The JSON body of the request, or an empty object. */
  readonly body: Readonly<Record<string, unknown>>;
}

export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

export const ok = (body: unknown): Answer => ({ status: 200, body });
export const created = (body: unknown): Answer => ({ status: 201, body });

const accountOf = (id: number) => ({ id, login: `soak-${id}`, type: 'User' });

export function pullRequest({ world, ids: [number = 0] }: Call): Answer {
  const head = { sha: headShaOf(number) };
  const user = accountOf(world.authorOf(number));
  return ok({ number, state: 'open', draft: false, head, base: { sha: BASE_SHA }, user, commits: 1 });
}

export function pullCommits({ world, ids: [number = 0] }: Call): Answer {
  const author = accountOf(world.authorOf(number));
  const identity = { name: author.login, email: `${author.login}@example.test` };
  const commit = { message: 'soak: a change', author: identity, committer: identity };
  return ok([{ sha: headShaOf(number), parents: [{ sha: BASE_SHA }], author, committer: author, commit }]);
}

export function checkRun(world: FakeGitHubWorld, id: number, status: unknown) {
  return { id, head_sha: headShaOf(id), status, external_id: null, app: { id: world.appId } };
}

export function comment({ world, ids: [number = 0], body }: Call): Answer {
  return created({
    id: number,
    body: body['body'],
    user: { id: world.appId, type: 'Bot' },
    issue_url: `${GITHUB_ORIGIN}/repos/${world.repository.fullName}/issues/${number}`,
    performed_via_github_app: { id: world.appId },
  });
}
