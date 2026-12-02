// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { mergeInfisicalSecrets } from './infisical-merge.ts';
import { SECRET_VARIABLES } from './secret-files.ts';

// E19-S13: what of Infisical's answer reaches the environment. Only the secret variables of the server, only when the
// operator gave neither a value nor a file, and never an empty value.

const fetched = (entries: Record<string, string>): ReadonlyMap<string, string> => new Map(Object.entries(entries));

test('a secret variable that is unset is taken, and the names are reported, not the values', () => {
  const result = mergeInfisicalSecrets(
    { PORT: '3000' },
    fetched({ SESSION_SECRET: 's'.repeat(32), DATABASE_URL: 'postgres://x' }),
  );
  expect(result.env).toEqual({ PORT: '3000', SESSION_SECRET: 's'.repeat(32), DATABASE_URL: 'postgres://x' });
  expect(result.applied).toEqual(['SESSION_SECRET', 'DATABASE_URL']);
});

test('the names come in the order of SECRET_VARIABLES, whatever the order of the answer', () => {
  const answer = Object.fromEntries([...SECRET_VARIABLES].reverse().map((name) => [name, `value-of-${name}`]));
  expect(mergeInfisicalSecrets({}, fetched(answer)).applied).toEqual([...SECRET_VARIABLES]);
});

test('a variable the operator set wins, and so does one the operator pointed a file at', () => {
  const env = { SESSION_SECRET: 'from-the-operator', GITHUB_WEBHOOK_SECRET_FILE: '/run/secrets/webhook' };
  const result = mergeInfisicalSecrets(
    env,
    fetched({
      SESSION_SECRET: 'from-infisical',
      GITHUB_WEBHOOK_SECRET: 'from-infisical',
      DATABASE_URL: 'postgres://x',
    }),
  );
  expect(result.env).toEqual({ ...env, DATABASE_URL: 'postgres://x' });
  expect(result.applied).toEqual(['DATABASE_URL']);
});

test('an empty variable or an empty file variable counts as unset, so Infisical fills it', () => {
  const result = mergeInfisicalSecrets(
    { SESSION_SECRET: '', SETUP_TOKEN_FILE: '' },
    fetched({ SESSION_SECRET: 'a', SETUP_TOKEN: 'b' }),
  );
  expect(result.env).toMatchObject({ SESSION_SECRET: 'a', SETUP_TOKEN: 'b' });
  expect(result.applied).toEqual(['SESSION_SECRET', 'SETUP_TOKEN']);
});

test('an empty value in Infisical counts as unset', () => {
  const result = mergeInfisicalSecrets({}, fetched({ SESSION_SECRET: '' }));
  expect(result).toEqual({ env: {}, applied: [] });
});

test('nothing but a secret variable of the server is taken: a project cannot set NODE_OPTIONS, HOST, the address or its own login', () => {
  const result = mergeInfisicalSecrets(
    { NODE_ENV: 'production' },
    fetched({
      NODE_OPTIONS: '--require /tmp/x.js',
      HOST: '0.0.0.0',
      PUBLIC_BASE_URL: 'https://evil.example',
      INFISICAL_URL: 'https://evil.example',
      INFISICAL_CLIENT_SECRET: 'x',
      session_secret: 'wrong case',
    }),
  );
  expect(result).toEqual({ env: { NODE_ENV: 'production' }, applied: [] });
});

test('the environment it was given is not changed', () => {
  const env = Object.freeze({ PORT: '3000' });
  expect(() => mergeInfisicalSecrets(env, fetched({ SESSION_SECRET: 'a' }))).not.toThrow();
  expect(env).toEqual({ PORT: '3000' });
});
