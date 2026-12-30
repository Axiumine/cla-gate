// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tempDir } from '../code-caps/test-support.ts';
import { ciJobs } from '../semgrep-rules/test-support.ts';
import { findOnPath, symlink, writeExecutable } from './lib/test-support.ts';

// Runs the preflight step of the jobs of the CI workflows (.github/workflows/ci.yml, integration.yml, candidate.yml and
// mutation.yml) for real, in bash, against a directory of stub tools.

const jobs = new Map(ciJobs());

function preflight(job: string): string {
  const script = jobs.get(job)?.steps[0]?.run;
  if (script === undefined) {
    throw new Error(`no preflight in job ${job}`);
  }
  return script;
}

const DF_ROOM = (mib: number) =>
  `printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/x 99999999 1 ${mib * 1024} 1%% /\\n'`;

interface Machine {
  /** Tools to provide as stubs that exit with the given code, or run the given shell text; a missing key means "not installed". */
  readonly stubs?: Readonly<Record<string, number | string>>;
  /** Default tools (git, curl, tar) to leave out. */
  readonly without?: readonly string[];
  /** MiB of free space the stub `df` reports. */
  readonly freeMib?: number;
}

/** Runs `script` in bash with a PATH that holds only stubs (and awk, uname, id for the script's own use). */
function run(script: string, machine: Machine) {
  const bin = tempDir();
  const stubs = { git: 0, curl: 0, tar: 0, ...machine.stubs };
  for (const [tool, code] of Object.entries(stubs).filter(([name]) => !(machine.without ?? []).includes(name))) {
    const body = typeof code === 'string' ? code : `echo "stub ${tool} $*"\nexit ${code}`;
    writeExecutable(path.join(bin, tool), `#!/bin/sh\n${body}\n`);
  }
  writeExecutable(path.join(bin, 'df'), `#!/bin/sh\n${DF_ROOM(machine.freeMib ?? 10_000)}\n`);
  for (const tool of ['awk', 'uname', 'id']) {
    symlink(findOnPath(tool), path.join(bin, tool));
  }
  const result = spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    cwd: bin,
    env: { PATH: bin },
    encoding: 'utf8',
  });
  return { code: result.status, out: result.stdout };
}

test.each([['static'], ['coverage-shard'], ['coverage'], ['leaks']])(
  'the %s preflight passes with git, curl, tar and room, and reports the runner',
  (job) => {
    const { code, out } = run(preflight(job), {});
    expect(code).toBe(0);
    expect(out).toMatch(/^runner: Linux \w+, user [\w-]+\n/);
    expect(out).toContain('free space in the workspace: 10000 MiB');
  },
);

test.each([['git'], ['curl'], ['tar']])('a runner without %s fails fast and says so', (tool) => {
  const { code, out } = run(preflight('static'), { without: [tool] });
  expect(code).toBe(1);
  expect(out).toContain(`::error title=Runner preflight::missing on this runner: ${tool} (docs/ci-runners.md`);
});

test('a runner without several tools lists them all', () => {
  const { out } = run(preflight('coverage'), { without: ['git', 'tar'] });
  expect(out).toContain('::error title=Runner preflight::missing on this runner: git tar (');
});

test('a runner short of disk space fails fast and says how much it has', () => {
  const { code, out } = run(preflight('coverage'), { freeMib: 100 });
  expect(code).toBe(1);
  expect(out).toContain('::error title=Runner preflight::only 100 MiB free in the workspace, 4096 needed');
});

test('exactly 4096 MiB is enough', () => {
  expect(run(preflight('static'), { freeMib: 4096 }).code).toBe(0);
});

const DOCKER_JOBS = [['postgres'], ['e2e'], ['caddy'], ['container'], ['postgres-parity'], ['server-soak'], ['qodana']];

test.each(DOCKER_JOBS)('the %s preflight needs a Docker daemon the runner user can reach', (job) => {
  // python3 is there for the `qodana` job, which reads its token with it.
  const missing = run(preflight(job), { stubs: { python3: 0 } });
  expect(missing.code).toBe(1);
  expect(missing.out).toContain('::error title=Runner preflight::the Docker daemon is not reachable by');
  const broken = run(preflight(job), { stubs: { python3: 0, docker: 1 } });
  expect(broken.code).toBe(1);
  expect(broken.out).toContain('the Docker daemon is not reachable');
});

