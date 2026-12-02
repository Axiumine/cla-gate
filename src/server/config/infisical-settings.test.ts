// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { inspect } from 'node:util';
import { expect, test } from 'vitest';
import { INFISICAL_VARIABLES, readInfisicalSettings } from './infisical-settings.ts';

// E19-S13: the seven INFISICAL_* variables are read before everything else. Nothing set is off; the address switches the
// feature on and makes the identity, the project and the environment required; every problem is named at once, in words.

const VALID = {
  INFISICAL_URL: 'https://infisical.example.com',
  INFISICAL_CLIENT_ID: 'client-id-1',
  INFISICAL_CLIENT_SECRET: 'client-secret-1',
  INFISICAL_PROJECT_ID: '7c9f1a52-3d1b-4e62-8d0b-0f4a7a6d1e11',
  INFISICAL_ENVIRONMENT: 'prod',
} as const;

function issuesOf(env: Record<string, string>): readonly { variable: string; rule: string }[] {
  const reading = readInfisicalSettings(env);
  return reading.kind === 'invalid' ? reading.issues : [];
}

test('the variables are listed in the order of the documentation, with the file variant of the secret', () => {
  expect(INFISICAL_VARIABLES).toEqual([
    'INFISICAL_URL',
    'INFISICAL_CLIENT_ID',
    'INFISICAL_CLIENT_SECRET',
    'INFISICAL_CLIENT_SECRET_FILE',
    'INFISICAL_PROJECT_ID',
    'INFISICAL_ENVIRONMENT',
    'INFISICAL_SECRET_PATH',
    'INFISICAL_INSECURE_TLS',
  ]);
});

test('with nothing set Infisical is off, and an empty variable counts as unset', () => {
  expect(readInfisicalSettings({})).toEqual({ kind: 'off' });
  expect(readInfisicalSettings({ INFISICAL_URL: '', INFISICAL_CLIENT_ID: '', INFISICAL_SECRET_PATH: '' })).toEqual({
    kind: 'off',
  });
});

test('a variable set without the address is an issue of its own, so a forgotten address cannot start a server without its secrets', () => {
  expect(issuesOf({ INFISICAL_CLIENT_ID: 'x', INFISICAL_ENVIRONMENT: 'prod' })).toEqual([
    { variable: 'INFISICAL_CLIENT_ID', rule: 'set only together with INFISICAL_URL' },
    { variable: 'INFISICAL_ENVIRONMENT', rule: 'set only together with INFISICAL_URL' },
  ]);
  expect(issuesOf({ INFISICAL_CLIENT_SECRET_FILE: '/run/secrets/infisical' })).toEqual([
    { variable: 'INFISICAL_CLIENT_SECRET_FILE', rule: 'set only together with INFISICAL_URL' },
  ]);
});

test('the settings of a valid environment, with the root folder as the default and the address without its trailing slash', () => {
  const reading = readInfisicalSettings({ ...VALID, INFISICAL_URL: 'https://infisical.example.com/' });
  expect(reading.kind).toBe('on');
  if (reading.kind !== 'on') {
    return;
  }
  expect(reading.settings).toMatchObject({
    url: 'https://infisical.example.com',
    clientId: 'client-id-1',
    projectId: '7c9f1a52-3d1b-4e62-8d0b-0f4a7a6d1e11',
    environment: 'prod',
    secretPath: '/',
    insecureTls: false,
  });
  expect(reading.settings.clientSecret.reveal()).toBe('client-secret-1');
});

test('the folder, and an address with a path of its own, are kept', () => {
  const reading = readInfisicalSettings({
    ...VALID,
    INFISICAL_URL: 'https://example.com/infisical//',
    INFISICAL_SECRET_PATH: '/cla/prod',
  });
  expect(reading.kind === 'on' && reading.settings.url).toBe('https://example.com/infisical');
  expect(reading.kind === 'on' && reading.settings.secretPath).toBe('/cla/prod');
});

