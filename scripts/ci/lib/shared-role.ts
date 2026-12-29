// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The CI server reaches no LAN (docs/ci-runners.md), so the jobs that used the shared PostgreSQL server of the LAN use a
// container of their own, set up as that server was: the same runtime role without a login, and the same CI role with no
// more rights than it had there, so that the tests run with the same privileges. lan-server-check.ts judges the result as it
// judged the shared server.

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
