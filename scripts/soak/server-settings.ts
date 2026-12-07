// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The settings of the soaked server and who its world is: the one the browser tests look at (e2e/support/world/).
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { REPOSITORIES } from '../../e2e/support/world/ids.ts';
import { ALICE, CAROL, FRANK } from '../../e2e/support/world/people.ts';
import { type FakeGitHub, fakeGitHub } from './fake-github.ts';

export const APP_ID = 4242;

/** Made-up settings for one run: a new App key and secrets that leave the process only for the loopback. */
export function environment(url: string, port: number): Readonly<Record<string, string>> {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: String(port),
    LOG_LEVEL: 'info',
    DATABASE_URL: url,
    TRUST_PROXY: '127.0.0.1',
    SWEEP_INTERVAL_MINUTES: '0',
    WORKER_CONCURRENCY: '8',
    SESSION_SECRET: randomBytes(24).toString('hex'),
    GITHUB_APP_ID: String(APP_ID),
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_WEBHOOK_SECRET: randomBytes(24).toString('hex'),
    GITHUB_CLIENT_ID: 'Iv1.soak',
    GITHUB_CLIENT_SECRET: randomBytes(24).toString('hex'),
  };
}

/** Pull requests with an odd number come from someone who signed (success), the others from someone who did not (failure and a comment). */
export const authorOf = (prNumber: number): number => (prNumber % 2 === 1 ? CAROL.githubId : FRANK.githubId);

export const soakGitHub = (): FakeGitHub =>
  fakeGitHub({
    appId: APP_ID,
    owner: { id: ALICE.githubId, type: 'User' },
    repository: { id: REPOSITORIES.widgets.githubId, fullName: REPOSITORIES.widgets.name },
    authorOf,
  });
