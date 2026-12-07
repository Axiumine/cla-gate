// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import tty from 'node:tty';
import { afterEach, expect, test, vi } from 'vitest';
import { readText, writeExecutable } from '../../ci/lib/test-support.ts';
import { git, makeRepo, tempDir } from '../../code-caps/test-support.ts';
import { isPromotion, runPrePush, systemPrePushDeps } from './pre-push.ts';

// The decision of the pre-push hook. It may only ever err towards running the gate. The whole hook, with real git and real
// Lefthook, is in ../pre-push-hook.test.ts.

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const OID = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const ZERO = '0'.repeat(40);
const line = (remoteRef: string, localOid = OID, localRef = 'refs/heads/dev') =>
  `${localRef} ${localOid} ${remoteRef} ${ZERO}`;
const everything = () => true;
const nothing = () => false;

test.each(['refs/heads/testing', 'refs/heads/main'])('a push of a merged commit to %s is a promotion', (ref) => {
  const isAncestor = vi.fn(everything);
  expect(isPromotion(`${line(ref)}\n`, isAncestor)).toBe(true);
  expect(isAncestor).toHaveBeenCalledExactlyOnceWith(OID, 'refs/remotes/origin/dev');
});

test('testing and main in one push are a promotion, and each pushed commit is checked', () => {
  const isAncestor = vi.fn<(oid: string, ref: string) => boolean>(everything);
  expect(isPromotion(`${line('refs/heads/testing')}\n${line('refs/heads/main', OTHER)}\n`, isAncestor)).toBe(true);
  expect(isAncestor.mock.calls.map(([oid]) => oid)).toEqual([OID, OTHER]);
});

test('a SHA-256 object name counts like a SHA-1 one', () => {
  expect(isPromotion(line('refs/heads/main', 'c'.repeat(64)), everything)).toBe(true);
});

test('a commit that origin/dev does not contain is not a promotion', () => {
  expect(isPromotion(line('refs/heads/testing'), nothing)).toBe(false);
});

test('one ref that is not merged, among merged ones, runs the gate', () => {
  const input = `${line('refs/heads/testing')}\n${line('refs/heads/main', OTHER)}\n`;
  expect(isPromotion(input, (oid) => oid === OID)).toBe(false);
});

test.each([
  'refs/heads/dev',
  'refs/heads/feature',
  'refs/heads/main2',
  'refs/heads/testing/x',
  'refs/heads/Main',
  'refs/tags/main',
  'refs/tags/v1.0.0',
  'refs/remotes/origin/main',
  'main',
])('a push to %s is never a promotion, alone or next to one', (ref) => {
  expect(isPromotion(line(ref), everything)).toBe(false);
  expect(isPromotion(`${line('refs/heads/main')}\n${line(ref)}\n`, everything)).toBe(false);
});

test.each([
  ['a deletion', line('refs/heads/testing', ZERO, '(delete)')],
  ['a short object name', line('refs/heads/testing', 'abc1234')],
  ['an object name that is a ref', line('refs/heads/testing', 'HEAD')],
  ['an object name with another letter', line('refs/heads/testing', 'g'.repeat(40))],
  ['an object name of 41 digits', line('refs/heads/testing', 'a'.repeat(41))],
  ['an option in the place of the object name', line('refs/heads/testing', '--all')],
  ['three fields', `refs/heads/dev ${OID} refs/heads/main`],
  ['five fields, as a local ref with a space makes', line('refs/heads/main', OID, 'HEAD^{/a b}')],
  ['a line of words', 'refs/heads/main'],
])('%s is not a promotion, whatever git would say about ancestry', (_what, input) => {
  const isAncestor = vi.fn(everything);
  expect(isPromotion(input, isAncestor)).toBe(false);
  expect(isAncestor).not.toHaveBeenCalled();
});

test.each(['', '\n', '\n\n'])('no ref line at all (%j) is not a promotion: the gate runs', (input) => {
  expect(isPromotion(input, everything)).toBe(false);
});

