// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import type { Logger } from 'pino';
import { InfisicalFailure } from './adapters/infisical/failure.ts';
import { fetchInfisicalSecrets } from './adapters/infisical/secrets.ts';
import { reportConfigError } from './boot-config.ts';
import { ConfigError } from './config/config-error.ts';
import type { ConfigIssue } from './config/config-issue.ts';
import { mergeInfisicalSecrets } from './config/infisical-merge.ts';
import { readInfisicalSettings } from './config/infisical-settings.ts';
import { resolveSecretFiles } from './config/secret-files.ts';
import type { ProcessLike } from './shutdown.ts';

// The first step of the start when the operator keeps the secrets in Infisical (E19-S13): before the configuration is read,
// the secrets that are still unset are fetched and put into the environment, so the schema sees exactly what it would have
// seen had the operator written them there. With no `INFISICAL_URL` nothing happens. A failure ends the start with a line
// that names the variables to look at, and never a body, a token or a value: a server that comes up without the secrets it
// was told to read, or with the ones of an older day, is worse than one that stays down.

type Env = Readonly<Record<string, string | undefined>>;

export interface InfisicalBootOptions {
  readonly env: Env;
  readonly signals: ProcessLike;
  /** Where a problem is reported, one line each. Defaults to stderr. */
  readonly err?: ((line: string) => void) | undefined;
  /** How requests to Infisical are sent. Defaults to the global `fetch`; tests inject a fake. */
  readonly fetch?: typeof fetch | undefined;
  /** Waits between the tries of a call. Defaults to a timer; tests pass a recording fake. */
  readonly sleep?: ((milliseconds: number) => Promise<unknown>) | undefined;
}

/** The environment to configure the server from. */
export interface InfisicalEnv {
  readonly env: Env;
  /** Whether Infisical is switched on (`INFISICAL_URL` is set). */
  readonly enabled: boolean;
  /** The names (never the values) of the variables that Infisical filled in. */
  readonly applied: readonly string[];
  /** Whether the certificate of Infisical is accepted without being checked (`INFISICAL_INSECURE_TLS=true`): the start logs a warning. */
  readonly insecureTls: boolean;
}

/** The line a failed read ends the start with: the variables to check and the cause, in words and numbers only. */
function issueOf(failure: InfisicalFailure): ConfigIssue {
  const status = failure.status === undefined ? '' : ` (HTTP ${failure.status})`;
  switch (failure.reason) {
    case 'login_refused':
      return {
        variable: 'INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET',
        rule: `Infisical refused the login of the machine identity${status}`,
      };
    case 'secrets_refused':
      return {
        variable: 'INFISICAL_PROJECT_ID, INFISICAL_ENVIRONMENT, INFISICAL_SECRET_PATH',
        rule: `Infisical refused the list of the secrets${status}; check the names and that the identity may read them`,
      };
    case 'unexpected_response':
      return {
        variable: 'INFISICAL_URL',
        rule: `the answer of the server is not the one of the Infisical API${status}`,
      };
    case 'unreachable':
      return {
        variable: 'INFISICAL_URL',
        rule: `Infisical does not answer${status}; check the address and the network`,
      };
  }
}

/**
 * Reads the secrets of the instance from Infisical into the environment. `INFISICAL_CLIENT_SECRET_FILE` is read first, like
 * every secret file. Ends in undefined, with the exit code set to 1, when the settings are invalid or Infisical cannot be read.
 */
export async function loadInfisicalEnv(options: InfisicalBootOptions): Promise<InfisicalEnv | undefined> {
  const file = resolveSecretFiles(options.env, ['INFISICAL_CLIENT_SECRET']);
  const reading = readInfisicalSettings(file.env);
  const issues = [
    ...file.issues,
    ...(reading.kind === 'invalid' ? reading.issues.filter((issue) => !file.failed.has(issue.variable)) : []),
  ];
  if (issues.length > 0) {
    reportConfigError(new ConfigError(issues), options);
    return undefined;
  }
  if (reading.kind !== 'on') {
    return { env: options.env, enabled: false, applied: [], insecureTls: false };
  }
  try {
    const fetched = await fetchInfisicalSecrets(reading.settings, { fetch: options.fetch, sleep: options.sleep });
    const merged = mergeInfisicalSecrets(options.env, fetched);
    return { env: merged.env, enabled: true, applied: merged.applied, insecureTls: reading.settings.insecureTls };
  } catch (error) {
    if (!(error instanceof InfisicalFailure)) {
      throw error;
    }
    reportConfigError(new ConfigError([issueOf(error)]), options);
    return undefined;
  }
}

/**
 * The two lines the start logs about Infisical once the logger exists: a warning on every start that does not check the
 * certificate of Infisical (`INFISICAL_INSECURE_TLS=true`), and the NAMES (never the values) of the variables it filled.
 */
export function logInfisical(logger: Logger, infisical: InfisicalEnv): void {
  if (infisical.insecureTls) {
    logger.warn('infisical.tls_verification_off');
  }
  if (infisical.enabled) {
    logger.info({ variables: infisical.applied }, 'infisical.secrets_applied');
  }
}
