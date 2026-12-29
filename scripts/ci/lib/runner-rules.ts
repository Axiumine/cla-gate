// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { printable } from '../../code-caps/types.ts';
import { describe, isList, isMapping, type Mapping, type Violation } from './guard-types.ts';
import { isPrAgentCall } from './pr-agent.ts';

const HOSTED_RUNNER = 'ubuntu-24.04';
/** The one label of the runners of the maintainer's CI server: every job of this repository runs there (docs/ci-runners.md). */
const CI_RUNNER = 'runner4';
/**
 * The one `runs-on` expression allowed, character for character: a pull request from a fork goes to a GitHub-hosted runner, so
 * that the workflow as committed keeps the fork's code off the CI server, everything else goes to the server. Only in the files
 * of ROUTED_FILES, the ones whose jobs run the code of a pull request, and there a job may not name the server directly
 * (docs/ci-runners.md, Dependabot pull requests).
 */
const FORK_ROUTING = `\${{ github.event.pull_request.head.repo.fork && 'ubuntu-24.04' || 'runner4' }}`;
const ROUTED_FILES: ReadonlySet<string> = new Set(['codeql', 'pr'].map((name) => `.github/workflows/${name}.yml`));
const FORBIDDEN_TRIGGERS: ReadonlySet<string> = new Set(['pull_request_target', 'workflow_run']);
/** A job on a shared persistent host may run for an hour at most; the runner's own limit is days. */
const MAX_TIMEOUT_MINUTES = 60;
const CONTAINER_KEYS = ['container', 'services'] as const;
/**
 * The only job-level `uses` this guard accepts: a reusable workflow of this very directory, spelled `./.github/workflows/<name>.yml`
 * (or `.yaml`), the name of letters, digits, dot, underscore and hyphen. No `@ref`, no `owner/repo/` prefix (so nothing outside this
 * repository ever runs in a calling job) and, below, no `..`.
 */
const LOCAL_WORKFLOW = /^\.\/\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/;

/**
 * The one exception, named by file and job so that no other job (and no job of the same name in another file) gets it: the
 * `mutation` job of mutation.yml (E20-S04). Each of its shards repeats Stryker's initial run of the whole server suite, serially in
 * one process, which took 12 min 37 s on the development machine for 7003 tests on 2026-11-03 and, in the nightly run of
 * 2026-11-23, 117 minutes for 7124 tests on the Hetzner runner and 98 minutes for the 15 338 tests of the biggest shard on
 * app1, which is 240 minutes at the slowest rate seen (the dry run limit), before the mutants (50 minutes more) and the job's
 * other steps. The numbers are derived in stryker.config.mjs and kept in line by scripts/mutation-gate/ci-job.test.ts.
 */
const LONG_JOB = { file: '.github/workflows/mutation.yml', job: 'mutation', maxMinutes: 300 } as const;

/** The most `timeout-minutes` this job of this file may have. */
function timeoutCap(file: string, job: string): number {
  return file === LONG_JOB.file && job === LONG_JOB.job ? LONG_JOB.maxMinutes : MAX_TIMEOUT_MINUTES;
}

/** A job of a routed file picks its runner by the expression; any other job names the CI server. Both may be hosted. */
function allowedRunner(file: string, value: unknown): boolean {
  return value === HOSTED_RUNNER || value === (ROUTED_FILES.has(file) ? FORK_ROUTING : CI_RUNNER);
}

function triggerNames(on: unknown): string[] {
  if (typeof on === 'string') {
    return [on];
  }
  if (isList(on)) {
    return on.filter((item): item is string => typeof item === 'string');
  }
  return isMapping(on) ? Object.keys(on) : [];
}

export function checkTriggers(file: string, on: unknown): Violation[] {
  return triggerNames(on)
    .filter((name) => FORBIDDEN_TRIGGERS.has(name.toLowerCase()))
    .map((name) => ({ file, job: null, rule: 'R3', message: `trigger ${printable(name)} is forbidden` }));
}

export function checkRunsOn(file: string, job: string, runsOn: unknown, hostedOnly: boolean): Violation[] {
  if (hostedOnly) {
    const message = `runs-on must be the literal ${HOSTED_RUNNER} in this file, found ${describe(runsOn)}`;
    return runsOn === HOSTED_RUNNER ? [] : [{ file, job, rule: 'R2', message }];
  }
  const server = ROUTED_FILES.has(file) ? 'the fork routing expression' : `the literal ${CI_RUNNER}`;
  const message = `runs-on must be the literal ${HOSTED_RUNNER} or ${server}, found ${describe(runsOn)}`;
  return allowedRunner(file, runsOn) ? [] : [{ file, job, rule: 'R1', message }];
}

export function checkTimeout(file: string, job: string, minutes: unknown): Violation[] {
  const cap = timeoutCap(file, job);
  const valid = typeof minutes === 'number' && minutes > 0 && minutes <= cap;
  const message = `timeout-minutes must be a positive number of at most ${cap}, found ${describe(minutes)}`;
  return valid ? [] : [{ file, job, rule: 'R4', message }];
}

/**
 * R6: a job-level `uses` (a call of a reusable workflow) is allowed only when it names a workflow file of this directory. The
 * called file's own jobs are judged in their own file, and a calling job has no `runs-on`, no `timeout-minutes` and no
 * `container`, so R1, R2, R4 and R7 do not apply to it; only its permissions (R5) are checked, by the caller of this function.
 * The one call of another repository that passes is PR_AGENT's.
 */
export function checkCalledWorkflow(file: string, job: string, uses: unknown): Violation[] {
  const local = typeof uses === 'string' && LOCAL_WORKFLOW.test(uses) && !uses.includes('..');
  const allowed = local || isPrAgentCall(file, job, uses);
  const message = `job-level uses must name a workflow file of this directory (./.github/workflows/<name>.yml or .yaml, no @ref, no ..), found ${describe(uses)}`;
  return allowed ? [] : [{ file, job, rule: 'R6', message }];
}

/**
 * A `container:` or `services:` block defeats every other rule (`--privileged`, a bind mount of `/`, a published
 * `5432:5432`), and this guard cannot judge its options, so it is rejected until the guard is extended. Containers start
 * from a run step through the scripts/ci helpers instead.
 */
export function checkContainers(file: string, job: string, holder: Mapping): Violation[] {
  return CONTAINER_KEYS.filter((key) => key in holder).map((key) => ({
    file,
    job,
    rule: 'R7',
    message: `job-level ${key} is not supported by this guard: start containers through scripts/ci/ (random loopback port, docs/ci-runners.md)`,
  }));
}
