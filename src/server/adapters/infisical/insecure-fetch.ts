// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import https from 'node:https';

// A `fetch` that accepts the certificate of an https server without checking it (E19-S13), for the operator whose Infisical
// runs on a LAN with a self-signed certificate. It is used for the two calls to Infisical when `INFISICAL_INSECURE_TLS=true`
// and for nothing else: not for GitHub, not for the process (`NODE_TLS_REJECT_UNAUTHORIZED` would be both). Node's own
// `fetch` takes no per-call TLS option without an extra package, so this speaks `node:https` and builds a `Response`.
// It behaves like `fetch` with `redirect: 'error'`: a 3xx answer is a failure, and the body is cut at 1 MiB + 1 byte.

/** More than any list of secrets; a longer answer is dropped, and the caller sees a failure. */
const MAX_BYTES = 1024 * 1024 + 1;

const isText = (value: string | undefined): value is string => value !== undefined;

/** The headers of the answer; a header that came several times (`set-cookie`) is kept as it came. */
function headersOf(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    for (const one of [value].flat().filter(isText)) {
      headers.append(name, one);
    }
  }
  return headers;
}

/** Reads the answer up to {@link MAX_BYTES} and settles the promise with a `Response`, or rejects. */
function collect(answer: IncomingMessage, resolve: (response: Response) => void, reject: (error: Error) => void): void {
  const status = Number(answer.statusCode); // always set on the answer to a request
  if (status >= 300 && status < 400) {
    answer.resume();
    reject(new TypeError('redirect refused'));
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  answer.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size >= MAX_BYTES) {
      answer.destroy(new RangeError('answer too long'));
      return;
    }
    chunks.push(chunk);
  });
  answer.on('error', reject);
  answer.on('end', () => {
    const body = Buffer.concat(chunks);
    resolve(new Response(body.length === 0 ? null : body, { status, headers: headersOf(answer.headers) }));
  });
}

/**
 * `fetch` over `node:https` with certificate verification off: for `https://` addresses only, `string` or `URL` or `Request`,
 * the method, the headers, a text body and the abort signal of `init`.
 */
export function insecureFetch(input: Parameters<typeof fetch>[0], init: RequestInit = {}): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return new Promise((resolve, reject) => {
    const request = https.request(
      url,
      // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification -- the point of this file: the operator asked for it with INFISICAL_INSECURE_TLS=true (https only, a warning at every start), and it is this one request, never the process
      {
        method: init.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init.headers)),
        rejectUnauthorized: false,
        signal: init.signal ?? undefined,
      },
      (answer) => {
        collect(answer, resolve, reject);
      },
    );
    request.on('error', reject);
    request.end(typeof init.body === 'string' ? init.body : undefined);
  });
}
