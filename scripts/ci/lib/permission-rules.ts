// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { printable } from '../../code-caps/types.ts';
import { describe, isMapping, type Mapping, type Violation } from './guard-types.ts';
import { isPrAgentCall, PR_AGENT } from './pr-agent.ts';

/** What the write-token workflows (release, scorecard and CodeQL files) may hold on top of `contents: read`. */
const EXTRA_PERMISSIONS: ReadonlyMap<string, string> = new Map([
  ['security-events', 'write'],
  ['id-token', 'write'],
]);

/**
 * The one job that may write: `publish` of release.yml pushes the container image, attests it and creates the GitHub Release
 * (docs/ci-runners.md). Named by file and job, like LONG_JOB in runner-rules.ts, so that no other job (and no job of the same
 * name in another file) gets these permissions. `id-token: write` is allowed to every write-token file already.
 */
const PUBLISH_JOB = { file: '.github/workflows/release.yml', job: 'publish' } as const;
const PUBLISH_PERMISSIONS: ReadonlyMap<string, string> = new Map([
  ['contents', 'write'],
  ['packages', 'write'],
  ['attestations', 'write'],
]);

/**
 * The one job outside the write-token files that may ask for an identity token: `qodana` of candidate.yml logs in to Infisical
 * with it and reads QODANA_TOKEN there (docs/ci-runners.md). Named by file and job, like PUBLISH_JOB, and `id-token` only.
 */
const TOKEN_READER_JOB = { file: '.github/workflows/candidate.yml', job: 'qodana' } as const;
const TOKEN_READER_PERMISSIONS: ReadonlyMap<string, string> = new Map([['id-token', 'write']]);

/** Where a `permissions` value sits: the file it is in and the level it is at, which decide what it may hold. */
interface Scope {
  /** The file is a release, scorecard or CodeQL file: it may hold the extra permissions. */
  readonly writeToken: boolean;
  /** The workflow level, not a job. */
  readonly topLevel: boolean;
  /** The job is the `publish` job of release.yml. */
  readonly publisher: boolean;
  /** The job is the exempted review call of pr-agent.yml. */
  readonly reviewer: boolean;
  /** The job is the `qodana` job of candidate.yml. */
  readonly tokenReader: boolean;
}

/** The permissions of the three named jobs, each for its own job only: PUBLISH_JOB, TOKEN_READER_JOB and PR_AGENT's. */
function isNamedException(key: string, level: unknown, scope: Scope): boolean {
  const named: readonly (readonly [boolean, ReadonlyMap<string, string>])[] = [
    [scope.publisher, PUBLISH_PERMISSIONS],
    [scope.reviewer, PR_AGENT.writes],
    [scope.tokenReader, TOKEN_READER_PERMISSIONS],
  ];
  return named.some(([is, permissions]) => is && permissions.get(key) === level);
}

/**
 * Whether a permission is allowed: `contents: read` everywhere, `actions: read` in a job only, the extras in write-token files,
 * and the named exceptions of isNamedException in their job only.
 */
function isAllowed(key: string, level: unknown, scope: Scope): boolean {
  if (isNamedException(key, level, scope)) {
    return true;
  }
  if (key === 'contents') {
    return level === 'read';
  }
  if (key === 'actions') {
    // E20-S04: the `mutation` job lists the runs and jobs of its own repository (read only, GET only). Never the workflow level.
    return !scope.topLevel && level === 'read';
  }
  return scope.writeToken && EXTRA_PERMISSIONS.get(key) === level;
}

/**
 * Problems with a `permissions` value. The workflow level must be a mapping holding contents: read; a job level
 * mapping only has to stay inside the allowed set (an override could otherwise escalate what the top level restricts).
 */
function permissionProblems(value: unknown, scope: Scope): string[] {
  if (!isMapping(value)) {
    return [`permissions must be a mapping, found ${describe(value)}`];
  }
  const problems: string[] = [];
  if (scope.topLevel && value['contents'] !== 'read') {
    problems.push(`permissions need contents: read, found ${describe(value['contents'])}`);
  }
  for (const [key, level] of Object.entries(value)) {
    if (!isAllowed(key, level, scope)) {
      problems.push(`permission ${printable(key)}: ${describe(level)} is not allowed`);
    }
  }
  return problems;
}

function isEmptyMapping(value: unknown): boolean {
  return isMapping(value) && Object.keys(value).length === 0;
}

export function checkPermissions(file: string, job: string | null, holder: Mapping, writeToken: boolean): Violation[] {
  const where = job === null ? 'top-level ' : '';
  if (holder['permissions'] === undefined) {
    return job === null
      ? [{ file, job, rule: 'R5', message: 'top-level permissions are missing: add "permissions: contents: read"' }]
      : [];
  }
  // pr-agent.yml grants nothing at the top (`permissions: {}`), which is less than the `contents: read` asked elsewhere.
  if (job === null && file === PR_AGENT.file && isEmptyMapping(holder['permissions'])) {
    return [];
  }
  const scope = {
    writeToken,
    topLevel: job === null,
    publisher: file === PUBLISH_JOB.file && job === PUBLISH_JOB.job,
    reviewer: job !== null && isPrAgentCall(file, job, holder['uses']),
    tokenReader: file === TOKEN_READER_JOB.file && job === TOKEN_READER_JOB.job,
  };
  return permissionProblems(holder['permissions'], scope).map((problem) => ({
    file,
    job,
    rule: 'R5',
    message: `${where}${problem}`,
  }));
}
