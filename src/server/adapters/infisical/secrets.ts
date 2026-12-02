// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { z } from 'zod';
import type { InfisicalSettings } from '../../config/infisical-settings.ts';
import { InfisicalFailure } from './failure.ts';
import { bodyOf, callWithRetries, failureOf, type InfisicalClientOptions, sendRequest } from './http.ts';
import { insecureFetch } from './insecure-fetch.ts';

// The secrets of the instance, read once at start-up from Infisical (E19-S13) over plain `fetch`: a login with the machine
// identity (Universal Auth), then one list of the secrets of the project, environment and folder. No SDK: the official one
// brings the AWS SDK credential providers and TypeScript along as runtime dependencies, and two calls do not need them.
// Both calls refuse a redirect (the answer is read from the address the operator set and from nowhere else), end after ten
// seconds, and carry the credential only to that address. Everything Infisical answers is parsed with zod, and nothing of
// it, the body above all, reaches an error: the secrets are in that body.

const loginSchema = z.object({ accessToken: z.string().min(1) });
const listSchema = z.object({
  secrets: z.array(z.object({ secretKey: z.string().min(1), secretValue: z.string() })),
});

/** The access token of the machine identity (Universal Auth). */
async function login(
  settings: InfisicalSettings,
  send: typeof fetch,
  options: InfisicalClientOptions,
): Promise<string> {
  const response = await sendRequest(send, options, `${settings.url}/api/v1/auth/universal-auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ clientId: settings.clientId, clientSecret: settings.clientSecret.reveal() }),
  });
  if (!response.ok) {
    throw failureOf(response.status, 'login_refused');
  }
  const parsed = loginSchema.safeParse(await bodyOf(response));
  if (!parsed.success) {
    throw new InfisicalFailure('unexpected_response');
  }
  return parsed.data.accessToken;
}

/** The query of the list: this folder only (no sub-folders, no imports), references expanded, values included. */
function listUrl(settings: InfisicalSettings): string {
  const query = new URLSearchParams({
    projectId: settings.projectId,
    environment: settings.environment,
    secretPath: settings.secretPath,
    recursive: 'false',
    includeImports: 'false',
    expandSecretReferences: 'true',
    viewSecretValue: 'true',
  });
  return `${settings.url}/api/v4/secrets?${query.toString()}`;
}

/** The secrets of the folder, by name. */
async function list(
  settings: InfisicalSettings,
  send: typeof fetch,
  options: InfisicalClientOptions,
  token: string,
): Promise<ReadonlyMap<string, string>> {
  const response = await sendRequest(send, options, listUrl(settings), {
    method: 'GET',
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });
  if (!response.ok) {
    throw failureOf(response.status, 'secrets_refused');
  }
  const parsed = listSchema.safeParse(await bodyOf(response));
  if (!parsed.success) {
    throw new InfisicalFailure('unexpected_response');
  }
  return new Map(parsed.data.secrets.map((secret) => [secret.secretKey, secret.secretValue]));
}

/**
 * Logs in and reads the secrets of the project, environment and folder in `settings`. Each of the two calls is tried up to
 * three times (1 s, then 2 s apart) while Infisical is unreachable or answers 5xx or 429; a refusal ends it at once.
 * The token lives for the second call only; nothing is kept. With `settings.insecureTls` the calls go through
 * {@link insecureFetch}, which does not check the certificate; an injected `fetch` always wins (the tests).
 * @throws InfisicalFailure with the reason and the status; never a body, a token or a value.
 */
export async function fetchInfisicalSecrets(
  settings: InfisicalSettings,
  options: InfisicalClientOptions = {},
): Promise<ReadonlyMap<string, string>> {
  const send: typeof fetch = options.fetch ?? (settings.insecureTls ? insecureFetch : fetch);
  const token = await callWithRetries(options, () => login(settings, send, options));
  return callWithRetries(options, () => list(settings, send, options, token));
}
