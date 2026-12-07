// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { z } from 'zod';
import { fakeGitHub } from './fake-github.ts';
import { headShaOf } from './fake-github-answers.ts';

const world = {
  appId: 42,
  owner: { id: 7, type: 'User' as const },
  repository: { id: 99, fullName: 'acme/widgets' },
  authorOf: (prNumber: number) => 1000 + prNumber,
};

const API = 'https://api.github.com';

async function ask(method: string, path: string, body?: object): Promise<{ status: number; body: unknown }> {
  const github = fakeGitHub(world);
  const response = await github.fetch(`${API}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(github.unknown()).toEqual([]);
  expect(response.headers.get('content-type')).toBe('application/json');
  return { status: response.status, body: await response.json() };
}

test('the head SHA of a pull request is its number', () => {
  expect(headShaOf(255)).toBe(`${'0'.repeat(38)}ff`);
});

test('the App and its repository are those of the world', async () => {
  expect(await ask('GET', '/app')).toEqual({
    status: 200,
    body: { id: 42, slug: 'cla-soak', owner: world.owner, permissions: {} },
  });
  expect(await ask('GET', '/repositories/99')).toEqual({ status: 200, body: { id: 99, full_name: 'acme/widgets' } });
});

test('an installation token expires in an hour', async () => {
  const before = Date.now();
  const { status, body } = await ask('POST', '/app/installations/5/access_tokens');
  expect(status).toBe(201);
  expect(body).toMatchObject({ token: 'ghs_soak-made-up' });
  const expires = Date.parse(z.object({ expires_at: z.string() }).parse(body).expires_at);
  expect(expires - before).toBeGreaterThanOrEqual(3_600_000);
  expect(expires - before).toBeLessThan(3_660_000);
});

test('a pull request and its one commit are by the author the world names', async () => {
  const pull = await ask('GET', '/repos/acme/widgets/pulls/12');
  expect(pull.body).toMatchObject({
    number: 12,
    state: 'open',
    head: { sha: headShaOf(12) },
    user: { id: 1012 },
    commits: 1,
  });
  const commits = await ask('GET', '/repos/acme/widgets/pulls/12/commits');
  expect(commits.body).toMatchObject([{ sha: headShaOf(12), author: { id: 1012 }, committer: { id: 1012 } }]);
});

test('a Check Run has the number of its pull request, so that no call needs another one', async () => {
  const none = await ask('GET', `/repos/acme/widgets/commits/${headShaOf(12)}/check-runs`);
  expect(none.body).toEqual({ total_count: 0, check_runs: [] });
  const made = await ask('POST', '/repos/acme/widgets/check-runs', { head_sha: headShaOf(12), status: 'queued' });
  expect(made).toEqual({
    status: 201,
    body: { id: 12, head_sha: headShaOf(12), status: 'queued', external_id: null, app: { id: 42 } },
  });
  const updated = await ask('PATCH', '/repos/acme/widgets/check-runs/12', { status: 'completed' });
  expect(updated.body).toMatchObject({ id: 12, status: 'completed' });
  const read = await ask('GET', '/repos/acme/widgets/check-runs/12');
  expect(read.body).toMatchObject({ id: 12, status: 'in_progress' });
});

test('a pull request has no comment until one is posted, and the posted one is the App own', async () => {
  expect((await ask('GET', '/repos/acme/widgets/issues/12/comments')).body).toEqual([]);
  expect(await ask('POST', '/repos/acme/widgets/issues/12/comments', { body: 'please sign' })).toEqual({
    status: 201,
    body: {
      id: 12,
      body: 'please sign',
      user: { id: 42, type: 'Bot' },
      issue_url: `${API}/repos/acme/widgets/issues/12`,
      performed_via_github_app: { id: 42 },
    },
  });
});

test('what no route answers is not found, and the first few such requests are remembered once each', async () => {
  const github = fakeGitHub(world);
  for (const path of ['/a', '/a', '/b', '/c', '/d', '/e', '/f']) {
    const response = await github.fetch(new URL(path, API));
    expect(response.status).toBe(404);
  }
  expect(github.unknown()).toEqual(['GET /a', 'GET /b', 'GET /c', 'GET /d', 'GET /e']);
});

test('a request object is answered like its address', async () => {
  const response = await fakeGitHub(world).fetch(new Request(`${API}/app`));
  expect(response.status).toBe(200);
});

test('a request to anything but GitHub is refused: nothing leaves the process', async () => {
  const github = fakeGitHub(world);
  await expect(github.fetch('https://example.org/app')).rejects.toThrow(
    new TypeError('the soak allows no request to https://example.org'),
  );
});
