// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { readText } from '../ci/lib/test-support.ts';
import { listFiles, publicationFindings, ROOT } from './test-support.ts';

// E19-S01: the image is built from the checkout. Exactly one place publishes it: the `publish` job of release.yml, which runs
// only when a pushed tag vX.Y.Z has passed every check. No other workflow, script or compose file may publish one: no push, no
// login to a registry, no permission to write packages, no pushing build option. The scan reads every file under .github/ and
// scripts/ (this test excluded, its samples name the words) and every docker*.yml at the root, and the Dockerfile and the
// docker/ directory as well; of release.yml it reads everything but its `publish` job, and the job itself is pinned below.

const THIS_FILE = 'scripts/docker/no-publication.test.ts';
const RELEASE = '.github/workflows/release.yml';

function rootFiles(): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the repository root, a fixed path
  return fs.readdirSync(ROOT).filter((name) => /^(?:docker.*\.ya?ml|Dockerfile)$/.test(name));
}

const scanned = [...listFiles('.github'), ...listFiles('scripts'), ...listFiles('docker'), ...rootFiles()].filter(
  (file) => file !== THIS_FILE && file !== RELEASE,
);

/** release.yml split into its `publish` job and the rest (the other jobs, the triggers, the permissions), as YAML text. */
function releaseParts(): { publish: string; rest: string } {
  const parsed: unknown = parse(readText(path.join(ROOT, RELEASE)));
  const { jobs, ...workflow } = z.looseObject({ jobs: z.record(z.string(), z.unknown()) }).parse(parsed);
  const { publish, ...others } = jobs;
  return { publish: stringify(publish), rest: stringify({ ...workflow, jobs: others }) };
}

test('the scan covers the workflows, the scripts, the Dockerfile and the compose file', () => {
  expect(scanned).toEqual(
    expect.arrayContaining([
      '.github/workflows/ci.yml',
      '.github/workflows/integration.yml',
      '.github/workflows/candidate.yml',
      '.github/workflows/mutation.yml',
      'scripts/ci/postgres.ts',
      'scripts/docker/test-support.ts',
      'docker-compose.yml',
      'Dockerfile',
    ]),
  );
  expect(scanned).not.toContain(THIS_FILE);
  expect(scanned).not.toContain(RELEASE);
});

test('a directory that does not exist has no files', () => {
  expect(listFiles('no-such-directory')).toEqual([]);
});

test('no file publishes an image', () => {
  const found = scanned.flatMap((file) =>
    publicationFindings(readText(path.join(ROOT, file))).map((finding) => `${file}: ${finding}`),
  );
  expect(found).toEqual([]);
});

// The release is the one publication: the job `publish` pushes the image, logs in to ghcr.io and holds the permission to write
// packages (docs/ci-runners.md); nothing else of release.yml does, so the other jobs and the triggers cannot publish by accident.
test('release.yml publishes an image from its publish job and from nowhere else in the file', () => {
  const { publish, rest } = releaseParts();
  expect(publicationFindings(publish)).toEqual([
    'a push to a registry',
    'a login to a registry',
    'the permission to write packages',
  ]);
  expect(publicationFindings(rest)).toEqual([]);
});

test.each([
  ['docker push ghcr.io/example/image:latest', 'a push to a registry'],
  ['  run: docker  image push example/image', 'a push to a registry'],
  ['run: docker login ghcr.io -u me', 'a login to a registry'],
  ['uses: docker/login-action@0000000000000000000000000000000000000000', 'the registry login action'],
  ['permissions:\n  packages: write', 'the permission to write packages'],
  ['permissions:\n  packages: "write"', 'the permission to write packages'],
  ['with:\n  push: true', 'a build that pushes'],
  ["with:\n  push: 'true'", 'a build that pushes'],
])('the scan recognises %j as %s', (sample, name) => {
  expect(publicationFindings(sample)).toEqual([name]);
});

test.each([
  'packages: read',
  'push: false',
  'run: docker build --tag cla-gate:local .',
  'run: docker pull postgres:19',
  'a push to main triggers the workflow',
])('the scan lets %j through', (sample) => {
  expect(publicationFindings(sample)).toEqual([]);
});
