// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// `node scripts/ci/postgres-tests.ts lan|roles|parity` (yarn ci:postgres-tests): the real-Postgres test runs of the CI jobs
// `postgres` and `postgres-parity`. CI only. Logic-free on purpose: everything lives in lib/postgres-tests-cli.ts.
import process from 'node:process';
import { stdIo } from './lib/io.ts';
import { runPostgresTestsCli } from './lib/postgres-tests-cli.ts';
import { systemDeps } from './lib/postgres-tests-deps.ts';

process.exitCode = await runPostgresTestsCli(process.argv.slice(2), process.env, stdIo, systemDeps);
