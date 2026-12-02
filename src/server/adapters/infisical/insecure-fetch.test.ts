// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { InfisicalSettings } from '../../config/infisical-settings.ts';
import { Secret } from '../../config/secret.ts';
import { freePort } from '../../test-support.ts';
import { InfisicalFailure } from './failure.ts';
import { insecureFetch } from './insecure-fetch.ts';
import { fetchInfisicalSecrets } from './secrets.ts';

// E19-S13: the `fetch` that accepts a self-signed certificate (INFISICAL_INSECURE_TLS=true). The tests talk to a real https
// server on 127.0.0.1 whose certificate is made by openssl for the run, so they show the three things that matter: Node's
// own `fetch` refuses that certificate, this one accepts it, and it behaves like `fetch` with `redirect: 'error'` otherwise.

const MIB = 1024 * 1024;

let directory = '';
let server: https.Server | undefined;
let base = '';

/** What the test server answers; `never` is an answer that does not come. */
interface Reply {
  readonly status: number;
  readonly headers?: OutgoingHttpHeaders;
  readonly body?: string | Buffer;
}
type Route = (request: IncomingMessage, body: string) => Reply | 'never';

const JSON_HEADERS = { 'content-type': 'application/json' };
const NOT_FOUND: Reply = { status: 404, body: 'no such path' };
const TOKEN_OF_THE_SERVER = 'token-of-the-test-server';
const SECRET_OF_THE_SERVER = 'x'.repeat(40);

const ROUTES = new Map<string, Route>([
  [
    '/echo',
    (request, body) => ({
      status: 200,
      headers: JSON_HEADERS,
      body: JSON.stringify({
        method: request.method,
        authorization: request.headers.authorization,
        contentType: request.headers['content-type'],
        body,
      }),
    }),
  ],
  ['/moved', () => ({ status: 302, headers: { location: '/echo' }, body: 'moved' })],
  ['/empty', () => ({ status: 204 })],
  ['/cookies', () => ({ status: 200, headers: { 'set-cookie': ['a=1', 'b=2'], 'x-one': 'single' }, body: 'ok' })],
  ['/exactly-one-mib', () => ({ status: 200, body: Buffer.alloc(MIB, 0x61) })],
  ['/one-byte-too-many', () => ({ status: 200, body: Buffer.alloc(MIB + 1, 0x61) })],
  ['/never', () => 'never'],
  // The two calls of the Infisical client (secrets.ts), enough of the API to read one secret.
  [
    '/api/v1/auth/universal-auth/login',
    () => ({ status: 200, headers: JSON_HEADERS, body: JSON.stringify({ accessToken: TOKEN_OF_THE_SERVER }) }),
  ],
  [
    '/api/v4/secrets',
    (request) =>
      request.headers.authorization === `Bearer ${TOKEN_OF_THE_SERVER}`
        ? {
            status: 200,
            headers: JSON_HEADERS,
            body: JSON.stringify({ secrets: [{ secretKey: 'SESSION_SECRET', secretValue: SECRET_OF_THE_SERVER }] }),
          }
        : { status: 401, body: 'no token' },
  ],
]);

function answer(request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const route = ROUTES.get(new URL(request.url ?? '/', 'https://localhost').pathname);
    const reply = route === undefined ? NOT_FOUND : route(request, Buffer.concat(chunks).toString('utf8'));
    if (reply === 'never') {
      return; // the answer never comes: the caller's signal has to end it
    }
    response.writeHead(reply.status, reply.headers);
    response.end(reply.body);
  });
}

beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), 'cla-insecure-fetch-'));
  const key = path.join(directory, 'key.pem');
  const certificate = path.join(directory, 'cert.pem');
  execFileSync(
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- test: openssl is looked up on PATH on purpose; the argv is fixed
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
      ...['-keyout', key, '-out', certificate, '-days', '1', '-subj', '/CN=localhost'],
      ...['-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
    ],
    { stdio: 'ignore' },
  );
  const port = await freePort();
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: the key just made in the temporary directory of this run
  const keyText = readFileSync(key);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- test: the certificate just made in the temporary directory of this run
  const certificateText = readFileSync(certificate);
  server = https.createServer({ key: keyText, cert: certificateText }, answer);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  base = `https://127.0.0.1:${port}`;
});

