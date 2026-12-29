// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { git, makeRepo, tempDir } from '../code-caps/test-support.ts';
import { repoText } from '../semgrep-rules/test-support.ts';
import { yamlOf } from '../trivy-gate/test-support.ts';
import { exists, expression, findOnPath, readText } from './lib/test-support.ts';

// release.yml (CONTRIBUTING.md, "Releases"): the jobs that are not calls of another workflow. `version` reads the version from the
// tag and the notes from CHANGELOG.md, and `publish` builds and pushes the image, attests it and creates the GitHub Release.
// The steps with shell logic run here for real, in bash as the runner runs them; the rest is pinned line by line, because this
// is the one job of the repository that holds write permissions. The order of the jobs is in ci-stages.test.ts and the contract
// that `publish` cannot run around a check in scripts/ci-contract.test.ts.

const FILE = '.github/workflows/release.yml';
// Built from parts: scripts/docker/no-publication.test.ts fails on a push or a login to a registry anywhere under scripts/.
const DOCKER = 'docker';
const PUSH = `${DOCKER} push`;
const LOGIN = `${DOCKER} login`;
const LOGOUT = 'Log out of ghcr.io';
const CLEAR_HOOKS = 'Remove git hooks left in the workspace';

const stepSchema = z.object({
  name: z.string(),
  id: z.string().optional(),
  uses: z.string().optional(),
  shell: z.string().optional(),
  run: z.string().optional(),
  if: z.unknown().optional(),
  env: z.record(z.string(), z.string()).optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});