test.each(DOCKER_JOBS)('the %s preflight passes with a working daemon and prints its version', (job) => {
  const { code, out } = run(preflight(job), { stubs: { python3: 0, docker: 0 } });
  expect(code).toBe(0);
  expect(out).toContain('docker server stub docker version --format {{.Server.Version}}');
});

test('the qodana preflight fails fast and says so when python3 is missing', () => {
  const { code, out } = run(preflight('qodana'), { stubs: { docker: 0 } });
  expect(code).toBe(1);
  expect(out).toContain('::error title=Runner preflight::missing on this runner: python3 (docs/ci-runners.md');
});

test('the container preflight also needs Compose v2, and says so when only the daemon is there', () => {
  const withoutCompose = 'if [ "$1" = compose ]; then exit 1; fi\necho "stub docker $*"';
  const { code, out } = run(preflight('container'), { stubs: { docker: withoutCompose } });
  expect(code).toBe(1);
  expect(out).toContain('::error title=Runner preflight::Docker Compose v2 (docker compose) is not available to');
  expect(out).not.toContain('the Docker daemon is not reachable');
});

test('the container preflight prints the versions of the daemon and of Compose', () => {
  const { code, out } = run(preflight('container'), { stubs: { docker: 0 } });
  expect(code).toBe(0);
  expect(out).toContain('docker server stub docker version --format {{.Server.Version}}, stub docker compose version');
});

test('the semgrep preflight passes with git, curl, tar, python3 and pipx, and needs no Docker', () => {
  const { code, out } = run(preflight('semgrep'), { stubs: { python3: 0, pipx: 0 } });
  expect(code).toBe(0);
  expect(out).toMatch(/^runner: Linux \w+, user [\w-]+\n/);
  expect(out).not.toContain('docker');
});

test.each([['python3'], ['pipx']])('the semgrep preflight fails fast and says so when %s is missing', (tool) => {
  const stubs = tool === 'pipx' ? { python3: 0 } : { pipx: 0 };
  const { code, out } = run(preflight('semgrep'), { stubs });
  expect(code).toBe(1);
  expect(out).toContain(`::error title=Runner preflight::missing on this runner: ${tool} (docs/ci-runners.md`);
});

test('the semgrep preflight lists everything that is missing, and still checks the disk space', () => {
  const stubs = { python3: 0, pipx: 0 };
  expect(run(preflight('semgrep'), { stubs, without: ['git', 'pipx'] }).out).toContain(
    'missing on this runner: git pipx (',
  );
  expect(run(preflight('semgrep'), { stubs, freeMib: 100 }).out).toContain('only 100 MiB free in the workspace');
});

test('the trivy preflight passes with git, curl, tar and sha256sum, and needs no Docker', () => {
  const { code, out } = run(preflight('trivy'), { stubs: { sha256sum: 0 } });
  expect(code).toBe(0);
  expect(out).toMatch(/^runner: Linux \w+, user [\w-]+\n/);
  expect(out).not.toContain('docker');
});

test.each([['git'], ['curl'], ['tar'], ['sha256sum']])(
  'the trivy preflight fails fast and says so when %s is missing',
  (tool) => {
    const { code, out } = run(preflight('trivy'), { stubs: { sha256sum: 0 }, without: [tool] });
    expect(code).toBe(1);
    expect(out).toContain(`::error title=Runner preflight::missing on this runner: ${tool} (docs/ci-runners.md`);
  },
);

test('the trivy preflight lists everything that is missing, and still checks the disk space', () => {
  expect(run(preflight('trivy'), {}).out).toContain('missing on this runner: sha256sum (');
  expect(run(preflight('trivy'), { stubs: { sha256sum: 0 }, without: ['git', 'tar'] }).out).toContain(
    'missing on this runner: git tar (',
  );
  expect(run(preflight('trivy'), { stubs: { sha256sum: 0 }, freeMib: 100 }).out).toContain(
    'only 100 MiB free in the workspace',
  );
});
