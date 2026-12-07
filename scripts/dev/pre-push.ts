// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The one job of the pre-push hook (lefthook.yml): the push gate, except for a promotion. Logic-free on purpose: everything
// lives in lib/pre-push.ts.
import process from 'node:process';
import { stdIo } from '../ci/lib/io.ts';
import { runPrePush, systemPrePushDeps } from './lib/pre-push.ts';

process.exitCode = await runPrePush(systemPrePushDeps(process.cwd()), stdIo);
