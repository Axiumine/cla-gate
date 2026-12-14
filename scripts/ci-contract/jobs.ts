// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { parseDocument } from 'yaml';
import { z } from 'zod';

// E20-S09: what the release contract (release.ts) reads of a workflow file, and the rules about one job that do not depend on
// which file it is in: a job that can be skipped or can fail without failing the run is a check that is not a check.

const jobSchema = z.looseObject({
  name: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  uses: z.string().optional(),
  steps: z.array(z.unknown()).optional(),
});
const workflowSchema = z.looseObject({
  on: z.union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())]).optional(),
  jobs: z.record(z.string(), jobSchema),
});
const EXPRESSION = /^\$\{\{(?<inner>[^}]*)}}$/;

export type Job = z.infer<typeof jobSchema>;
export type Entry = readonly [id: string, job: Job];

function eventNames(on: z.infer<typeof workflowSchema>['on']): string[] {
  if (typeof on === 'string') {
    return [on];
  }
  return Array.isArray(on) ? on : Object.keys(on ?? {});
}

/** The jobs of a workflow text as `[id, job]`, none when the text is not a workflow; `events` are the names under `on`. */
export function parsed(text: string): { jobs: Entry[]; events: string[] } {
  const result = workflowSchema.safeParse(parseDocument(text).toJS());
  return result.success
    ? { jobs: Object.entries(result.data.jobs), events: eventNames(result.data.on) }
    : { jobs: [], events: [] };
}

/** True when a job has `continue-on-error` and it is not the literal false: a failure of the job does not fail the run. */
export function failsSoftly(job: Job): boolean {
  return Object.hasOwn(job, 'continue-on-error') && job['continue-on-error'] !== false;
}

/** True for the `if:` that cannot skip a job: `always()`, bare or inside `${{ }}`. */
function runsAlways(condition: unknown): boolean {
  if (typeof condition !== 'string') {
    return false;
  }
  const text = condition.trim();
  return (EXPRESSION.exec(text)?.groups?.['inner'] ?? text).trim() === 'always()';
}

/** The ids of the jobs a job waits for. */
export function neededBy(job: Job): string[] {
  return typeof job.needs === 'string' ? [job.needs] : (job.needs ?? []);
}

/** What a job that waits for other jobs gets wrong: it can be skipped, or it never looks at what they ended as. */
function needsProblems(who: string, job: Job): string[] {
  const needed = neededBy(job);
  if (needed.length === 0) {
    return [];
  }
  if (!runsAlways(job['if'])) {
    return [
      `${who} needs ${needed.join(', ')} without a job-level if: always(), so it is skipped when one of them fails, and a skipped job counts as passing`,
    ];
  }
  const steps = JSON.stringify(job.steps ?? []);
  return needed
    .filter((each) => !steps.includes(`needs.${each}.result`))
    .map((each) => `${who} runs with always() but no step reads needs.${each}.result, so it passes when ${each} fails`);
}

/** What lets a job of a called workflow pass without having run its checks: a condition that skips it, a soft failure, a bad wait. */
export function calledJobProblems(file: string, [id, job]: Entry): string[] {
  const who = `${file}: the job "${job.name ?? id}" (${id})`;
  const skippable = Object.hasOwn(job, 'if') && !runsAlways(job['if']);
  return [
    ...(skippable ? [`${who} has a job-level if:, so it can be skipped and the release goes on without it`] : []),
    ...(failsSoftly(job) ? [`${who} has continue-on-error, so it can fail and the release goes on`] : []),
    ...needsProblems(who, job),
  ];
}
