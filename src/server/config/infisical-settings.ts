// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import type { ConfigIssue } from './config-issue.ts';
import { given, problemsOf, type Values } from './infisical-rules.ts';
import { Secret } from './secret.ts';

// Where the secrets come from when the operator keeps them in Infisical (E19-S13). The server reads these seven variables
// before it reads anything else: with `INFISICAL_URL` set it logs in as a machine identity and fills the secret variables
// that are still unset (infisical-merge.ts); without it nothing changes. The values are checked by infisical-rules.ts, with
// the rules in words and never with a value, so a typo ends the start with a line that names the variable.

type Env = Readonly<Record<string, string | undefined>>;

/** What the server needs to log in to Infisical and name the secrets it reads. `clientSecret` is masked in logs and errors. */
export interface InfisicalSettings {
  /** The address of the instance without a trailing slash, for example `https://infisical.example.com`. */
  readonly url: string;
  readonly clientId: string;
  readonly clientSecret: Secret;
  readonly projectId: string;
  /** The slug of the environment, for example `prod`. */
  readonly environment: string;
  /** The folder the secrets are read from; `/` is the root. Sub-folders are not read. */
  readonly secretPath: string;
  /** Whether the certificate of the instance is accepted without being checked (a self-signed one): for the calls to Infisical only. */
  readonly insecureTls: boolean;
}

/** Off (no `INFISICAL_URL`, nothing set), invalid (the issues, all at once) or on (the settings). */
export type InfisicalReading =
  | { readonly kind: 'off' }
  | { readonly kind: 'invalid'; readonly issues: readonly ConfigIssue[] }
  | { readonly kind: 'on'; readonly settings: InfisicalSettings };

/**
 * Every variable of this feature, in the order the documentation lists them. `INFISICAL_CLIENT_SECRET_FILE` is the file
 * variant of the secret (secret-files.ts reads it into `INFISICAL_CLIENT_SECRET` first).
 * @internal Exported for the unit tests and the documentation tests (Knip ignores `@internal` exports in production mode).
 */
export const INFISICAL_VARIABLES = [
  'INFISICAL_URL',
  'INFISICAL_CLIENT_ID',
  'INFISICAL_CLIENT_SECRET',
  'INFISICAL_CLIENT_SECRET_FILE',
  'INFISICAL_PROJECT_ID',
  'INFISICAL_ENVIRONMENT',
  'INFISICAL_SECRET_PATH',
  'INFISICAL_INSECURE_TLS',
] as const;

/** The address without the slashes at its end, so `${url}/api/...` is always well formed. */
function withoutTrailingSlash(url: string): string {
  let end = url.length;
  while (end > 0 && url.at(end - 1) === '/') {
    end -= 1;
  }
  return url.slice(0, end);
}

/**
 * Reads the seven `INFISICAL_*` variables. Nothing set is `off`. Any of them set without `INFISICAL_URL` is `invalid` (a
 * forgotten address must not start a server that silently misses its secrets). With the address set, the identity, the
 * project and the environment are required, and every problem is reported at once. The secret of the identity is
 * expected in `INFISICAL_CLIENT_SECRET`: its `_FILE` variant has been read into it by then.
 */
export function readInfisicalSettings(env: Env): InfisicalReading {
  const values: Values = new Map(Object.entries(env));
  const url = given(values, 'INFISICAL_URL');
  if (url === '') {
    const stray = INFISICAL_VARIABLES.filter((name) => given(values, name) !== '');
    return stray.length === 0
      ? { kind: 'off' }
      : {
          kind: 'invalid',
          issues: stray.map((name) => ({ variable: name, rule: 'set only together with INFISICAL_URL' })),
        };
  }
  const issues = problemsOf(values, url);
  if (issues.length > 0) {
    return { kind: 'invalid', issues };
  }
  return {
    kind: 'on',
    settings: {
      url: withoutTrailingSlash(url),
      clientId: given(values, 'INFISICAL_CLIENT_ID'),
      clientSecret: new Secret(given(values, 'INFISICAL_CLIENT_SECRET')),
      projectId: given(values, 'INFISICAL_PROJECT_ID'),
      environment: given(values, 'INFISICAL_ENVIRONMENT'),
      secretPath: given(values, 'INFISICAL_SECRET_PATH') || '/',
      insecureTls: given(values, 'INFISICAL_INSECURE_TLS') === 'true',
    },
  };
}
