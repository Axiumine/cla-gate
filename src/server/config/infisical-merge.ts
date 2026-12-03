// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { SECRET_VARIABLES } from './secret-files.ts';

// Which of the secrets read from Infisical (E19-S13) end up in the environment. Only the secret variables of the server
// are taken, whatever else the project holds: an Infisical project may not set `NODE_OPTIONS`, `HOST` or `PUBLIC_BASE_URL`.
// A value the operator set (`N`) or pointed at (`N_FILE`) always wins, so Infisical fills what is missing and an explicit
// setting stays an explicit setting.

type Env = Readonly<Record<string, string | undefined>>;

/** What {@link mergeInfisicalSecrets} makes of an environment. */
export interface MergedSecrets {
  /** The environment with the taken secrets added; every other entry as it was. */
  readonly env: Env;
  /** The names (never the values) of the variables that were taken, in the order of `SECRET_VARIABLES`. */
  readonly applied: readonly string[];
}

/** Whether the operator gave this variable a value or a file; an empty one counts as unset. */
function isGiven(given: ReadonlyMap<string, string | undefined>, name: string): boolean {
  return (given.get(name) ?? '') !== '' || (given.get(`${name}_FILE`) ?? '') !== '';
}

/**
 * Adds to `env` each secret variable that `fetched` has with a value and that `env` does not give. An empty value in
 * Infisical counts as unset, like an empty variable.
 */
export function mergeInfisicalSecrets(env: Env, fetched: ReadonlyMap<string, string>): MergedSecrets {
  const given = new Map(Object.entries(env));
  const taken: [string, string][] = [];
  for (const name of SECRET_VARIABLES) {
    const value = fetched.get(name);
    if (value !== undefined && value !== '' && !isGiven(given, name)) {
      taken.push([name, value]);
    }
  }
  return { env: { ...env, ...Object.fromEntries(taken) }, applied: taken.map(([name]) => name) };
}
