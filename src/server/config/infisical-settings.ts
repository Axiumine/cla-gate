// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import type { ConfigIssue } from './config-issue.ts';
import { Secret } from './secret.ts';

// Where the secrets come from when the operator keeps them in Infisical (E19-S13). The server reads these six variables
// before it reads anything else: with `INFISICAL_URL` set it logs in as a machine identity and fills the secret variables
// that are still unset (infisical-merge.ts); without it nothing changes. The values are checked here, with the rules in
// words and never with a value, so a typo ends the start with a line that names the variable.

type Env = Readonly<Record<string, string | undefined>>;
/** The environment as a map, so a name is looked up and never used as a property key. */
type Values = ReadonlyMap<string, string | undefined>;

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
] as const;

const CLIENT_ID = /^[\x21-\x7E]{1,128}$/u;
const CLIENT_SECRET = /^[\x21-\x7E]{1,512}$/u;
const PROJECT_ID = /^[A-Za-z0-9-]{1,64}$/u;
const ENVIRONMENT = /^[a-z0-9_-]{1,64}$/u;
const SECRET_PATH = /^\/[A-Za-z0-9_./-]{0,255}$/u;

/** A variable's value; an unset variable is the empty string, so an empty one counts as unset like everywhere else in the configuration. */
function given(values: Values, name: string): string {
  return values.get(name) ?? '';
}

/** The address, or the rule it breaks: `https://` (`http://` outside production), a host, no credentials, no query. */
function urlProblem(text: string, production: boolean): string | undefined {
  const parsed = URL.parse(text);
  if (parsed === null || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
    return 'must be an https:// address (http:// outside production)';
  }
  if (parsed.protocol === 'http:' && production) {
    return 'must be an https:// address in production';
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    return 'must not hold credentials, a query or a fragment';
  }
  return undefined;
}

/** The address without the slashes at its end, so `${url}/api/...` is always well formed. */
function withoutTrailingSlash(url: string): string {
  let end = url.length;
  while (end > 0 && url.at(end - 1) === '/') {
    end -= 1;
  }
  return url.slice(0, end);
}

/** `INFISICAL_SECRET_PATH` as written, or the rule it breaks: starts with `/`, safe characters only, no `..` and no `//`. */
function pathProblem(text: string): string | undefined {
  if (!SECRET_PATH.test(text) || text.includes('//') || text.split('/').includes('..')) {
    return 'must start with / and hold letters, digits, - _ . and / only, with no empty or .. part';
  }
  return undefined;
}

/** One issue for `name` when the (set) value does not match `pattern`. */
function patternIssue(values: Values, name: string, pattern: RegExp, rule: string): ConfigIssue | undefined {
  const value = given(values, name);
  return value === '' || pattern.test(value) ? undefined : { variable: name, rule };
}

/** An issue for a variable that has to be set once `INFISICAL_URL` is. */
function missingIssue(values: Values, name: string): ConfigIssue | undefined {
  return given(values, name) === '' ? { variable: name, rule: 'required when INFISICAL_URL is set' } : undefined;
}

function isIssue(issue: ConfigIssue | undefined): issue is ConfigIssue {
  return issue !== undefined;
}

/** Every problem of the settings once `INFISICAL_URL` is set, in the order of {@link INFISICAL_VARIABLES}. */
function problemsOf(values: Values, url: string): readonly ConfigIssue[] {
  const production = values.get('NODE_ENV') === 'production';
  const urlRule = urlProblem(url, production);
  const secretPath = given(values, 'INFISICAL_SECRET_PATH');
  const pathRule = secretPath === '' ? undefined : pathProblem(secretPath);
  return [
    urlRule === undefined ? undefined : { variable: 'INFISICAL_URL', rule: urlRule },
    missingIssue(values, 'INFISICAL_CLIENT_ID') ??
      patternIssue(values, 'INFISICAL_CLIENT_ID', CLIENT_ID, 'must be 1 to 128 printable characters with no space'),
    missingIssue(values, 'INFISICAL_CLIENT_SECRET') ??
      patternIssue(
        values,
        'INFISICAL_CLIENT_SECRET',
        CLIENT_SECRET,
        'must be 1 to 512 printable characters with no space',
      ),
    missingIssue(values, 'INFISICAL_PROJECT_ID') ??
      patternIssue(values, 'INFISICAL_PROJECT_ID', PROJECT_ID, 'must be 1 to 64 letters, digits or hyphens'),
    missingIssue(values, 'INFISICAL_ENVIRONMENT') ??
      patternIssue(
        values,
        'INFISICAL_ENVIRONMENT',
        ENVIRONMENT,
        'must be the slug of the environment: 1 to 64 of a-z 0-9 - _',
      ),
    pathRule === undefined ? undefined : { variable: 'INFISICAL_SECRET_PATH', rule: pathRule },
  ].filter(isIssue);
}

/**
 * Reads the six `INFISICAL_*` variables. Nothing set is `off`. Any of them set without `INFISICAL_URL` is `invalid` (a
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
    },
  };
}