const jobSchema = z.looseObject({
  'runs-on': z.string(),
  'timeout-minutes': z.number(),
  outputs: z.record(z.string(), z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  steps: z.array(stepSchema),
});
const workflow = z.looseObject({ jobs: z.looseObject({ version: jobSchema, publish: jobSchema }) }).parse(yamlOf(FILE));
const { version, publish } = workflow.jobs;

function step(job: typeof version, name: string) {
  const found = job.steps.find((candidate) => candidate.name === name);
  if (found === undefined) {
    throw new Error(`no step ${name}`);
  }
  return found;
}

const names = (job: typeof version) => job.steps.map((each) => each.name);

/** A step's script run in bash the way the runner runs `shell: bash`, in `cwd`, with exactly the environment given. */
function bash(run: string | undefined, cwd: string, env: Readonly<Record<string, string>>) {
  const result = spawnSync(findOnPath('bash'), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', run ?? 'exit 99'], {
    cwd,
    env: { PATH: String(process.env['PATH']), HOME: cwd, ...env },
    encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

// --------------------------------------------------------------------------- version

test('version runs on the CI server for ten minutes at most, with the whole history, and keeps no credentials', () => {
  expect(version['runs-on']).toBe('runner4');
  expect(version['timeout-minutes']).toBe(10);
  expect(names(version)).toEqual([
    CLEAR_HOOKS,
    'Check out the repository',
    'Read the version from the tag',
    'Require the tagged commit to be on main',
    'Take the release notes from CHANGELOG.md',
    'Keep the release notes for the publish job',
  ]);
  expect(step(version, 'Check out the repository').with).toEqual({ 'persist-credentials': false, 'fetch-depth': 0 });
  expect(version.outputs).toEqual({ version: expression('steps.version.outputs.version') });
});

test('no step of version or publish has a condition or interpolates anything into its script: the tag reaches bash by env only', () => {
  for (const each of [...version.steps, ...publish.steps]) {
    // The one condition: the cleanup of the registry login also runs after a failed step.
    expect(each.if, each.name).toBe(each.name === LOGOUT ? expression('always()') : undefined);
    expect(each.run ?? '', each.name).not.toContain('${{');
  }
  expect(step(version, 'Read the version from the tag').env).toEqual({ TAG: expression('github.ref_name') });
  expect(step(version, 'Take the release notes from CHANGELOG.md').env).toEqual({
    VERSION: expression('steps.version.outputs.version'),
  });
});

/** Runs the step that reads the version from the tag, with a file for the step output. */
function readVersion(tag: string) {
  const dir = tempDir();
  const output = path.join(dir, 'output');
  makeRepo(dir, { output: '' });
  const run = bash(step(version, 'Read the version from the tag').run, dir, { TAG: tag, GITHUB_OUTPUT: output });
  return { ...run, output: readText(output) };
}

test.each([
  ['v1.0.0', '1.0.0'],
  ['v0.0.1', '0.0.1'],
  ['v12.345.6789', '12.345.6789'],
  ['v10.20.30', '10.20.30'],
])('the tag %s gives the version %s', (tag, expected) => {
  expect(readVersion(tag)).toMatchObject({ status: 0, out: '', output: `version=${expected}\n` });
});

test.each([
  ['no v', '1.2.3'],
  ['a capital V', 'V1.2.3'],
  ['two numbers', 'v1.2'],
  ['four numbers', 'v1.2.3.4'],
  ['a pre-release suffix', 'v1.2.3-rc1'],
  ['build metadata', 'v1.2.3+build'],
  ['a leading zero in the major', 'v01.2.3'],
  ['a leading zero in the minor', 'v1.02.3'],
  ['a leading zero in the patch', 'v1.2.03'],
  ['a trailing space', 'v1.2.3 '],
  ['a trailing newline and more text', 'v1.2.3\nv4.5.6'],
  ['a letter in a number', 'v1.x.3'],
  ['an empty tag', ''],
  ['only the v', 'v'],
  ['a command substitution', 'v1.2.$(echo 3)'],
])('the tag %j (%s) is refused, names itself in the error and writes no output', (_what, tag) => {
  const run = readVersion(tag);
  expect(run.status).toBe(1);
  expect(run.out).toContain('::error title=Release tag::');
  expect(run.out).toContain('is not vX.Y.Z (three numbers, no leading zero, no suffix)');
  expect(run.output).toBe('');
});

/** A scratch clone whose origin has main, plus a side branch; the commit ids of both. */
function mainAndBranch() {
  const origin = tempDir();
  const clone = tempDir();
  git(origin, 'init', '--quiet', '--bare', '--initial-branch=main');
  git(clone, 'init', '--quiet', '--initial-branch=main');
  git(clone, 'remote', 'add', 'origin', origin);
  const commit = (message: string) => {
    makeRepo(clone, { 'notes.txt': `${message}\n` });
    git(clone, 'add', 'notes.txt');
    git(clone, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '--quiet', '--message', message);
    return execFileSync(findOnPath('git'), ['rev-parse', 'HEAD'], { cwd: clone, encoding: 'utf8' }).trim();
  };
  const onMain = commit('on main');
  git(clone, 'push', '--quiet', 'origin', 'main');
  git(clone, 'checkout', '--quiet', '-b', 'feature');
  const offMain = commit('only on a branch');
  return { clone, onMain, offMain };
}

test('a tag on a commit that main has passes, and says nothing', () => {
  const { clone, onMain } = mainAndBranch();
  const run = bash(step(version, 'Require the tagged commit to be on main').run, clone, { GITHUB_SHA: onMain });
  expect(run).toMatchObject({ status: 0, out: '' });
});

test('a tag on a commit that only a branch has is refused, naming the commit', () => {
  const { clone, offMain } = mainAndBranch();
  const run = bash(step(version, 'Require the tagged commit to be on main').run, clone, { GITHUB_SHA: offMain });
  expect(run.status).toBe(1);
  expect(run.out).toBe(`::error title=Release tag::the tagged commit ${offMain} is not on main\n`);
});

const CHANGELOG = [
  '# Changelog',
  '',
  '## [Unreleased]',
  '',
  '- Not released yet.',
  '',
  '## [1.2.3] - 2026-12-14',
  '',
  '### Added',
  '',
  '- The release.',
  '',
  '## [1.2.30] - 2026-12-01',
  '',
  '- A later patch number that starts like 1.2.3.',
  '',
  '## [1.2.2] - 2026-11-01',
  '',
  '- The one before.',
  '',
  '## [1.0.0]',
  '',
  '## [0.9.0]',
  '',
  '- Text.',
  '',
].join('\n');

/** Runs the step that takes the notes of `version` out of `changelog`; the notes file is returned, or undefined when none. */
function releaseNotes(changelog: string, forVersion: string) {
  const dir = tempDir();
  makeRepo(dir, { 'CHANGELOG.md': changelog });
  const run = bash(step(version, 'Take the release notes from CHANGELOG.md').run, dir, {
    VERSION: forVersion,
    RUNNER_TEMP: dir,
  });
  const file = path.join(dir, 'release-notes.md');
  return { ...run, notes: exists(file) ? readText(file) : undefined };
}

test('the notes are the text of the section of that version, up to the next heading, and nothing else', () => {
  expect(releaseNotes(CHANGELOG, '1.2.3')).toMatchObject({
    status: 0,
    out: '',
    notes: '\n### Added\n\n- The release.\n\n',
  });
  expect(releaseNotes(CHANGELOG, '1.2.2').notes).toBe('\n- The one before.\n\n');
});

test('1.2.3 does not take the section of 1.2.30, and the last section runs to the end of the file', () => {
  expect(releaseNotes(CHANGELOG, '1.2.30').notes).toBe('\n- A later patch number that starts like 1.2.3.\n\n');
  expect(releaseNotes(CHANGELOG, '0.9.0').notes).toBe('\n- Text.\n');
});

test.each([
  ['a version with no section', CHANGELOG, '2.0.0'],
  ['a section with no text', CHANGELOG, '1.0.0'],
  ['a version that is a prefix of a heading', '## [1.2.30]\n\ntext\n', '1.2.3'],
  ['a heading that is not at the start of the line', ' ## [1.2.3]\n\ntext\n', '1.2.3'],
  ['an empty changelog', '', '1.2.3'],
  ['a section of only blank lines', '## [1.2.3]\n\n  \n\t\n## [1.2.2]\n\ntext\n', '1.2.3'],
])(
  '%s gives no release: the step fails and tells the maintainer to move [Unreleased] first',
  (_what, changelog, forVersion) => {
    const run = releaseNotes(changelog, forVersion);
    expect(run.status).toBe(1);
    expect(run.out).toBe(
      `::error title=Release notes::CHANGELOG.md has no '## [${forVersion}]' section with text: move [Unreleased] to it first\n`,
    );
  },
);

test('the notes are uploaded for the publish job: one artifact, a missing file is an error, and it is kept for seven days', () => {
  const upload = step(version, 'Keep the release notes for the publish job');
  expect(upload.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
  expect(upload.with).toEqual({
    name: 'release-notes',
    path: `${expression('runner.temp')}/release-notes.md`,
    'if-no-files-found': 'error',
    'retention-days': 7,
  });
});

// --------------------------------------------------------------------------- publish

test('publish runs on the CI server for an hour at most, and its environment holds the version and the image', () => {
  expect(publish['runs-on']).toBe('runner4');
  expect(publish['timeout-minutes']).toBe(60);
  expect(publish.env).toEqual({
    VERSION: expression('needs.version.outputs.version'),
    IMAGE: 'ghcr.io/axiumine/cla-gate',
  });
});

test('the steps are the checkout, the version, the build, the push, the attestation, the logout, the notes and the release, in that order', () => {
  expect(names(publish)).toEqual([
    CLEAR_HOOKS,
    'Check out the repository',
    'Write the version of this release into package.json (never committed)',
    'Build the container image',
    'Push the container image',
    'Attest the build provenance of the image',
    LOGOUT,
    'Fetch the release notes',
    'Create the GitHub Release',
  ]);
  expect(step(publish, 'Check out the repository').with).toEqual({ 'persist-credentials': false });
});

test('the runner stays after the job, so it logs out of the registry once the attestation is stored, also after a failed step', () => {
  const logout = step(publish, LOGOUT);
  expect(names(publish).indexOf(LOGOUT)).toBe(names(publish).indexOf('Attest the build provenance of the image') + 1);
  expect(logout.if).toBe(expression('always()'));
  expect(logout.run).toBe(`${DOCKER} logout ghcr.io`);
});

test('every action of release.yml is pinned to a full commit SHA with a release comment, and the artifact is the one version keeps', () => {
  const text = repoText(FILE);
  const used = [...text.matchAll(/^ {8}uses: ([^@\s]+)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/gm)].map((match) => match[1]);
  expect(used).toEqual([
    'actions/checkout',
    'actions/upload-artifact',
    'actions/checkout',
    'actions/attest-build-provenance',
    'actions/download-artifact',
  ]);
  // Every step that uses an action is one of those, and the four jobs that call a workflow call one of this directory.
  expect(text.match(/^ {8}uses: /gm)).toHaveLength(used.length);
  expect(text.match(/^ {4}uses: \.\/\.github\/workflows\/[a-z]+\.yml$/gm)).toHaveLength(4);
  expect(step(publish, 'Fetch the release notes').with).toEqual({
    name: 'release-notes',
    path: `${expression('runner.temp')}/notes`,
  });
});

test('the version is written into package.json of the checkout of publish, and nothing else of it changes', () => {
  const dir = tempDir();
  const manifest = { name: 'cla-gate', version: '1.0.0', scripts: { a: 'b' }, private: true };
  makeRepo(dir, { 'package.json': `${JSON.stringify(manifest, null, 2)}\n` });
  const run = bash(step(publish, 'Write the version of this release into package.json (never committed)').run, dir, {
    VERSION: '2.3.4',
  });
  expect(run.status).toBe(0);
  // `grep -n` prints the line number of the one line that holds the version.
  expect(run.out).toBe('3:  "version": "2.3.4",\n');
  expect(readText(path.join(dir, 'package.json'))).toBe(
    `${JSON.stringify({ ...manifest, version: '2.3.4' }, null, 2)}\n`,
  );
  const written: unknown = JSON.parse(readText(path.join(dir, 'package.json')));
  expect(Object.keys(z.record(z.string(), z.unknown()).parse(written))).toEqual(Object.keys(manifest));
});

test('the image is built once, from the checkout, with the commit and the version in it, and tagged with the version and latest', () => {
  const run = step(publish, 'Build the container image').run ?? '';
  expect(run).toContain('docker build \\');
  expect(run).toContain('--build-arg "SOURCE_COMMIT=$GITHUB_SHA"');
  expect(run).toContain('--label "org.opencontainers.image.version=$VERSION"');
  expect(run).toContain('--tag "$IMAGE:$VERSION"');
  expect(run).toContain('--tag "$IMAGE:latest"');
  expect(run.match(/\bdocker\b/g)).toHaveLength(1);
  expect(run).not.toMatch(/--push|--load|buildx/);
});

test('the image is pushed with the job token over stdin, never on a command line, and the login stays for the attestation', () => {
  const push = step(publish, 'Push the container image');
  expect(push.id).toBe('push');
  expect(push.env).toEqual({ GH_TOKEN: expression('github.token') });
  const lines = (push.run ?? '').split('\n').filter((line) => line !== '');
  expect(lines).toContain(`printf '%s' "$GH_TOKEN" | ${LOGIN} ghcr.io --username "$GITHUB_ACTOR" --password-stdin`);
  expect(lines).toContain(`${PUSH} "$IMAGE:$VERSION"`);
  expect(lines).toContain(`${PUSH} "$IMAGE:latest"`);
  // push-to-registry of the attestation step stores the attestation next to the image with this login: no logout before it.
  expect(push.run).not.toContain('docker logout');
  expect(lines.findIndex((line) => line.includes(LOGIN))).toBeLessThan(lines.findIndex((line) => line.includes(PUSH)));
  expect(push.run).not.toMatch(/--password(?!-stdin)|-p /);
});

test('the digest the attestation names is the one the registry gave the pushed version tag', () => {
  const push = step(publish, 'Push the container image').run ?? '';
  expect(push).toContain(`digest="$(docker image inspect --format '{{index .RepoDigests 0}}' "$IMAGE:$VERSION")"`);
  expect(push).toContain(`echo "digest=\${digest#*@}" >> "$GITHUB_OUTPUT"`);
  const attest = step(publish, 'Attest the build provenance of the image');
  expect(attest.with).toEqual({
    'subject-name': expression('env.IMAGE'),
    'subject-digest': expression('steps.push.outputs.digest'),
    'push-to-registry': true,
  });
});

test('the release is created last, for the tag that exists, with the notes of the version job and the token of the job', () => {
  const release = step(publish, 'Create the GitHub Release');
  expect(publish.steps.at(-1)).toBe(release);
  expect(release.env).toEqual({
    GH_TOKEN: expression('github.token'),
    GH_REPO: expression('github.repository'),
    TAG: expression('github.ref_name'),
  });
  expect(release.run).toContain(
    'gh release create "$TAG" --verify-tag --title "$TAG" --notes-file "$RUNNER_TEMP/notes/release-notes.md"',
  );
});
