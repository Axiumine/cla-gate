// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { inspect } from 'node:util';
import { expect, test, vi } from 'vitest';
import { loadInfisicalEnv } from './boot-infisical.ts';
import { secretDirectory } from './config/secret-fixture/test-support.ts';
import { FakeProcess } from './test-support.ts';

// E19-S13: the first step of the start. Off without INFISICAL_URL; with it, the secrets that are unset come from Infisical;
// every failure is a line that names the variables to check, the exit code is 1, and nothing is printed that Infisical said.

const IDENTITY_CANARY = 'CLIENT-SECRET-CANARY';
const VALUE = 'VALUE-CANARY';

const ON = {
  INFISICAL_URL: 'https://infisical.example.com',
  INFISICAL_CLIENT_ID: 'client-id-1',
  INFISICAL_CLIENT_SECRET: IDENTITY_CANARY,
  INFISICAL_PROJECT_ID: 'project-1',
  INFISICAL_ENVIRONMENT: 'prod',
};

/** The address a `fetch` call is for. */
const urlOf = (input: Parameters<typeof fetch>[0]): string => (input instanceof Request ? input.url : String(input));

/** The settings without the client secret, for the tests that take it from a file. */
function withoutClientSecret(): Record<string, string> {
  return Object.fromEntries(Object.entries(ON).filter(([name]) => name !== 'INFISICAL_CLIENT_SECRET'));
}

/** A `fetch` that logs in and lists `secrets`, or answers every call with `failure`. */
function fakeInfisical(secrets: Record<string, string>, failure?: Response | Error) {
  const calls: string[] = [];
  const injected: typeof fetch = (input) => {
    const url = urlOf(input);
    calls.push(url);
    if (failure instanceof Error) {
      return Promise.reject(failure);
    }
    if (failure !== undefined) {
      return Promise.resolve(failure.clone());
    }
    return Promise.resolve(
      url.includes('/login')
        ? Response.json({ accessToken: 'token' })
        : Response.json({
            secrets: Object.entries(secrets).map(([secretKey, secretValue]) => ({ secretKey, secretValue })),
          }),
    );
  };
  return { calls, fetch: injected };
}

function harness() {
  const err = vi.fn<(line: string) => void>();
  const signals = new FakeProcess();
  const sleep = vi.fn<(milliseconds: number) => Promise<void>>(() => Promise.resolve());
  return { err, signals, sleep, lines: () => err.mock.calls.map(([line]) => line) };
}

test('without INFISICAL_URL nothing happens: the environment is returned as it is, and no request is sent', async () => {
  const { err, signals } = harness();
  const { calls, fetch } = fakeInfisical({});
  const env = { PORT: '3000', SESSION_SECRET: 'a'.repeat(32) };
  expect(await loadInfisicalEnv({ env, signals, err, fetch })).toEqual({
    env,
    enabled: false,
    applied: [],
    insecureTls: false,
  });
  expect(calls).toEqual([]);
  expect(err).not.toHaveBeenCalled();
  expect(signals.exitCode).toBeUndefined();
});

test('with the address set the secrets that are unset are filled in, and the names applied are returned', async () => {
  const { err, signals } = harness();
  const { calls, fetch } = fakeInfisical({
    SESSION_SECRET: VALUE,
    DATABASE_URL: 'postgres://x',
    NODE_OPTIONS: '--bad',
  });
  const result = await loadInfisicalEnv({ env: { ...ON, PORT: '3000' }, signals, err, fetch });
  expect(result).toEqual({
    env: { ...ON, PORT: '3000', SESSION_SECRET: VALUE, DATABASE_URL: 'postgres://x' },
    enabled: true,
    applied: ['SESSION_SECRET', 'DATABASE_URL'],
    insecureTls: false,
  });
  expect(calls).toHaveLength(2);
  expect(err).not.toHaveBeenCalled();
  expect(signals.exitCode).toBeUndefined();
});

