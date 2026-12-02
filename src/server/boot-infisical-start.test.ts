// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { openPgliteDatabase } from './adapters/db/pglite.ts';
import { boot } from './boot.ts';
import { captureLogs, FakeProcess, freePort, startFakeJobQueue, UNREACHABLE_DATABASE_URL } from './test-support.ts';

// E19-S13 at the process level: with INFISICAL_URL set, the server starts on secrets it did not get from its environment;
// without it nothing changes; and when Infisical cannot be read nothing is opened. The canaries are on no line of anything said.

const IDENTITY_CANARY = 'CLIENT-SECRET-CANARY';
const TOKEN = 'ACCESS-TOKEN-CANARY';
const SESSION = 'SESSION-SECRET-CANARY-0123456789abcdef';

afterEach(() => {
  vi.restoreAllMocks();
});

const INFISICAL = {
  INFISICAL_URL: 'https://infisical.example.com',
  INFISICAL_CLIENT_ID: 'client-id-1',
  INFISICAL_CLIENT_SECRET: IDENTITY_CANARY,
  INFISICAL_PROJECT_ID: 'project-1',
  INFISICAL_ENVIRONMENT: 'prod',
};

/** The address a `fetch` call is for. */
const urlOf = (input: Parameters<typeof fetch>[0]): string => (input instanceof Request ? input.url : String(input));

/** An Infisical that logs in and holds `secrets`, or answers every call with `status`. */
function fakeInfisical(secrets: Record<string, string>, status = 200): typeof fetch {
  return (input) => {
    if (status !== 200) {
      return Promise.resolve(Response.json({ message: `body-${SESSION}`, accessToken: TOKEN }, { status }));
    }
    const login = urlOf(input).includes('/login');
    return Promise.resolve(
      login
        ? Response.json({ accessToken: TOKEN })
        : Response.json({
            secrets: Object.entries(secrets).map(([secretKey, secretValue]) => ({ secretKey, secretValue })),
          }),
    );
  };
}

/** Boots on `env` with the given `fetch`; returns what the process said, whether it started, and the exit code. */
async function bootWith(env: Record<string, string>, fetchImpl: typeof fetch) {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const logs = captureLogs();
  const errors: string[] = [];
  const signals = new FakeProcess();
  const createDb = vi.fn(() => openPgliteDatabase());
  const server = await boot({
    env: { HOST: '127.0.0.1', PORT: String(await freePort()), LOG_LEVEL: 'trace', ...env },
    signals,
    createDb,
    createJobQueue: startFakeJobQueue,
    logDestination: logs.destination,
    err: (line) => errors.push(line),
    fetch: fetchImpl,
    sleep: () => Promise.resolve(),
    reconcileOnStart: false,
  });
  onTestFinished(async () => {
    await server?.close();
  });
  const said = [...errors, logs.text(), ...stdout.mock.calls.map(String), ...stderr.mock.calls.map(String)].join('\n');
  return { server, logs, errors, createDb, signals, said };
}

test('the server starts on a database address and a session secret that only Infisical has, and the log names them', async () => {
  const run = await bootWith(
    { ...INFISICAL },
    fakeInfisical({ DATABASE_URL: UNREACHABLE_DATABASE_URL, NODE_OPTIONS: '--bad' }),
  );
  expect(run.server).toBeDefined();
  expect(run.createDb).toHaveBeenCalledOnce();
  const applied = run.logs.lines().filter((line) => line['msg'] === 'infisical.secrets_applied');
  expect(applied).toHaveLength(1);
  expect(applied[0]).toMatchObject({ level: 30, variables: ['DATABASE_URL'] });
  expect(run.logs.lines().some((line) => line['msg'] === 'infisical.tls_verification_off')).toBe(false);
  expect(run.signals.exitCode).toBeUndefined();
  expect(run.said).not.toContain(IDENTITY_CANARY);
  expect(run.said).not.toContain(TOKEN);
});

test('with INFISICAL_INSECURE_TLS=true the start logs a warning that the certificate of Infisical is not checked', async () => {
  const run = await bootWith(
    { ...INFISICAL, INFISICAL_INSECURE_TLS: 'true' },
    fakeInfisical({ DATABASE_URL: UNREACHABLE_DATABASE_URL }),
  );
  expect(run.server).toBeDefined();
  const warnings = run.logs.lines().filter((line) => line['msg'] === 'infisical.tls_verification_off');
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatchObject({ level: 40 });
  expect(run.logs.lines().some((line) => line['msg'] === 'infisical.secrets_applied')).toBe(true);
  expect(run.said).not.toContain(IDENTITY_CANARY);
});

test('a secret Infisical fills in reaches the configuration: a session secret that is too short is refused by the same rules', async () => {
  const run = await bootWith(
    { ...INFISICAL, DATABASE_URL: UNREACHABLE_DATABASE_URL, NODE_ENV: 'development' },
    fakeInfisical({ SESSION_SECRET: 'short' }),
  );
  expect(run.server).toBeUndefined();
  expect(run.errors.some((line) => line.startsWith('SESSION_SECRET:'))).toBe(true);
  expect(run.signals.exitCode).toBe(1);
  expect(run.said).not.toContain('short\n');
});

test('without INFISICAL_URL no request is sent and the log has no line about it', async () => {
  const injected = vi.fn<typeof fetch>(() => Promise.reject(new Error('no request expected')));
  const run = await bootWith({ DATABASE_URL: UNREACHABLE_DATABASE_URL }, injected);
  expect(run.server).toBeDefined();
  expect(injected).not.toHaveBeenCalled();
  expect(run.logs.lines().some((line) => line['msg'] === 'infisical.secrets_applied')).toBe(false);
});

test('an Infisical that refuses the login ends the start: one line, exit code 1, no database opened, nothing of the answer printed', async () => {
  const run = await bootWith({ ...INFISICAL }, fakeInfisical({}, 401));
  expect(run.server).toBeUndefined();
  expect(run.errors).toEqual([
    'INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET: Infisical refused the login of the machine identity (HTTP 401)',
  ]);
  expect(run.signals.exitCode).toBe(1);
  expect(run.createDb).not.toHaveBeenCalled();
  for (const canary of [IDENTITY_CANARY, TOKEN, SESSION]) {
    expect(run.said.replace(/body-[^"\s]*/gu, '')).not.toContain(canary);
  }
});

test('an Infisical that is down ends the start the same way, after its tries', async () => {
  const run = await bootWith({ ...INFISICAL }, fakeInfisical({}, 503));
  expect(run.server).toBeUndefined();
  expect(run.errors).toEqual([
    'INFISICAL_URL: Infisical does not answer (HTTP 503); check the address and the network',
  ]);
  expect(run.signals.exitCode).toBe(1);
  expect(run.createDb).not.toHaveBeenCalled();
});

test('the secrets Infisical gave are in no line the process said, whether it started or not', async () => {
  const run = await bootWith(
    { ...INFISICAL },
    fakeInfisical({ DATABASE_URL: UNREACHABLE_DATABASE_URL, SESSION_SECRET: SESSION }),
  );
  expect(run.said).not.toContain(SESSION);
  expect(run.said).not.toContain('user:pw');
  expect(run.said).not.toContain(IDENTITY_CANARY);
});
