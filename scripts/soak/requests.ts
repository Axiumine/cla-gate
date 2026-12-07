// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// What one round asks of the server: signed webhook deliveries of pull requests nobody has seen yet (each one becomes a job),
// reads of a signed-in maintainer and of nobody, and requests that are refused, because error paths hold on to things too.
import { createHmac, randomUUID } from 'node:crypto';
import { DOCUMENTS, REPOSITORIES, TENANT } from '../../e2e/support/world/ids.ts';
import { ALICE } from '../../e2e/support/world/people.ts';
import { WEBHOOK_PATH } from '../../src/shared/routes.ts';
import { headShaOf } from './fake-github-answers.ts';

export interface Site {
  /** For example `http://127.0.0.1:40123`. */
  readonly address: string;
  readonly appId: number;
  readonly webhookSecret: string;
}

const TENANT_PATH = `/api/installations/${TENANT.id}`;
const COOKIE = `__Host-cla_session=${ALICE.cookie}`;

export interface Request {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

const signedIn = (path: string): Request => ({ method: 'GET', path, status: 200, headers: { cookie: COOKIE } });
const anonymous = (path: string, status: number): Request => ({ method: 'GET', path, status });

/** One of each kind of read, and of the refusals of a read. */
export const READS: readonly Request[] = [
  anonymous('/healthz', 200),
  anonymous('/readyz', 200),
  anonymous('/api/meta', 200),
  signedIn('/api/auth/session'),
  signedIn('/api/installations'),
  signedIn(`${TENANT_PATH}/repositories`),
  signedIn(`${TENANT_PATH}/documents`),
  signedIn(`${TENANT_PATH}/documents/${DOCUMENTS.individual.id}/versions`),
  signedIn(`${TENANT_PATH}/audit-log`),
  anonymous(`${TENANT_PATH}/documents`, 401),
  anonymous('/api/no-such-route', 404),
];

/** A delivery without a signature. Sent once a round: an address that fails 30 times in a minute is answered 429. */
export const UNSIGNED_DELIVERY: Request = {
  method: 'POST',
  path: WEBHOOK_PATH,
  status: 401,
  headers: { 'content-type': 'application/json' },
  body: '{}',
};

/** The signed delivery of a pull request that was just opened. */
export function delivery(site: Site, prNumber: number, authorId: number): Request & { readonly id: string } {
  const id = randomUUID();
  const body = JSON.stringify({
    action: 'opened',
    number: prNumber,
    pull_request: { number: prNumber, head: { sha: headShaOf(prNumber) }, user: { id: authorId, type: 'User' } },
    repository: { id: REPOSITORIES.widgets.githubId },
    installation: { id: TENANT.githubId },
  });
  const headers = {
    'content-type': 'application/json',
    'x-github-event': 'pull_request',
    'x-github-delivery': id,
    'x-github-hook-installation-target-id': String(site.appId),
    'x-github-hook-installation-target-type': 'integration',
    'x-hub-signature-256': `sha256=${createHmac('sha256', site.webhookSecret).update(body).digest('hex')}`,
  };
  return { id, method: 'POST', path: WEBHOOK_PATH, status: 202, headers, body };
}
