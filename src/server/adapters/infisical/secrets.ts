// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { setTimeout as sleepFor } from 'node:timers/promises';
import { z } from 'zod';
import type { InfisicalSettings } from '../../config/infisical-settings.ts';

// The secrets of the instance, read once at start-up from Infisical (E19-S13) over plain `fetch`: a login with the machine
// identity (Universal Auth), then one list of the secrets of the project, environment and folder. No SDK: the official one
// brings the AWS SDK and TypeScript along as runtime dependencies, and two calls do not need them. Both calls refuse a
// redirect (the answer is read from the address the operator set and from nowhere else), end after ten seconds, and
// carry the credential only to that address. Everything Infisical answers is parsed with zod, and nothing of it, the
// body above all, reaches an error: the secrets are in that body.

/**
 * The ceiling of each call, so a hung Infisical holds the start for seconds and not for ever.
 * @internal Exported for the unit tests (Knip ignores `@internal` exports in production mode).
 */
export const INFISICAL_TIMEOUT_MS = 10_000;

/** How often each call tries before the start gives up: the first try and two more. */
const ATTEMPTS = 3;
/** The pause before the second try; the third waits twice as long. */
const BACKOFF_MS = 1000;
/** No list of secrets is near this size; an answer that is longer is not one. */
const MAX_BODY_CHARS = 1024 * 1024;

/** Why a call ended: no usable answer (`unreachable`), the identity or the project refused (`login_refused`, `secrets_refused`) or an answer the API does not document. */
export type InfisicalFailureReason = 'unreachable' | 'login_refused' | 'secrets_refused' | 'unexpected_response';

/** A failed read of the secrets. Carries the reason and the HTTP status when there was one; its message is the reason alone. */
export class InfisicalFailure extends Error {
  override readonly name = 'InfisicalFailure';
  readonly reason: InfisicalFailureReason;
  readonly status: number | undefined;

  constructor(reason: InfisicalFailureReason, status?: number) {
    super(status === undefined ? reason : `${reason} (${status})`);
    this.reason = reason;
    this.status = status;
  }
}

export interface InfisicalClientOptions {
  /** Defaults to the global `fetch`, read at call time so a test that intercepts it later is seen. */
  readonly fetch?: typeof fetch | undefined;
  /** Waits between two tries. Defaults to a timer; tests pass a recording fake. */
  readonly sleep?: ((milliseconds: number) => Promise<unknown>) | undefined;
  /** Defaults to {@link INFISICAL_TIMEOUT_MS}. */
  readonly timeoutMs?: number | undefined;
}

const loginSchema = z.object({ accessToken: z.string().min(1) });
const listSchema = z.object({
  secrets: z.array(z.object({ secretKey: z.string().min(1), secretValue: z.string() })),
});

/** The text of the answer, as JSON. @throws InfisicalFailure `unreachable` when it breaks off, `unexpected_response` when it is too long or not JSON. */
async function bodyOf(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new InfisicalFailure('unreachable');
  }
  if (text.length > MAX_BODY_CHARS) {
    throw new InfisicalFailure('unexpected_response');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new InfisicalFailure('unexpected_response');
  }
}

/** Sends the request. @throws InfisicalFailure `unreachable` when no answer comes (network failure, timeout, redirect). */
async function send(options: InfisicalClientOptions, url: string, init: RequestInit): Promise<Response> {
  try {
    return await (options.fetch ?? fetch)(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? INFISICAL_TIMEOUT_MS),
    });
  } catch {
    throw new InfisicalFailure('unreachable');
  }
}

/** What a status other than a success means: 5xx, 429 and 408 are Infisical's trouble (worth another try), the rest is a refusal. */
function failureOf(status: number, refused: InfisicalFailureReason): InfisicalFailure {
  return status >= 500 || status === 429 || status === 408
    ? new InfisicalFailure('unreachable', status)
    : new InfisicalFailure(refused, status);
}

/** One call, tried up to {@link ATTEMPTS} times while the failure is `unreachable`; a refusal or a strange answer ends it at once. */
async function callWithRetries<T>(options: InfisicalClientOptions, attempt: () => Promise<T>): Promise<T> {
  const sleep = options.sleep ?? sleepFor;
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof InfisicalFailure) || error.reason !== 'unreachable' || tries === ATTEMPTS) {
        throw error;
      }
      await sleep(BACKOFF_MS * tries);
    }
  }
}

/** The access token of the machine identity (Universal Auth). */
async function login(settings: InfisicalSettings, options: InfisicalClientOptions): Promise<string> {
  const response = await send(options, `${settings.url}/api/v1/auth/universal-auth/login`, {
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
  options: InfisicalClientOptions,
  token: string,
): Promise<ReadonlyMap<string, string>> {
  const response = await send(options, listUrl(settings), {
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
 * The token lives for the second call only; nothing is kept.
 * @throws InfisicalFailure with the reason and the status; never a body, a token or a value.
 */
export async function fetchInfisicalSecrets(
  settings: InfisicalSettings,
  options: InfisicalClientOptions = {},
): Promise<ReadonlyMap<string, string>> {
  const token = await callWithRetries(options, () => login(settings, options));
  return callWithRetries(options, () => list(settings, options, token));
}
