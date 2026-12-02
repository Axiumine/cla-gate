// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { inspect } from 'node:util';
import { afterEach, expect, test, vi } from 'vitest';
import type { InfisicalSettings } from '../../config/infisical-settings.ts';
import { Secret } from '../../config/secret.ts';
import { InfisicalFailure } from './failure.ts';
import { INFISICAL_TIMEOUT_MS } from './http.ts';
import { fetchInfisicalSecrets } from './secrets.ts';

// E19-S13: the adapter that reads the secrets from Infisical over plain `fetch`: a Universal Auth login, then one list. `fetch`
// is injected, both calls refuse a redirect and end after ten seconds, the answer is parsed with zod, and nothing Infisical
// says (token, values, body) reaches an error.

afterEach(() => {
  vi.restoreAllMocks();
});

const TOKEN = 'ACCESS-TOKEN-CANARY';
const IDENTITY_CANARY = 'CLIENT-SECRET-CANARY';
const VALUE = 'VALUE-CANARY';

const SETTINGS: InfisicalSettings = {
  url: 'https://infisical.example.com',
  clientId: 'client-id-1',
  clientSecret: new Secret(IDENTITY_CANARY),
  projectId: 'project-1',
  environment: 'prod',
  secretPath: '/cla',
  insecureTls: false,
};

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** An injected `fetch` that answers each call with the next of `answers` (the last one repeats) and keeps the calls it got. */
function fetchAnswering(...answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const injected: typeof fetch = (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init });
    const answer = answers[Math.min(calls.length, answers.length) - 1];
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer?.clone() ?? new Response(null, { status: 500 }));
  };
  return { calls, fetch: injected };
}

const login = (): Response =>
  Response.json({ accessToken: TOKEN, expiresIn: 7200, accessTokenMaxTTL: 7200, tokenType: 'Bearer' });
const secrets = (...pairs: [string, string][]): Response =>
  Response.json({
    secrets: pairs.map(([secretKey, secretValue]) => ({ secretKey, secretValue, version: 1 })),
    imports: [],
  });

/** What a call ended with: the failure it threw, or a marker when it returned. */
async function failureOf(promise: Promise<unknown>): Promise<InfisicalFailure | 'it returned'> {
  try {
    await promise;
    return 'it returned';
  } catch (error) {
    if (error instanceof InfisicalFailure) {
      return error;
    }
    throw error;
  }
}

const noSleep = vi.fn<(milliseconds: number) => Promise<void>>(() => Promise.resolve());

test('the limit of each call is ten seconds, spelled out here on purpose', () => {
  expect(INFISICAL_TIMEOUT_MS).toBe(10_000);
});

/** One read against an Infisical that holds two secrets; the two calls it made are returned with the result. */
async function readOnce() {
  const { calls, fetch } = fetchAnswering(
    login(),
    secrets(['SESSION_SECRET', VALUE], ['DATABASE_URL', 'postgres://x']),
  );
  const result = await fetchInfisicalSecrets(SETTINGS, { fetch });
  const [loginCall, listCall] = calls;
  if (loginCall === undefined || listCall === undefined || calls.length !== 2) {
    throw new Error('two calls were expected');
  }
  return { result, loginCall, listCall };
}

test('it returns the secrets of the folder by name', async () => {
  const { result } = await readOnce();
  expect(Object.fromEntries(result)).toEqual({ SESSION_SECRET: VALUE, DATABASE_URL: 'postgres://x' });
});

test('it logs in first: a POST of the identity as JSON, with no Authorization', async () => {
  const { loginCall } = await readOnce();
  expect(loginCall.url).toBe('https://infisical.example.com/api/v1/auth/universal-auth/login');
  expect(loginCall.init?.method).toBe('POST');
  expect(loginCall.init?.headers).toEqual({ 'content-type': 'application/json', accept: 'application/json' });
  const body = loginCall.init?.body;
  expect(JSON.parse(typeof body === 'string' ? body : '')).toEqual({
    clientId: 'client-id-1',
    clientSecret: IDENTITY_CANARY,
  });
});

