// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Entry point of `yarn db:migrate` (`node src/server/migrate.ts`, or `node dist/server/migrate.js` once built).
// Logic-free on purpose: the secrets are read from Infisical when it is switched on (boot-infisical.ts, E19-S13, the same step
// as the server's start) and everything else lives in adapters/db/migrate-cli.ts, tested there.
import path from 'node:path';
import process from 'node:process';
import { runMigrateCli } from './adapters/db/migrate-cli.ts';
import { loadInfisicalEnv } from './boot-infisical.ts';

const infisical = await loadInfisicalEnv({ env: process.env, signals: process });

process.exitCode =
  infisical === undefined
    ? 1
    : await runMigrateCli({ env: infisical.env, directory: path.resolve(import.meta.dirname, '../../migrations') });
