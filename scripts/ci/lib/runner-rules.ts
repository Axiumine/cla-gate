// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { printable } from '../../code-caps/types.ts';
import { describe, isList, isMapping, type Mapping, type Violation } from './guard-types.ts';
import { isPrAgentCall } from './pr-agent.ts';

const HOSTED_RUNNER = 'ubuntu-24.04';
/** The default labels of the maintainer's Linux runners: any of them takes a job (docs/ci-runners.md). */
const SELF_HOSTED_RUNNER: readonly string[] = ['self-hosted', 'Linux', 'X64'];
/** The same with `lan`, the label of the runners that reach the LAN PostgreSQL server: the jobs of LAN_JOBS and no other. */
const LAN_RUNNER: readonly string[] = [...SELF_HOSTED_RUNNER, 'lan'];
/** `file#job` of the self-hosted jobs that need the LAN PostgreSQL server. */
const LAN_JOBS: ReadonlySet<string> = new Set([
  '.github/workflows/integration.yml#postgres',
  '.github/workflows/candidate.yml#postgres-parity',
  '.github/workflows/candidate.yml#server-soak',
]);
/**
 * The one `runs-on` expression allowed, character for character: a Dependabot pull request goes to the CI host outside the LAN
 * (label `dependabot-ci`), everything else to a GitHub-hosted runner. Only in the files of ROUTED_FILES, the ones with a job
 * that runs on a pull request (docs/ci-runners.md, Dependabot pull requests).
 */
const DEPENDABOT_ROUTING = `\${{ github.event.pull_request.user.login == 'dependabot[bot]' && 'dependabot-ci' || 'ubuntu-24.04' }}`;
const ROUTED_FILES: ReadonlySet<string> = new Set(
  ['codeql', 'pr', 'pr-agent'].map((name) => `.github/workflows/${name}.yml`),
);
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

/** The self-hosted list of a job: a job that needs the LAN may not be picked up by a runner that cannot reach it. */
function selfHostedList(file: string, job: string): readonly string[] {
  return LAN_JOBS.has(`${file}#${job}`) ? LAN_RUNNER : SELF_HOSTED_RUNNER;
}

function exactRunner(value: unknown, list: readonly string[]): boolean {
  return value === HOSTED_RUNNER || (isList(value) && JSON.stringify(value) === JSON.stringify(list));
}

function routed(file: string, value: unknown): boolean {
  return value === DEPENDABOT_ROUTING && ROUTED_FILES.has(file);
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
    return runsOn === HOSTED_RUNNER || routed(file, runsOn) ? [] : [{ file, job, rule: 'R2', message }];
  }
  const list = selfHostedList(file, job);
  const message = `runs-on must be the literal ${HOSTED_RUNNER} or the literal list [${list.join(', ')}], found ${describe(runsOn)}`;
  return exactRunner(runsOn, list) || routed(file, runsOn) ? [] : [{ file, job, rule: 'R1', message }];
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