test('INFISICAL_INSECURE_TLS=true is passed on, so the start can say that the certificate is not checked', async () => {
  const { err, signals } = harness();
  const { fetch } = fakeInfisical({});
  const result = await loadInfisicalEnv({ env: { ...ON, INFISICAL_INSECURE_TLS: 'true' }, signals, err, fetch });
  expect(result).toMatchObject({ enabled: true, insecureTls: true });
  const checked = await loadInfisicalEnv({ env: { ...ON, INFISICAL_INSECURE_TLS: 'false' }, signals, err, fetch });
  expect(checked).toMatchObject({ enabled: true, insecureTls: false });
});

test('a variable the operator set is not replaced, and still counts as the instance being on', async () => {
  const { err, signals } = harness();
  const { fetch } = fakeInfisical({ SESSION_SECRET: VALUE });
  const result = await loadInfisicalEnv({ env: { ...ON, SESSION_SECRET: 'mine' }, signals, err, fetch });
  expect(result).toMatchObject({ enabled: true, applied: [] });
  expect(result?.env['SESSION_SECRET']).toBe('mine');
});

test('the secret of the identity can come from INFISICAL_CLIENT_SECRET_FILE, and the file is not read into the environment that goes on', async () => {
  const { err, signals } = harness();
  const withoutSecret = withoutClientSecret();
  const file = secretDirectory().write('identity', `${IDENTITY_CANARY}\n`);
  const bodies: string[] = [];
  const injected: typeof fetch = (input, init) => {
    bodies.push(typeof init?.body === 'string' ? init.body : '');
    return Promise.resolve(
      urlOf(input).includes('/login') ? Response.json({ accessToken: 'token' }) : Response.json({ secrets: [] }),
    );
  };
  const result = await loadInfisicalEnv({
    env: { ...withoutSecret, INFISICAL_CLIENT_SECRET_FILE: file },
    signals,
    err,
    fetch: injected,
  });
  expect(result?.enabled).toBe(true);
  expect(JSON.parse(bodies[0] ?? '{}')).toMatchObject({ clientSecret: IDENTITY_CANARY });
  expect(result?.env['INFISICAL_CLIENT_SECRET']).toBeUndefined();
  expect(err).not.toHaveBeenCalled();
});

test('a file that cannot be read, and a value and a file both set, are issues of their own, and the exit code is 1', async () => {
  const { err, signals, lines } = harness();
  const { fetch, calls } = fakeInfisical({});
  const withoutSecret = withoutClientSecret();
  expect(
    await loadInfisicalEnv({
      env: { ...withoutSecret, INFISICAL_CLIENT_SECRET_FILE: '/nonexistent/identity' },
      signals,
      err,
      fetch,
    }),
  ).toBeUndefined();
  expect(lines()).toEqual(['INFISICAL_CLIENT_SECRET_FILE: cannot read /nonexistent/identity (ENOENT)']);
  expect(signals.exitCode).toBe(1);
  expect(calls).toEqual([]);

  const both = harness();
  const file = secretDirectory().write('identity', 'x');
  expect(
    await loadInfisicalEnv({
      env: { ...ON, INFISICAL_CLIENT_SECRET_FILE: file },
      signals: both.signals,
      err: both.err,
      fetch,
    }),
  ).toBeUndefined();
  expect(both.lines()).toEqual(['INFISICAL_CLIENT_SECRET, INFISICAL_CLIENT_SECRET_FILE: set only one']);
});

test('invalid settings are one line per variable, all at once, and nothing is sent', async () => {
  const { err, signals, lines } = harness();
  const { fetch, calls } = fakeInfisical({});
  const env = { INFISICAL_URL: 'file://infisical', INFISICAL_CLIENT_ID: 'id' };
  expect(await loadInfisicalEnv({ env, signals, err, fetch })).toBeUndefined();
  expect(lines()).toEqual([
    'INFISICAL_URL: must be an https:// address (http:// outside production)',
    'INFISICAL_CLIENT_SECRET: required when INFISICAL_URL is set',
    'INFISICAL_PROJECT_ID: required when INFISICAL_URL is set',
    'INFISICAL_ENVIRONMENT: required when INFISICAL_URL is set',
  ]);
  expect(signals.exitCode).toBe(1);
  expect(calls).toEqual([]);
});

