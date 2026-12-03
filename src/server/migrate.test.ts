// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import path from 'node:path';
import process from 'node:process';
import { expect, onTestFinished, test, vi } from 'vitest';
import { exists } from '../../scripts/ci/lib/test-support.ts';
import type { MigrateCliOptions } from './adapters/db/migrate-cli.ts';

// migrate.ts runs on import: these tests are its entry test. The success path is covered through runMigrateCli.

async function importMigrate(databaseUrl: string): Promise<string> {
  vi.stubEnv('DATABASE_URL', databaseUrl);
  vi.stubEnv('MIGRATION_DATABASE_URL', '');
  vi.resetModules();
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });
  await import('./migrate.ts');
  return stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
}

test('the entry finds the migrations directory, tries the database and fails with exit code 1 when it is down', async () => {
  const printed = await importMigrate('postgres://owner:s3cr3t-pw@127.0.0.1:1/cla');
  expect(process.exitCode).toBe(1);
  expect(printed).toContain('migration failed: ');
  expect(printed).toContain('ECONNREFUSED');
  expect(printed).not.toContain('ENOENT');
  expect(printed).not.toContain('s3cr3t-pw');
});

test('the entry hands the CLI the migrations folder of the repository and the process environment', async () => {
  const runMigrateCli = vi.fn<(options: MigrateCliOptions) => Promise<number>>(() => Promise.resolve(0));
  vi.doMock('./adapters/db/migrate-cli.ts', () => ({ runMigrateCli }));
  vi.resetModules();
  onTestFinished(() => {
    vi.doUnmock('./adapters/db/migrate-cli.ts');
    process.exitCode = undefined;
  });
  await import('./migrate.ts');
  const options = runMigrateCli.mock.calls[0]?.[0];
  expect(options?.env).toBe(process.env);
  expect(exists(path.join(options?.directory ?? '', '001_initial.sql'))).toBe(true);
  expect(process.exitCode).toBe(0);
});

test('the entry reports an invalid environment by variable name', async () => {
  const printed = await importMigrate('');
  expect(process.exitCode).toBe(1);
  expect(printed).toBe(
    'migration failed: DATABASE_URL: must be a postgres:// or postgresql:// connection string (required; set it, or DATABASE_URL_FILE)\n',
  );
});

// E19-S13: the entry reads the secrets from Infisical first, like the server's start does.

const IDENTITY_CANARY = 'CLIENT-SECRET-CANARY';

function infisicalEnv(): void {
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('MIGRATION_DATABASE_URL', '');
  vi.stubEnv('INFISICAL_URL', 'https://infisical.example.com');
  vi.stubEnv('INFISICAL_CLIENT_ID', 'client-id-1');
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret -- made-up value: the test proves that the client secret of the identity is on no line the entry prints
  vi.stubEnv('INFISICAL_CLIENT_SECRET', IDENTITY_CANARY);
  vi.stubEnv('INFISICAL_PROJECT_ID', 'project-1');
  vi.stubEnv('INFISICAL_ENVIRONMENT', 'prod');
}

async function importWithInfisical(answer: (url: string) => Response): Promise<string> {
  infisicalEnv();
  vi.stubGlobal('fetch', (input: unknown) => Promise.resolve(answer(String(input))));
  vi.resetModules();
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    process.exitCode = undefined;
  });
  await import('./migrate.ts');
  return stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
}

test('the entry migrates the database whose address only Infisical has', async () => {
  const printed = await importWithInfisical((url) =>
    url.includes('/login')
      ? Response.json({ accessToken: 'token' })
      : Response.json({
          secrets: [{ secretKey: 'DATABASE_URL', secretValue: 'postgres://owner:s3cr3t-pw@127.0.0.1:1/cla' }],
        }),
  );
  expect(process.exitCode).toBe(1);
  expect(printed).toContain('migration failed: ');
  expect(printed).toContain('ECONNREFUSED');
  expect(printed).not.toContain('s3cr3t-pw');
  expect(printed).not.toContain(IDENTITY_CANARY);
});

test('the entry stops with exit code 1 and one line when Infisical refuses the login, and opens no database', async () => {
  const printed = await importWithInfisical(() => Response.json({ message: 'no' }, { status: 401 }));
  expect(process.exitCode).toBe(1);
  expect(printed).toBe(
    'INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET: Infisical refused the login of the machine identity (HTTP 401)\n',
  );
});