test('the secret of the identity is masked everywhere it could be printed', () => {
  const reading = readInfisicalSettings(VALID);
  expect(inspect(reading, { depth: 5 })).not.toContain('client-secret-1');
  expect(JSON.stringify(reading)).not.toContain('client-secret-1');
});

test.each([
  ['ftp://infisical.example.com', 'must be an https:// address (http:// outside production)'],
  ['infisical.example.com', 'must be an https:// address (http:// outside production)'],
  ['https://user:password@infisical.example.com', 'must not hold credentials, a query or a fragment'],
  ['https://user@infisical.example.com', 'must not hold credentials, a query or a fragment'],
  ['https://infisical.example.com/?x=1', 'must not hold credentials, a query or a fragment'],
  ['https://infisical.example.com/#top', 'must not hold credentials, a query or a fragment'],
])('the address %s is refused', (url, rule) => {
  expect(issuesOf({ ...VALID, INFISICAL_URL: url })).toEqual([{ variable: 'INFISICAL_URL', rule }]);
});

test('http is accepted in development and test, and refused in production, where the credential would cross the network in clear', () => {
  // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the address under test: http:// is what development accepts and production refuses
  const http = { ...VALID, INFISICAL_URL: 'http://infisical.lan:8080' };
  expect(readInfisicalSettings(http).kind).toBe('on');
  expect(readInfisicalSettings({ ...http, NODE_ENV: 'development' }).kind).toBe('on');
  expect(readInfisicalSettings({ ...http, NODE_ENV: 'test' }).kind).toBe('on');
  expect(issuesOf({ ...http, NODE_ENV: 'production' })).toEqual([
    { variable: 'INFISICAL_URL', rule: 'must be an https:// address in production' },
  ]);
  expect(readInfisicalSettings({ ...VALID, NODE_ENV: 'production' }).kind).toBe('on');
});

test.each(['INFISICAL_CLIENT_ID', 'INFISICAL_CLIENT_SECRET', 'INFISICAL_PROJECT_ID', 'INFISICAL_ENVIRONMENT'])(
  '%s is required once the address is set, and an empty one counts as missing',
  (name) => {
    const expected = [{ variable: name, rule: 'required when INFISICAL_URL is set' }];
    const without = Object.fromEntries(Object.entries(VALID).filter(([key]) => key !== name));
    expect(issuesOf(without)).toEqual(expected);
    expect(issuesOf({ ...VALID, [name]: '' })).toEqual(expected);
  },
);

test.each([
  ['INFISICAL_CLIENT_ID', 'two words', 'must be 1 to 128 printable characters with no space'],
  ['INFISICAL_CLIENT_ID', 'x'.repeat(129), 'must be 1 to 128 printable characters with no space'],
  ['INFISICAL_CLIENT_SECRET', 'a b', 'must be 1 to 512 printable characters with no space'],
  ['INFISICAL_CLIENT_SECRET', 'x'.repeat(513), 'must be 1 to 512 printable characters with no space'],
  ['INFISICAL_PROJECT_ID', 'id with space', 'must be 1 to 64 letters, digits or hyphens'],
  ['INFISICAL_PROJECT_ID', 'a'.repeat(65), 'must be 1 to 64 letters, digits or hyphens'],
  ['INFISICAL_ENVIRONMENT', 'Prod', 'must be the slug of the environment: 1 to 64 of a-z 0-9 - _'],
  ['INFISICAL_ENVIRONMENT', 'a'.repeat(65), 'must be the slug of the environment: 1 to 64 of a-z 0-9 - _'],
])('%s = %j is refused', (name, value, rule) => {
  expect(issuesOf({ ...VALID, [name]: value })).toEqual([{ variable: name, rule }]);
});

test.each(['/', '/cla', '/cla/prod', '/a_b-c.d/e', `/${'a'.repeat(255)}`])('the folder %j is accepted', (path) => {
  expect(readInfisicalSettings({ ...VALID, INFISICAL_SECRET_PATH: path }).kind).toBe('on');
});

