// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { expect, onTestFinished, test } from 'vitest';
import { headShaOf } from './fake-github-answers.ts';
import { sendAll } from './load.ts';
import { delivery, READS, type Site, UNSIGNED_DELIVERY } from './requests.ts';

interface Seen {
  readonly line: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** A server on a free loopback port that records every request and answers `status`. */
async function listening(status: number) {
  const seen: Seen[] = [];
  let open = 0;
  let most = 0;
  const server = createServer((request, response) => {
    open += 1;
    most = Math.max(most, open);
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      seen.push({
        line: `${request.method} ${request.url}`,
        headers: request.headers,
        body: Buffer.concat(chunks).toString(),
      });
      setTimeout(() => {
        open -= 1;
        response.writeHead(status).end('answer');
      }, 20);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  onTestFinished(() => {
    server.close();
  });
  const address = server.address();
  const port = typeof address === 'object' ? address?.port : undefined;
  const site: Site = { address: `http://127.0.0.1:${port}`, appId: 42, webhookSecret: 'a-secret-of-the-test' };
  return { site, seen, most: () => most };
}

test('a delivery is a signed pull_request webhook of a pull request that was opened', () => {
  const site = { address: 'http://127.0.0.1:1', appId: 42, webhookSecret: 'a-secret-of-the-test' };
  const request = delivery(site, 12, 77);
  const body = String(request.body);
  expect(request).toMatchObject({ method: 'POST', path: '/webhooks/github', status: 202 });
  expect(JSON.parse(body)).toMatchObject({
    action: 'opened',
    number: 12,
    pull_request: { number: 12, head: { sha: headShaOf(12) }, user: { id: 77, type: 'User' } },
  });
  expect(request.headers).toMatchObject({
    'x-github-event': 'pull_request',
    'x-github-delivery': request.id,
    'x-github-hook-installation-target-id': '42',
    'x-hub-signature-256': `sha256=${createHmac('sha256', site.webhookSecret).update(body).digest('hex')}`,
  });
  expect(delivery(site, 12, 77).id).not.toBe(request.id);
});

test('every request is sent, ten at a time, from client addresses counted on from the first', async () => {
  const { site, seen, most } = await listening(200);
  const request = { method: 'GET' as const, path: '/x', status: 200, headers: { cookie: 'a=b' } };
  await sendAll(
    site,
    Array.from({ length: 25 }, () => request),
    248,
  );
  expect(seen).toHaveLength(25);
  expect(most()).toBe(10);
  expect(seen[0]?.headers.cookie).toBe('a=b');
  const addresses = new Set(seen.map((each) => each.headers['x-forwarded-for']));
  // 248 and 249 are the last two of the 250 addresses, then they start again.
  const address = (host: number): string => `10.99.0.${host}`;
  expect(addresses).toContain(address(249));
  expect(addresses).toContain(address(250));
  expect(addresses).toContain(address(1));
  expect(addresses.size).toBe(25);
});

test('a body is sent as it is', async () => {
  const { site, seen } = await listening(401);
  await sendAll(site, [UNSIGNED_DELIVERY], 0);
  expect(seen).toMatchObject([{ line: 'POST /webhooks/github', body: '{}' }]);
  expect(seen[0]?.headers['x-hub-signature-256']).toBeUndefined();
});

test('an answer that is not the expected one is an error that names the request', async () => {
  const { site } = await listening(429);
  await expect(sendAll(site, [UNSIGNED_DELIVERY], 0)).rejects.toThrow(
    'POST /webhooks/github answered 429, expected 401',
  );
});

test('the reads cover the signed-in pages and the refusals of a read', () => {
  expect(new Set(READS.map((request) => request.status))).toEqual(new Set([200, 401, 404]));
  expect(READS.every((request) => request.method === 'GET')).toBe(true);
});
