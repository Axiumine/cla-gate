// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The GitHub of the soak: a `fetch` that answers what the server asks while it evaluates a pull request
// (fake-github-routes.ts, fake-github-answers.ts). It holds nothing but the first requests it did not know, so that it adds nothing to the memory it
// is measured with. Nothing here reaches a network.
import { type Answer, type FakeGitHubWorld, GITHUB_ORIGIN } from './fake-github-answers.ts';
import { answerOf } from './fake-github-routes.ts';

export interface FakeGitHub {
  readonly fetch: typeof fetch;
  /** The requests no route answered, as `METHOD /path`: the first few, each once. */
  readonly unknown: () => readonly string[];
}

const UNKNOWN_KEPT = 5;

const reply = ({ status, body }: Answer): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeGitHub(world: FakeGitHubWorld): FakeGitHub {
  const unknown = new Set<string>();
  const respond = (input: Parameters<typeof fetch>[0], init: RequestInit | undefined): Response => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== GITHUB_ORIGIN) {
      throw new TypeError(`the soak allows no request to ${url.origin}`);
    }
    const line = `${init?.method ?? 'GET'} ${url.pathname}`;
    const found = answerOf(world, line, init);
    if (found !== undefined) {
      return reply(found);
    }
    if (unknown.size < UNKNOWN_KEPT) {
      unknown.add(line);
    }
    return reply({ status: 404, body: { message: 'Not Found' } });
  };
  // A refusal rejects, as `fetch` does.
  const send = (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> =>
    Promise.resolve().then(() => respond(input, init));
  return { fetch: send, unknown: () => [...unknown] };
}
