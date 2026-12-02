// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { setTimeout as sleepFor } from 'node:timers/promises';
import { InfisicalFailure, type InfisicalFailureReason } from './failure.ts';

// The HTTP half of the Infisical client (E19-S13): one request with a timeout and no redirect, the body read as bounded JSON,
// the status read as a failure, and the tries. Nothing Infisical answers reaches an error: the secrets are in that body.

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

export interface InfisicalClientOptions {
  /** Defaults to the global `fetch` (or, for a self-signed certificate, to `insecureFetch`), read at call time so a test that intercepts it later is seen. */
  readonly fetch?: typeof fetch | undefined;
  /** Waits between two tries. Defaults to a timer; tests pass a recording fake. */
  readonly sleep?: ((milliseconds: number) => Promise<unknown>) | undefined;
  /** Defaults to {@link INFISICAL_TIMEOUT_MS}. */
  readonly timeoutMs?: number | undefined;
}

/** The text of the answer, as JSON. @throws InfisicalFailure `unreachable` when it breaks off, `unexpected_response` when it is too long or not JSON. */
export async function bodyOf(response: Response): Promise<unknown> {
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

/** Sends the request with `send`. @throws InfisicalFailure `unreachable` when no answer comes (network failure, timeout, redirect, a certificate that is refused). */
export async function sendRequest(
  send: typeof fetch,
  options: InfisicalClientOptions,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await send(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? INFISICAL_TIMEOUT_MS),
    });
  } catch {
    throw new InfisicalFailure('unreachable');
  }
}

/** What a status other than a success means: 5xx, 429 and 408 are Infisical's trouble (worth another try), the rest is a refusal. */
export function failureOf(status: number, refused: InfisicalFailureReason): InfisicalFailure {
  return status >= 500 || status === 429 || status === 408
    ? new InfisicalFailure('unreachable', status)
    : new InfisicalFailure(refused, status);
}

/** One call, tried up to {@link ATTEMPTS} times while the failure is `unreachable`; a refusal or a strange answer ends it at once. */
export async function callWithRetries<T>(options: InfisicalClientOptions, attempt: () => Promise<T>): Promise<T> {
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
