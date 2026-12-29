// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The CI server reaches no LAN (docs/ci-runners.md), so the jobs that used the shared PostgreSQL server of the LAN use a
// container of their own, set up as that server was: the same runtime role without a login, and the same CI role with no
// more rights than it had there, so that the tests run with the same privileges. lan-server-check.ts judges the result as it
// judged the shared server.
import type { Sink } from './env-sink.ts';
import type { LanDeps } from './lan-postgres.ts';
import type { Started } from './postgres-container.ts';
import type { CliDeps } from './postgres-deps.ts';
import { databaseUrl } from './postgres-run.ts';

/** The role the tests connect as: it logs in and creates databases, and is neither a superuser nor able to change roles. */
export const CI_ROLE = 'cla_ci';

/**
 * The statements the maintainer ran once on the shared server, for a server that lives as long as one job. `password` is the
 * hexadecimal one the helper made, so it needs no quoting.
 */
export function roleStatements(password: string): readonly string[] {
  return [
    'create role cla_app nologin',
    `create role ${CI_ROLE} login createdb connection limit 100 password '${password}'`,
    `alter role ${CI_ROLE} set lc_messages = 'C'`,
    `grant cla_app to ${CI_ROLE} with inherit false, set true`,
  ];
}

async function makeRoles(connect: LanDeps['connect'], url: string, password: string): Promise<void> {
  const admin = await connect(url);
  try {
    for (const statement of roleStatements(password)) {
      await admin.query(statement);
    }
  } finally {
    await admin.end();
  }
}

/**
 * Makes the roles in the container `started`, as its superuser, whose URL is never exported: the next steps get the URL of
 * the CI role, both as CI_DATABASE_URL (for `lan`) and as DATABASE_URL (for the tests).
 */
export async function shareServer(deps: CliDeps, sink: Sink, started: Started): Promise<void> {
  const password = deps.randomHex(24);
  sink.secret(password);
  await makeRoles(deps.connect, started.url, password);
  const url = databaseUrl(password, started.port, CI_ROLE);
  sink.set('CI_DATABASE_URL', url);
  sink.set('DATABASE_URL', url);
}