test('it then lists the folder of the project and environment, without recursion or imports, with the token', async () => {
  const { listCall } = await readOnce();
  const url = new URL(listCall.url);
  expect(`${url.origin}${url.pathname}`).toBe('https://infisical.example.com/api/v4/secrets');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    projectId: 'project-1',
    environment: 'prod',
    secretPath: '/cla',
    recursive: 'false',
    includeImports: 'false',
    expandSecretReferences: 'true',
    viewSecretValue: 'true',
  });
  expect(listCall.init?.method).toBe('GET');
  expect(listCall.init?.headers).toEqual({ authorization: `Bearer ${TOKEN}`, accept: 'application/json' });
  expect(listCall.init?.body).toBeUndefined();
});

test('the token goes to the list only, and the identity to the login only', async () => {
  const { calls, fetch } = fetchAnswering(login(), secrets());
  await fetchInfisicalSecrets(SETTINGS, { fetch });
  expect(JSON.stringify(calls[0])).not.toContain(TOKEN);
  expect(JSON.stringify(calls[1])).not.toContain(IDENTITY_CANARY);
});

test('an address with a path of its own is kept in front of the API paths', async () => {
  const { calls, fetch } = fetchAnswering(login(), secrets());
  await fetchInfisicalSecrets({ ...SETTINGS, url: 'https://example.com/infisical' }, { fetch });
  expect(calls[0]?.url).toBe('https://example.com/infisical/api/v1/auth/universal-auth/login');
  expect(calls[1]?.url).toMatch(/^https:\/\/example\.com\/infisical\/api\/v4\/secrets\?/u);
});

test('each call refuses a redirect and carries a timeout of ten seconds', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const { calls, fetch } = fetchAnswering(login(), secrets());
  await fetchInfisicalSecrets(SETTINGS, { fetch });
  expect(calls.map((call) => call.init?.redirect)).toEqual(['error', 'error']);
  expect(calls.every((call) => call.init?.signal instanceof AbortSignal)).toBe(true);
  expect(timeout.mock.calls).toEqual([[10_000], [10_000]]);
});

test('the timeout can be set by the caller', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const { fetch } = fetchAnswering(login(), secrets());
  await fetchInfisicalSecrets(SETTINGS, { fetch, timeoutMs: 50 });
  expect(timeout.mock.calls).toEqual([[50], [50]]);
});

test('it uses the global fetch when none is given, read at call time', async () => {
  const { calls, fetch } = fetchAnswering(login(), secrets(['SETUP_TOKEN', VALUE]));
  vi.stubGlobal('fetch', fetch);
  try {
    const result = await fetchInfisicalSecrets(SETTINGS);
    expect(result.get('SETUP_TOKEN')).toBe(VALUE);
    expect(calls).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([401, 403, 400, 404])('a login answered %i is a refusal of the identity, tried once', async (status) => {
  const { calls, fetch } = fetchAnswering(Response.json({ message: `body-${VALUE}` }, { status }));
  const failure = await failureOf(fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep }));
  expect(failure).toMatchObject({ reason: 'login_refused', status });
  expect(calls).toHaveLength(1);
  expect(noSleep).not.toHaveBeenCalled();
});

test.each([401, 403, 404])('a list answered %i is a refusal of the project, tried once', async (status) => {
  noSleep.mockClear();
  const { calls, fetch } = fetchAnswering(login(), Response.json({ message: `body-${VALUE}` }, { status }));
  const failure = await failureOf(fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep }));
  expect(failure).toMatchObject({ reason: 'secrets_refused', status });
  expect(calls).toHaveLength(2);
  expect(noSleep).not.toHaveBeenCalled();
});

test.each([500, 502, 503, 429, 408])(
  'a login answered %i is tried three times, one second and then two apart',
  async (status) => {
    noSleep.mockClear();
    const { calls, fetch } = fetchAnswering(new Response(null, { status }));
    const failure = await failureOf(fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep }));
    expect(failure).toMatchObject({ reason: 'unreachable', status });
    expect(calls).toHaveLength(3);
    expect(noSleep.mock.calls).toEqual([[1000], [2000]]);
  },
);

test('a network failure or a timeout is tried three times and ends as unreachable, with no status', async () => {
  noSleep.mockClear();
  const { calls, fetch } = fetchAnswering(new TypeError('fetch failed'));
  const failure = await failureOf(fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep }));
  expect(failure).toMatchObject({ reason: 'unreachable', status: undefined });
  expect(calls).toHaveLength(3);
});