afterAll(() => {
  server?.closeAllConnections();
  server?.close();
  rmSync(directory, { recursive: true, force: true });
});

test('the fixture is what it claims to be: Node’s own fetch refuses the self-signed certificate', async () => {
  await expect(fetch(`${base}/echo`)).rejects.toThrow();
});

test('it reads the answer of a server with a self-signed certificate', async () => {
  const response = await insecureFetch(`${base}/echo`);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/json');
  expect(await response.json()).toMatchObject({ method: 'GET', body: '' });
});

test('it sends the method, the headers and the text body it is given', async () => {
  const response = await insecureFetch(`${base}/echo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer token-1' },
    body: '{"a":1}',
  });
  expect(await response.json()).toEqual({
    method: 'POST',
    authorization: 'Bearer token-1',
    contentType: 'application/json',
    body: '{"a":1}',
  });
});

test('the address may be a URL or a Request, like the one of fetch', async () => {
  const fromUrl = await insecureFetch(new URL(`${base}/echo`));
  const fromRequest = await insecureFetch(new Request(`${base}/echo`, { method: 'GET' }));
  expect(fromUrl.status).toBe(200);
  expect(fromRequest.status).toBe(200);
});

test('an answer that is not 2xx is an answer, not an error: the caller reads the status', async () => {
  const response = await insecureFetch(`${base}/nowhere`);
  expect(response.status).toBe(404);
  expect(response.ok).toBe(false);
  expect(await response.text()).toBe('no such path');
});

test('a redirect is refused, like fetch with redirect: error', async () => {
  await expect(insecureFetch(`${base}/moved`)).rejects.toThrow(new TypeError('redirect refused'));
});

test('an answer without a body has no body', async () => {
  const response = await insecureFetch(`${base}/empty`);
  expect(response.status).toBe(204);
  expect(response.body).toBeNull();
});

test('a header that came several times is kept as it came', async () => {
  const response = await insecureFetch(`${base}/cookies`);
  expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  expect(response.headers.get('x-one')).toBe('single');
});

test('an answer of exactly 1 MiB is read; one byte more is refused', async () => {
  const exact = await insecureFetch(`${base}/exactly-one-mib`);
  expect((await exact.arrayBuffer()).byteLength).toBe(MIB);
  await expect(insecureFetch(`${base}/one-byte-too-many`)).rejects.toThrow(new RangeError('answer too long'));
});

test('the signal of the caller ends a call that is never answered', async () => {
  await expect(insecureFetch(`${base}/never`, { signal: AbortSignal.timeout(150) })).rejects.toThrow();
});

test('a server that is not there is an error of the call', async () => {
  await expect(insecureFetch(`https://127.0.0.1:${await freePort()}/echo`)).rejects.toThrow();
});

function settingsFor(insecureTls: boolean): InfisicalSettings {
  return {
    url: base,
    clientId: 'client-id-1',
    clientSecret: new Secret('identity-1'),
    projectId: 'project-1',
    environment: 'prod',
    secretPath: '/',
    insecureTls,
  };
}

test('INFISICAL_INSECURE_TLS=true: the whole read from Infisical works against a self-signed certificate', async () => {
  const secrets = await fetchInfisicalSecrets(settingsFor(true), { sleep: () => Promise.resolve() });
  expect(secrets.get('SESSION_SECRET')).toBe(SECRET_OF_THE_SERVER);
});

test('without it the same server is refused: the certificate is checked, and the failure is that Infisical is unreachable', async () => {
  const failure = await fetchInfisicalSecrets(settingsFor(false), { sleep: () => Promise.resolve() }).catch(
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(InfisicalFailure);
  expect(failure).toMatchObject({ reason: 'unreachable' });
});
