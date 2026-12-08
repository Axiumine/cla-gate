// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// `yarn soak`: the memory soak of the server process (docs/quality-gates.md, Server memory soak).
import process from 'node:process';
import { stdIo } from '../ci/lib/io.ts';
import { runSoakCli } from './cli.ts';

process.exitCode = await runSoakCli(process.argv.slice(2), process.env, stdIo);