function fakes(input: string, gateExit = 0) {
  const gate = vi.fn(() => Promise.resolve(gateExit));
  const out: string[] = [];
  const io = { out: (text: string) => out.push(text), err: (text: string) => out.push(text) };
  return { deps: { input: () => input, isAncestor: everything, gate }, gate, out, io };
}

test('a promotion exits 0 without running the gate, and says so', async () => {
  const { deps, gate, io, out } = fakes(line('refs/heads/testing'), 1);
  await expect(runPrePush(deps, io)).resolves.toBe(0);
  expect(gate).not.toHaveBeenCalled();
  expect(out).toEqual(['pre-push: a promotion of commits that origin/dev already has, so the gate is skipped']);
});

test.each([0, 1, 130])('anything else runs the gate once and exits with its code (%i)', async (code) => {
  const { deps, gate, io, out } = fakes(line('refs/heads/feature'), code);
  await expect(runPrePush(deps, io)).resolves.toBe(code);
  expect(gate).toHaveBeenCalledOnce();
  expect(out).toEqual(['pre-push: running the gate (yarn gate)']);
});

test('the input is standard input as it came', () => {
  vi.spyOn(tty, 'isatty').mockReturnValue(false);
  const read = vi.spyOn(fs, 'readFileSync').mockReturnValue('one line\n');
  expect(systemPrePushDeps('.').input()).toBe('one line\n');
  expect(read).toHaveBeenCalledExactlyOnceWith(0, 'utf8');
});

test('from a terminal nothing is read, so the hook cannot wait for a line that never comes', () => {
  const isatty = vi.spyOn(tty, 'isatty').mockReturnValue(true);
  const read = vi.spyOn(fs, 'readFileSync');
  expect(systemPrePushDeps('.').input()).toBe('');
  expect(isatty).toHaveBeenCalledExactlyOnceWith(0);
  expect(read).not.toHaveBeenCalled();
});

test('a standard input that cannot be read counts as no ref line', () => {
  vi.spyOn(tty, 'isatty').mockReturnValue(false);
  vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
    throw new Error('EAGAIN');
  });
  expect(systemPrePushDeps('.').input()).toBe('');
});

/** Two commits, with `refs/remotes/origin/dev` on the first. */
function repository() {
  const repo = tempDir();
  const commit = (message: string) => {
    makeRepo(repo, { 'notes.txt': `${message}\n` });
    git(repo, 'add', '--all');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '--quiet', '--message', message);
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- git is looked up on PATH on purpose; the argv is fixed
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  };
  git(repo, 'init', '--quiet');
  const merged = commit('first');
  git(repo, 'update-ref', 'refs/remotes/origin/dev', merged);
  return { repo, merged, ahead: commit('second') };
}

test('git answers the ancestry: the commit on origin/dev yes, a later one no, an unknown object no', () => {
  const { repo, merged, ahead } = repository();
  const { isAncestor } = systemPrePushDeps(repo);
  expect(isAncestor(merged, 'refs/remotes/origin/dev')).toBe(true);
  expect(isAncestor(ahead, 'refs/remotes/origin/dev')).toBe(false);
  expect(isAncestor(OID, 'refs/remotes/origin/dev')).toBe(false);
});

test('without origin/dev, as in a clone that never fetched it, nothing counts as merged', () => {
  const { repo, merged } = repository();
  git(repo, 'update-ref', '-d', 'refs/remotes/origin/dev');
  expect(systemPrePushDeps(repo).isAncestor(merged, 'refs/remotes/origin/dev')).toBe(false);
});

test('the gate is yarn gate, and its exit code is the answer', async () => {
  const bin = tempDir();
  const calls = path.join(bin, 'calls');
  writeExecutable(path.join(bin, 'yarn'), `#!/bin/sh\necho "$@" > '${calls}'\nexit 7\n`);
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env['PATH'] ?? os.devNull}`);
  await expect(systemPrePushDeps('.').gate()).resolves.toBe(7);
  expect(readText(calls)).toBe('gate\n');
});
