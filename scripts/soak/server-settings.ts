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

export type Verdict = 'success' | 'failure';

/** Pull requests with an odd number come from someone who signed, the others from someone who did not. */
const isSigned = (prNumber: number): boolean => prNumber % 2 === 1;
export const authorOf = (prNumber: number): number => (isSigned(prNumber) ? CAROL.githubId : FRANK.githubId);
/** What the check of a pull request must say: failure comes with a comment. */
export const verdictOf = (prNumber: number): Verdict => (isSigned(prNumber) ? 'success' : 'failure');

export const soakGitHub = (): FakeGitHub =>
  fakeGitHub({
    appId: APP_ID,
    owner: { id: ALICE.githubId, type: 'User' },
    repository: { id: REPOSITORIES.widgets.githubId, fullName: REPOSITORIES.widgets.name },
    authorOf,
  });
