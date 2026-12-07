// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// `yarn soak:control`: proves that the server memory soak can fail. No database server is needed.
import process from 'node:process';
import { stdIo } from '../ci/lib/io.ts';
import { runMode, runSoakControl } from './control.ts';

process.exitCode = await runSoakControl({ io: stdIo, run: (mode) => runMode(mode) });
