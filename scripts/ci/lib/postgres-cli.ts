// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { printable } from '../../code-caps/types.ts';
import { ownedName } from './container-owner.ts';
import type { Env } from './env.ts';
import { sinkFor } from './env-sink.ts';
import { reportLines } from './errors.ts';
import type { Io } from './io.ts';
import { prepareLan } from './lan-postgres.ts';
import { type Started, startPostgres, stopPostgres } from './postgres-container.ts';
import type { CliDeps } from './postgres-deps.ts';
import { databaseUrl, POSTGRES_OWNER } from './postgres-run.ts';
import { CI_ROLE, roleStatements } from './shared-role.ts';

const USAGE = 'usage: ci-postgres <start|start-shared|stop|lan>';

/**
 * `cla-pg-<run id>-<attempt>-<random>`: unique per run and attempt, see {@link ownedName}.
 */
export function containerName(env: Env, hex: string): string {
  return ownedName(POSTGRES_OWNER, env, hex);
}

/** A healthy container whose name is exported and whose superuser password is masked. */
async function startContainer(env: Env, io: Io, deps: CliDeps): Promise<Started> {
  const sink = sinkFor(env, io, deps.appendFile);
  const password = deps.randomHex(24);
  const name = containerName(env, deps.randomHex(4));
  // Mask first, export the name before docker runs: a failure from here on can still be cleaned up by `stop`.
  sink.secret(password);
  sink.set('CLA_PG_CONTAINER', name);
  return startPostgres(deps, { name, password });
}

async function start(env: Env, io: Io, deps: CliDeps): Promise<number> {
  const started = await startContainer(env, io, deps);
  sinkFor(env, io, deps.appendFile).set('DATABASE_URL', started.url);
  io.out(`container ${started.name} is healthy on 127.0.0.1:${started.port}`);
  return 0;
}

/**
 * The stand-in of the shared server: a container with the roles that server had, whose superuser URL is never exported. The
 * next steps get the URL of the CI role, both as CI_DATABASE_URL (for `lan`) and as DATABASE_URL (for the tests).
 */
async function startShared(env: Env, io: Io, deps: CliDeps): Promise<number> {
  const started = await startContainer(env, io, deps);
  const sink = sinkFor(env, io, deps.appendFile);
  const password = deps.randomHex(24);
  sink.secret(password);
  const admin = await deps.connect(started.url);
  try {
    for (const statement of roleStatements(password)) {
      await admin.query(statement);
    }
  } finally {
    await admin.end();
  }
  const url = databaseUrl(password, started.port, CI_ROLE);
  sink.set('CI_DATABASE_URL', url);
  sink.set('DATABASE_URL', url);
  io.out(`container ${started.name} is healthy on 127.0.0.1:${started.port}, with the role ${CI_ROLE}`);
  return 0;
}

async function stop(env: Env, io: Io, deps: CliDeps): Promise<number> {
  const name = env['CLA_PG_CONTAINER'] ?? '';
  if (name === '') {
    io.out('no container recorded in CLA_PG_CONTAINER: nothing to remove');
    return 0;
  }
  io.out(`container ${printable(name)}: ${await stopPostgres(deps.exec, name)}`);
  return 0;
}

async function lan(env: Env, io: Io, deps: CliDeps): Promise<number> {
  await prepareLan(env, io, deps);
  return 0;
}

const COMMANDS = new Map([
  ['start', start],
  ['start-shared', startShared],
  ['stop', stop],
  ['lan', lan],
]);

/** Exit code: 0 ok, 1 failure, 2 usage. `start`, `start-shared`, `stop` and `lan` are the only commands. */
export async function runPostgresCli(argv: readonly string[], env: Env, io: Io, deps: CliDeps): Promise<number> {
  const [command = ''] = argv;
  const action = argv.length === 1 ? COMMANDS.get(command) : undefined;
  if (action === undefined) {
    io.err(USAGE);
    return 2;
  }
  try {
    return await action(env, io, deps);
  } catch (error) {
    reportLines('ci-postgres', command, error).forEach((line) => {
      io.err(line);
    });
    return 1;
  }
}