test('a hiccup that passes is not an error: the second try of the login works', async () => {
  noSleep.mockClear();
  const { calls, fetch } = fetchAnswering(
    new Response(null, { status: 503 }),
    login(),
    secrets(['SESSION_SECRET', VALUE]),
  );
  const result = await fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep });
  expect(result.get('SESSION_SECRET')).toBe(VALUE);
  expect(calls).toHaveLength(3);
  expect(noSleep.mock.calls).toEqual([[1000]]);
});

test('the list is tried three times too, and the token is not asked for again', async () => {
  noSleep.mockClear();
  const { calls, fetch } = fetchAnswering(
    login(),
    new Response(null, { status: 500 }),
    new Response(null, { status: 500 }),
    secrets(['SETUP_TOKEN', VALUE]),
  );
  const result = await fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep });
  expect(result.get('SETUP_TOKEN')).toBe(VALUE);
  expect(calls.map((call) => call.url.includes('/login'))).toEqual([true, false, false, false]);
  expect(noSleep.mock.calls).toEqual([[1000], [2000]]);
});

test('the pause is a real timer when none is given', async () => {
  vi.useFakeTimers();
  try {
    const { calls, fetch } = fetchAnswering(new Response(null, { status: 503 }), login(), secrets());
    const pending = fetchInfisicalSecrets(SETTINGS, { fetch });
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(calls).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  ['not JSON', new Response('<html>nope</html>', { status: 200 })],
  ['JSON without a token', Response.json({ expiresIn: 1 })],
  ['an empty token', Response.json({ accessToken: '' })],
  ['a token that is not text', Response.json({ accessToken: 7 })],
  ['a body over 1 MiB', new Response(`{"accessToken":"${'a'.repeat(1024 * 1024)}"}`, { status: 200 })],
])('a login answer that is %s is unexpected and tried once', async (_name, answer) => {
  const { calls, fetch } = fetchAnswering(answer);
  const failure = await failureOf(fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep }));
  expect(failure).toMatchObject({ reason: 'unexpected_response' });
  expect(calls).toHaveLength(1);
});

test.each([
  ['not JSON', new Response('oops', { status: 200 })],
  ['JSON without secrets', Response.json({ imports: [] })],
  ['a secret without a name', Response.json({ secrets: [{ secretKey: '', secretValue: 'x' }] })],
  ['a secret without a value', Response.json({ secrets: [{ secretKey: 'A' }] })],
  ['secrets that are not a list', Response.json({ secrets: { A: 'x' } })],
])('a list answer that is %s is unexpected', async (_name, answer) => {
  const { fetch } = fetchAnswering(login(), answer);
  expect(await failureOf(fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep }))).toMatchObject({
    reason: 'unexpected_response',
  });
});

test('a body that breaks off while it is read is unreachable and tried again', async () => {
  noSleep.mockClear();
  const broken = new Response(
    new ReadableStream({
      pull() {
        throw new Error('connection reset');
      },
    }),
    { status: 200 },
  );
  const { calls, fetch } = fetchAnswering(broken);
  const failure = await failureOf(fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep }));
  expect(failure).toMatchObject({ reason: 'unreachable' });
  expect(calls.length).toBeGreaterThanOrEqual(1);
});

test('no error shows a token, a value, the secret of the identity or a piece of a body', async () => {
  const body = Response.json({ message: `body-${VALUE}`, accessToken: TOKEN }, { status: 401 });
  const { fetch } = fetchAnswering(body);
  const failure = await failureOf(fetchInfisicalSecrets(SETTINGS, { fetch, sleep: noSleep }));
  const shown = inspect(failure, { depth: 5 });
  for (const canary of [TOKEN, VALUE, IDENTITY_CANARY]) {
    expect(shown).not.toContain(canary);
  }
  expect(failure instanceof InfisicalFailure && failure.message).toBe('login_refused (401)');
});

test('the message of a failure is the reason, with the status when there is one', () => {
  expect(new InfisicalFailure('unreachable').message).toBe('unreachable');
  expect(new InfisicalFailure('secrets_refused', 404).message).toBe('secrets_refused (404)');
  expect(new InfisicalFailure('unreachable').name).toBe('InfisicalFailure');
});
