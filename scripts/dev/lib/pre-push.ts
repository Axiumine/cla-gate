// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import tty from 'node:tty';
import type { Io } from '../../ci/lib/io.ts';
import { runChild } from './child-runner.ts';

// The pre-push hook (lefthook.yml, docs/toolchain.md). A promotion, a fast-forward of `testing` or `main` to a commit that
// `dev` already has, uploads no new code, so the gate has nothing to judge that the way into dev did not. This is not because
// the commit ran it: a squash or rebase merge gives dev a new commit id, which never ran the local gate, `static` or
// `coverage`. Its tree is the tree of the pull request head that passed `static` and `coverage` only because dev is strict:
// the branch is up to date with dev before it merges (CONTRIBUTING.md, "Repository protection"). Only that exact case skips
// the gate. Everything else runs it: another branch or a tag, a commit that origin/dev does not contain, a deletion, a push
// that mixes the two kinds, a line that cannot be read, or no line at all.

/** The only remote refs a promotion moves. */
const PROMOTION_REFS: ReadonlySet<string> = new Set(['refs/heads/testing', 'refs/heads/main']);
/** The ref that must already contain the pushed commit. A stale one is safe: the check then fails and the gate runs. */
const MERGED_INTO = 'refs/remotes/origin/dev';
/** A SHA-1 or SHA-256 object name. All zeros is how git writes a deletion. */
const OBJECT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ZEROS = /^0+$/;

type IsAncestor = (ancestor: string, ref: string) => boolean;

export interface PrePushDeps {
  /** What git wrote on the hook's standard input: `<local ref> <local oid> <remote ref> <remote oid>`, one line per ref. */
  readonly input: () => string;
  /** Whether the commit `ancestor` is part of `ref`; false when git cannot say. */
  readonly isAncestor: IsAncestor;
  /** Runs the push gate and resolves with its exit code. */
  readonly gate: () => Promise<number>;
}

/** One line of the hook input moves `testing` or `main` to a commit that origin/dev already contains. */
function isPromotionLine(line: string, isAncestor: IsAncestor): boolean {
  const fields = line.split(' ');
  const [, localOid = '', remoteRef = ''] = fields;
  return (
    fields.length === 4 &&
    PROMOTION_REFS.has(remoteRef) &&
    OBJECT_NAME.test(localOid) &&
    !ZEROS.test(localOid) &&
    isAncestor(localOid, MERGED_INTO)
  );
}

/** There is at least one line, and every line is a promotion. */
export function isPromotion(input: string, isAncestor: IsAncestor): boolean {
  const lines = input.split('\n').filter((line) => line !== '');
  return lines.length > 0 && lines.every((line) => isPromotionLine(line, isAncestor));
}

/** Standard input as text; empty from a terminal (nothing would end the read) and when it cannot be read. */
function standardInput(): string {
  if (tty.isatty(0)) {
    return '';
  }
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** The real dependencies for the repository at `cwd`: git itself for the ancestry, `yarn gate` for the gate. */
export function systemPrePushDeps(cwd: string): PrePushDeps {
  return {
    input: standardInput,
    isAncestor: (ancestor, ref) =>
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- the git on PATH is the one that runs this hook; fixed argv, and isPromotionLine checked the object name
      spawnSync('git', ['merge-base', '--is-ancestor', ancestor, ref], { cwd, stdio: 'ignore' }).status === 0,
    gate: () => runChild('yarn', ['gate'], {}),
  };
}

/** The pre-push hook: 0 for a promotion, with nothing run; otherwise the exit code of the gate. */
export async function runPrePush(deps: PrePushDeps, io: Io): Promise<number> {
  if (isPromotion(deps.input(), deps.isAncestor)) {
    io.out('pre-push: a promotion of commits that origin/dev already has, so the gate is skipped');
    return 0;
  }
  io.out('pre-push: running the gate (yarn gate)');
  return deps.gate();
}