test('a setting without the address is an issue too, so the secrets are not silently skipped', async () => {
  const { err, signals, lines } = harness();
  expect(await loadInfisicalEnv({ env: { INFISICAL_PROJECT_ID: 'p' }, signals, err })).toBeUndefined();
  expect(lines()).toEqual(['INFISICAL_PROJECT_ID: set only together with INFISICAL_URL']);
  expect(signals.exitCode).toBe(1);
});

test.each([
  [
    Response.json({}, { status: 401 }),
    'INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET: Infisical refused the login of the machine identity (HTTP 401)',
  ],
  [
    Response.json({}, { status: 403 }),
    'INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET: Infisical refused the login of the machine identity (HTTP 403)',
  ],
  [
    new Response(null, { status: 503 }),
    'INFISICAL_URL: Infisical does not answer (HTTP 503); check the address and the network',
  ],
  [new TypeError('fetch failed'), 'INFISICAL_URL: Infisical does not answer; check the address and the network'],
  [
    new Response('<html>', { status: 200 }),
    'INFISICAL_URL: the answer of the server is not the one of the Infisical API',
  ],
])('a login that fails ends the start with one line that names what to check (%#)', async (failure, line) => {
  const { err, signals, sleep, lines } = harness();
  const { fetch } = fakeInfisical({}, failure);
  expect(await loadInfisicalEnv({ env: ON, signals, err, fetch, sleep })).toBeUndefined();
  expect(lines()).toEqual([line]);
  expect(signals.exitCode).toBe(1);
});

test('a list that is refused names the project, the environment and the folder', async () => {
  const { err, signals, lines } = harness();
  const injected: typeof fetch = (input) =>
    Promise.resolve(
      urlOf(input).includes('/login') ? Response.json({ accessToken: 't' }) : Response.json({}, { status: 404 }),
    );
  expect(await loadInfisicalEnv({ env: ON, signals, err, fetch: injected })).toBeUndefined();
  expect(lines()).toEqual([
    'INFISICAL_PROJECT_ID, INFISICAL_ENVIRONMENT, INFISICAL_SECRET_PATH: Infisical refused the list of the secrets (HTTP 404); check the names and that the identity may read them',
  ]);
  expect(signals.exitCode).toBe(1);
});

test('the pauses between tries go to the sleep that was given', async () => {
  const { err, signals, sleep } = harness();
  const { fetch } = fakeInfisical({}, new Response(null, { status: 500 }));
  await loadInfisicalEnv({ env: ON, signals, err, fetch, sleep });
  expect(sleep.mock.calls).toEqual([[1000], [2000]]);
});

test('no line shows the secret of the identity, a value or a body', async () => {
  const { err, signals, lines } = harness();
  const { fetch } = fakeInfisical({}, Response.json({ message: VALUE }, { status: 401 }));
  await loadInfisicalEnv({ env: ON, signals, err, fetch });
  const shown = inspect(lines());
  expect(shown).not.toContain(IDENTITY_CANARY);
  expect(shown).not.toContain(VALUE);
});

test('a failure that is not an Infisical failure is a bug and is not hidden', async () => {
  const { err, signals } = harness();
  const { fetch } = fakeInfisical({}, new Response(null, { status: 500 }));
  const sleep = (): Promise<void> => Promise.reject(new RangeError('a bug in the pause'));
  await expect(loadInfisicalEnv({ env: ON, signals, err, fetch, sleep })).rejects.toThrow('a bug in the pause');
  expect(err).not.toHaveBeenCalled();
  expect(signals.exitCode).toBeUndefined();
});
