// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { labelOf, type Owner } from './container-owner.ts';
import { LOOPBACK } from './ports.ts';

/**
 * Tag and digest: the tag documents the major version, the digest pins the image. Bump both together, ideally with the
 * PGlite pin in package.json (PGlite 0.6.3 is PostgreSQL 19.0).
 */
export const POSTGRES_IMAGE = 'postgres:19@sha256:4ea94de574c17f0372722806c949757050fbb1cd7648410fe45d6bba275cc00e';

/**
 * Every container name this helper creates starts with `cla-pg-` and carries the label `cla-gate.ci=postgres`, so a
 * leftover can be found with `docker ps -a --filter label=...`, and so that `stop` removes nothing else: the Docker
 * daemon is shared with other repositories.
 */
export const POSTGRES_OWNER: Owner = { prefix: 'cla-pg-', labelKey: 'cla-gate.ci', labelValue: 'postgres' };
export const CONTAINER_LABEL = labelOf(POSTGRES_OWNER);

/** The password reaches docker through its environment (`-e POSTGRES_PASSWORD` without a value), never through argv. */
export function runArguments(name: string, port: number, image: string): string[] {
  // The container side of the mapping is Postgres' own port inside the container; the host side is the random one.
  return [
    'run',
    '--detach',
    '--name',
    name,
    '--label',
    CONTAINER_LABEL,
    '--publish',
    `${LOOPBACK}:${port}:5432`,
    '--env',
    'POSTGRES_USER=postgres',
    '--env',
    'POSTGRES_PASSWORD',
    // TCP on purpose: during initialisation the image runs a temporary server that listens on its socket only, and a
    // socket check would report healthy too early.
    '--health-cmd',
    `pg_isready -h ${LOOPBACK} -U postgres`,
    '--health-interval',
    '2s',
    '--health-timeout',
    '3s',
    '--health-retries',
    '30',
    image,
  ];
}

export function databaseUrl(password: string, port: number, user = 'postgres'): string {
  return `postgres://${user}:${password}@${LOOPBACK}:${port}/postgres`;
}
