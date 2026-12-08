// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';

const REPOSITORY = path.resolve(import.meta.dirname, '../..');

afterEach(() => {
  process.exitCode = undefined;
  vi.doUnmock('./cli.ts');
  vi.doUnmock('./control.ts');
  vi.resetModules();
});

test('soak hands its arguments, the environment and the streams to the CLI and sets its exit code', async () => {
  const runSoakCli = vi.fn(() => Promise.resolve(3));
  vi.doMock('./cli.ts', () => ({ runSoakCli }));
  vi.resetModules();
  const argv = process.argv;
  process.argv = ['node', 'soak.ts', 'leaking'];
  try {
    await import('./soak.ts');
  } finally {
    process.argv = argv;
  }
  const { stdIo } = await import('../ci/lib/io.ts');
  expect(runSoakCli).toHaveBeenCalledExactlyOnceWith(['leaking'], process.env, stdIo);
  expect(process.exitCode).toBe(3);
});

test('soak-control runs every case through the real entry and sets its exit code', async () => {
  const runSoakControl = vi.fn(({ run }: { run: (mode: string) => Promise<number> }) => run('clean'));
  const runMode = vi.fn(() => Promise.resolve(1));
  vi.doMock('./control.ts', () => ({ runSoakControl, runMode }));
  vi.resetModules();
  await import('./soak-control.ts');
  const { stdIo } = await import('../ci/lib/io.ts');
  expect(runSoakControl).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ io: stdIo }));
  expect(runMode).toHaveBeenCalledExactlyOnceWith('clean');
  expect(process.exitCode).toBe(1);
});

test('yarn soak runs the server mode with the collector exposed, and yarn soak:control the control', () => {
  const { scripts } = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync(path.join(REPOSITORY, 'package.json'), 'utf8')));
  expect(scripts['soak']).toBe('node --expose-gc scripts/soak/soak.ts server');
  expect(scripts['soak:control']).toBe('node scripts/soak/soak-control.ts');
});
