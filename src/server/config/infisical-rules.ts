// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import type { ConfigIssue } from './config-issue.ts';

// The rules the INFISICAL_* variables have to satisfy (E19-S13), in words and never with a value: the address, the identity,
// the project, the environment, the folder and the switch for a certificate nobody signed. infisical-settings.ts applies them.

/** The environment as a map, so a name is looked up and never used as a property key. */
export type Values = ReadonlyMap<string, string | undefined>;

const CLIENT_ID = /^[\x21-\x7E]{1,128}$/u;
const CLIENT_SECRET = /^[\x21-\x7E]{1,512}$/u;
const PROJECT_ID = /^[A-Za-z0-9-]{1,64}$/u;
const ENVIRONMENT = /^[a-z0-9_-]{1,64}$/u;
const SECRET_PATH = /^\/[A-Za-z0-9_./-]{0,255}$/u;

/** A variable's value; an unset variable is the empty string, so an empty one counts as unset like everywhere else in the configuration. */
export function given(values: Values, name: string): string {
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

/** `INFISICAL_SECRET_PATH` as written, or the rule it breaks: starts with `/`, safe characters only, no `..` and no `//`. */
function pathProblem(text: string): string | undefined {
  if (!SECRET_PATH.test(text) || text.includes('//') || text.split('/').includes('..')) {
    return 'must start with / and hold letters, digits, - _ . and / only, with no empty or .. part';
  }
  return undefined;
}

/** `INFISICAL_INSECURE_TLS`: exactly `true` or `false`, and `true` only means something for an `https://` address. */
function tlsProblem(text: string, url: string): string | undefined {
  if (text !== 'true' && text !== 'false') {
    return 'must be exactly true or false';
  }
  return text === 'true' && !url.toLowerCase().startsWith('https:') ? 'applies to an https:// address only' : undefined;
}

/** One issue for `name` when its (set) value is not accepted by `isValid`. */
function invalidIssue(
  values: Values,
  name: string,
  isValid: (value: string) => boolean,
  rule: string,
): ConfigIssue | undefined {
  const value = given(values, name);
  return value === '' || isValid(value) ? undefined : { variable: name, rule };
}

/** An issue for a variable that has to be set once `INFISICAL_URL` is. */
function missingIssue(values: Values, name: string): ConfigIssue | undefined {
  return given(values, name) === '' ? { variable: name, rule: 'required when INFISICAL_URL is set' } : undefined;
}

function isIssue(issue: ConfigIssue | undefined): issue is ConfigIssue {
  return issue !== undefined;
}

/** The identity, the project and the environment: required, and each of a shape. */
function requiredProblems(values: Values): readonly (ConfigIssue | undefined)[] {
  return [
    missingIssue(values, 'INFISICAL_CLIENT_ID') ??
      invalidIssue(
        values,
        'INFISICAL_CLIENT_ID',
        (value) => CLIENT_ID.test(value),
        'must be 1 to 128 printable characters with no space',
      ),
    missingIssue(values, 'INFISICAL_CLIENT_SECRET') ??
      invalidIssue(
        values,
        'INFISICAL_CLIENT_SECRET',
        (value) => CLIENT_SECRET.test(value),
        'must be 1 to 512 printable characters with no space',
      ),
    missingIssue(values, 'INFISICAL_PROJECT_ID') ??
      invalidIssue(
        values,
        'INFISICAL_PROJECT_ID',
        (value) => PROJECT_ID.test(value),
        'must be 1 to 64 letters, digits or hyphens',
      ),
    missingIssue(values, 'INFISICAL_ENVIRONMENT') ??
      invalidIssue(
        values,
        'INFISICAL_ENVIRONMENT',
        (value) => ENVIRONMENT.test(value),
        'must be the slug of the environment: 1 to 64 of a-z 0-9 - _',
      ),
  ];
}

/** Every problem of the settings once `INFISICAL_URL` is set, in the order of the documentation. */
export function problemsOf(values: Values, url: string): readonly ConfigIssue[] {
  const urlRule = urlProblem(url, values.get('NODE_ENV') === 'production');
  const secretPath = given(values, 'INFISICAL_SECRET_PATH');
  const pathRule = secretPath === '' ? undefined : pathProblem(secretPath);
  const insecure = given(values, 'INFISICAL_INSECURE_TLS');
  const tlsRule = insecure === '' ? undefined : tlsProblem(insecure, url);
  return [
    urlRule === undefined ? undefined : { variable: 'INFISICAL_URL', rule: urlRule },
    ...requiredProblems(values),
    pathRule === undefined ? undefined : { variable: 'INFISICAL_SECRET_PATH', rule: pathRule },
    tlsRule === undefined ? undefined : { variable: 'INFISICAL_INSECURE_TLS', rule: tlsRule },
  ].filter(isIssue);
}