test.each(['cla', '/cla//prod', '/../etc', '/cla/../prod', '/cla?x=1', '/cla prod', `/${'a'.repeat(256)}`])(
  'the folder %j is refused',
  (path) => {
    expect(issuesOf({ ...VALID, INFISICAL_SECRET_PATH: path })).toEqual([
      {
        variable: 'INFISICAL_SECRET_PATH',
        rule: 'must start with / and hold letters, digits, - _ . and / only, with no empty or .. part',
      },
    ]);
  },
);

function insecureTlsOf(env: Record<string, string>): boolean | undefined {
  const reading = readInfisicalSettings(env);
  return reading.kind === 'on' ? reading.settings.insecureTls : undefined;
}

test('INFISICAL_INSECURE_TLS is off unless it is exactly true: unset, empty and false all keep the certificate checked', () => {
  expect(insecureTlsOf(VALID)).toBe(false);
  expect(insecureTlsOf({ ...VALID, INFISICAL_INSECURE_TLS: '' })).toBe(false);
  expect(insecureTlsOf({ ...VALID, INFISICAL_INSECURE_TLS: 'false' })).toBe(false);
  expect(insecureTlsOf({ ...VALID, INFISICAL_INSECURE_TLS: 'true' })).toBe(true);
});

test.each(['TRUE', 'True', '1', 'yes', 'on', ' true', 'true '])(
  'INFISICAL_INSECURE_TLS = %j is refused: only exactly true or false switch it',
  (value) => {
    expect(issuesOf({ ...VALID, INFISICAL_INSECURE_TLS: value })).toEqual([
      { variable: 'INFISICAL_INSECURE_TLS', rule: 'must be exactly true or false' },
    ]);
  },
);

test('INFISICAL_INSECURE_TLS=true needs an https:// address: there is no certificate to skip on http://', () => {
  // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the address under test: http:// has no certificate to skip
  const http = { ...VALID, INFISICAL_URL: 'http://infisical.lan:8080' };
  expect(issuesOf({ ...http, INFISICAL_INSECURE_TLS: 'true' })).toEqual([
    { variable: 'INFISICAL_INSECURE_TLS', rule: 'applies to an https:// address only' },
  ]);
  expect(insecureTlsOf({ ...http, INFISICAL_INSECURE_TLS: 'false' })).toBe(false);
  expect(
    insecureTlsOf({ ...VALID, INFISICAL_URL: 'HTTPS://infisical.example.com', INFISICAL_INSECURE_TLS: 'true' }),
  ).toBe(true);
});

test('INFISICAL_INSECURE_TLS without the address is an issue of its own, like the other variables', () => {
  expect(issuesOf({ INFISICAL_INSECURE_TLS: 'true' })).toEqual([
    { variable: 'INFISICAL_INSECURE_TLS', rule: 'set only together with INFISICAL_URL' },
  ]);
});

test('every problem is reported at once, in the order of the documentation, and none of them holds a value', () => {
  const env = {
    INFISICAL_URL: 'https://user:hunter2@infisical.example.com',
    INFISICAL_CLIENT_ID: 'bad id',
    INFISICAL_PROJECT_ID: 'bad id',
    INFISICAL_ENVIRONMENT: 'Bad Env',
    INFISICAL_SECRET_PATH: 'no-slash',
    INFISICAL_INSECURE_TLS: 'maybe',
  };
  const issues = issuesOf(env);
  expect(issues.map((issue) => issue.variable)).toEqual([
    'INFISICAL_URL',
    'INFISICAL_CLIENT_ID',
    'INFISICAL_CLIENT_SECRET',
    'INFISICAL_PROJECT_ID',
    'INFISICAL_ENVIRONMENT',
    'INFISICAL_SECRET_PATH',
    'INFISICAL_INSECURE_TLS',
  ]);
  expect(JSON.stringify(issues)).not.toContain('hunter2');
  expect(JSON.stringify(issues)).not.toContain('Bad Env');
});
