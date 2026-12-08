// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { exists, readText, symlink, writeExecutable } from '../ci/lib/test-support.ts';
import { git, makeRepo, tempDir } from '../code-caps/test-support.ts';

// The pre-push hook for real: `git push` to a bare repository, the hook that `lefthook install` writes, the real
// lefthook.yml and scripts/dev/pre-push.ts. Only `yarn` is a stub: `yarn gate` runs the real `gate` hook as the package
// script does, and every command of that hook is only recorded.

const ROOT = path.resolve(import.meta.dirname, '../..');
const LEFTHOOK = path.join(ROOT, 'node_modules/lefthook/bin/index.js');
const SKIPPED = 'the gate is skipped';

/** git in `cwd`, with the environment the test gives it. */
function runGit(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- git is looked up on PATH on purpose; the argv is the test's own
  return spawnSync('git', args, { cwd, env, encoding: 'utf8' });
}

/** The stub `yarn` that records its calls and fails on `failing`, and the environment a push runs in. */
function stubbedTools(failing: string, home: string) {
  const bin = tempDir();
  const calls = path.join(bin, 'yarn-calls');
  const yarn = [
    '#!/bin/sh',
    `echo "$@" >> '${calls}'`,
    `[ "$1" = gate ] && exec '${LEFTHOOK}' run gate --all-files`,
    `[ "$1" = '${failing}' ] && exit 1`,
    'exit 0',
    '',
  ];
  writeExecutable(path.join(bin, 'yarn'), yarn.join('\n'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env['PATH'] ?? ''}`,
    HOME: home,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    LEFTHOOK_BIN: LEFTHOOK,
    LEFTHOOK_EXCLUDE: '',
  };
  const ran = () => (exists(calls) ? readText(calls).trim().split('\n') : []);
  return { env, ran };
}

/** A clone with the hook installed and one commit that is already on origin/dev. */
function setup(failing = 'nothing') {
  const remote = tempDir();
  const repo = tempDir();
  const { env, ran } = stubbedTools(failing, remote);
  const commit = (message: string) => {
    makeRepo(repo, { 'notes.txt': `${message}\n` });
    git(repo, 'add', 'notes.txt');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '--quiet', '--message', message);
    return runGit(repo, ['rev-parse', 'HEAD']).stdout.trim();
  };
  git(remote, 'init', '--quiet', '--bare');
  git(repo, 'init', '--quiet');
  makeRepo(repo, { 'lefthook.yml': readText(path.join(ROOT, 'lefthook.yml')) });
  symlink(path.join(ROOT, 'scripts'), path.join(repo, 'scripts'));
  git(repo, 'remote', 'add', 'origin', remote);
  const merged = commit('first');
  // Before the hook is installed: this is the state a promotion starts from.
  git(repo, 'push', '--quiet', 'origin', `${merged}:refs/heads/dev`);
  // Only this hook: the commits the tests make must not run the pre-commit checks of the real file.
  execFileSync(LEFTHOOK, ['install', 'pre-push'], { cwd: repo, env, stdio: 'ignore' });

  const push = (refs: readonly string[], extra: NodeJS.ProcessEnv = {}) => {
    const result = runGit(repo, ['push', 'origin', ...refs], { ...env, ...extra });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  };
  const onRemote = (ref: string) => runGit(remote, ['rev-parse', '--verify', '--quiet', ref]).stdout.trim();
  /** origin/dev as a fetch would leave it after `oid` was merged. */
  const fetched = (oid: string) => {
    git(repo, 'update-ref', 'refs/remotes/origin/dev', oid);
  };
  return { merged, commit, fetched, push, ran, onRemote };
}

test('git runs the hook: a push of new work to a branch runs the whole gate, through yarn gate', () => {
  const { commit, push, ran, onRemote } = setup();
  const work = commit('second');
  const result = push([`${work}:refs/heads/feature`]);
  expect(result.status, result.output).toBe(0);
  expect(ran()[0]).toBe('gate');
  expect(ran()).toEqual(expect.arrayContaining(['lint:biome', 'typecheck', 'lint:eslint', 'trivy', 'coverage']));
  expect(onRemote('refs/heads/feature')).toBe(work);
});

test('a promotion of a commit that origin/dev has, to testing, to main or both, runs nothing and goes through', () => {
  const { merged, commit, fetched, push, ran, onRemote } = setup('coverage');
  for (const refs of [[`${merged}:refs/heads/testing`], [`${merged}:refs/heads/main`]]) {
    const result = push(refs);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(SKIPPED);
  }
  expect(onRemote('refs/heads/testing')).toBe(merged);
  expect(onRemote('refs/heads/main')).toBe(merged);
  expect(ran()).toEqual([]);
  // Both at once, after dev moved on (as after a merge and a fetch): the failing gate would reject the push if it ran.
  const next = commit('second');
  fetched(next);
  const both = push([`${next}:refs/heads/testing`, `${next}:refs/heads/main`]);
  expect(both.status, both.output).toBe(0);
  expect(both.output).toContain(SKIPPED);
  expect(ran()).toEqual([]);
});

test('a commit that origin/dev does not have runs the gate even when it goes to main', () => {
  const { commit, push, ran } = setup();
  const work = commit('second');
  const result = push([`${work}:refs/heads/main`]);
  expect(result.status, result.output).toBe(0);
  expect(result.output).not.toContain(SKIPPED);
  expect(ran()).toContain('coverage');
});

test.each([
  ['a merged commit pushed to another branch too', ['refs/heads/main', 'refs/heads/feature']],
  ['a merged commit pushed to a tag', ['refs/tags/v1.0.0']],
])('%s runs the gate', (_what, targets) => {
  const { merged, push, ran } = setup();
  const result = push(targets.map((target) => `${merged}:${target}`));
  expect(result.status, result.output).toBe(0);
  expect(result.output).not.toContain(SKIPPED);
  expect(ran()).toContain('coverage');
});

test('deleting testing runs the gate', () => {
  const { merged, push, ran } = setup();
  expect(push([`${merged}:refs/heads/testing`]).status).toBe(0);
  expect(ran()).toEqual([]);
  const result = push([':refs/heads/testing']);
  expect(result.status, result.output).toBe(0);
  expect(ran()).toContain('coverage');
});

test('a failing gate rejects the push: nothing reaches the remote', () => {
  const { commit, push, onRemote } = setup('coverage');
  const result = push([`${commit('second')}:refs/heads/feature`]);
  expect(result.status).not.toBe(0);
  expect(onRemote('refs/heads/feature')).toBe('');
});

test('LEFTHOOK_EXCLUDE=trivy,semgrep, the sanctioned offline exception, reaches the jobs of the gate', () => {
  const { commit, push, ran } = setup();
  const result = push([`${commit('second')}:refs/heads/feature`], { LEFTHOOK_EXCLUDE: 'trivy,semgrep' });
  expect(result.status, result.output).toBe(0);
  expect(ran()).toContain('coverage');
  expect(ran()).not.toContain('trivy');
  expect(ran()).not.toContain('semgrep');
});

test('yarn gate runs the gate hook, which never reads standard input, and pre-push has only the one job that does', () => {
  const manifest = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(parse(readText(path.join(ROOT, 'package.json'))));
  expect(manifest.scripts['gate']).toBe('lefthook run gate --all-files');
  const job = z.object({ name: z.string(), run: z.string().optional(), use_stdin: z.boolean().optional() });
  const hooks = z
    .object({
      'pre-push': z.strictObject({ follow: z.literal(true), jobs: z.array(job) }),
      gate: z.object({ piped: z.literal(true), jobs: z.array(job) }),
    })
    .parse(parse(readText(path.join(ROOT, 'lefthook.yml'))));
  expect(hooks['pre-push'].jobs).toEqual([
    { name: 'gate-unless-promotion', run: 'node scripts/dev/pre-push.ts', use_stdin: true },
  ]);
  expect(hooks.gate.jobs.map((each) => each.name)).toEqual(['biome', 'typecheck', 'static-analysis', 'coverage']);
  // The whole hook, with the jobs of its group, which the schema above does not read.
  const whole = z.object({ gate: z.unknown() }).parse(parse(readText(path.join(ROOT, 'lefthook.yml'))));
  expect(JSON.stringify(whole.gate)).not.toContain('use_stdin');
});
