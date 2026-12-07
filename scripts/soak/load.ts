// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Sends the requests of requests.ts to the listening server over the loopback interface. Every answer is checked and its
// body read to the end, and nothing of it is kept.
import type { Request, Site } from './requests.ts';

/** Requests in flight at once. */
const AT_ONCE = 10;
/**
 * The client addresses the requests are spread over (`x-forwarded-for`, trusted from the loopback), so that the rate limit
 * of one address is never reached. They are a fixed set: what the server keeps per address stops growing in the first rounds.
 */
const ADDRESSES = 250;

async function send(site: Site, request: Request, index: number): Promise<void> {
  const response = await fetch(`${site.address}${request.path}`, {
    method: request.method,
    headers: { ...request.headers, 'x-forwarded-for': `10.99.0.${(index % ADDRESSES) + 1}` },
    body: request.body ?? null,
  });
  await response.arrayBuffer();
  if (response.status !== request.status) {
    throw new Error(`${request.method} ${request.path} answered ${response.status}, expected ${request.status}`);
  }
}

/**
 * Sends every request, a few at a time; `first` is the number of requests sent before, which chooses the client addresses.
 * @throws Error for the first one whose status is not the expected one.
 */
export async function sendAll(site: Site, requests: readonly Request[], first: number): Promise<void> {
  for (let start = 0; start < requests.length; start += AT_ONCE) {
    const batch = requests.slice(start, start + AT_ONCE);
    await Promise.all(batch.map((request, offset) => send(site, request, first + start + offset)));
  }
}
