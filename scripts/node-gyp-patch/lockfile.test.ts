// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import path from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { readText } from '../ci/lib/test-support.ts';

// docs/decisions.md: `resolutions` give every node-gyp `tar` 8 (`node-gyp/tar`), and only the patched one can stream a
// download into it. The patch is bound to `node-gyp@npm:latest`, what Yarn adds for a package with native code, so a
// package that asks for node-gyp in any other way would get unpatched code.
// When this fails because another node-gyp entered the tree: if that release depends on tar 8, delete the patch, both
// node-gyp resolutions and scripts/node-gyp-patch/; if it does not, it needs the patch too. A release upstream that
// nothing here asks for changes nothing in the lockfile, so this test cannot announce it.

const ROOT = path.resolve(import.meta.dirname, '../..');
const ASKED = 'npm:latest';

const LOCK = z.record(z.string(), z.looseObject({ dependencies: z.record(z.string(), z.string()).optional() }));
const MANIFEST = z.object({ resolutions: z.record(z.string(), z.string()) });

const resolutions = MANIFEST.parse(JSON.parse(readText(path.join(ROOT, 'package.json')))).resolutions;
const lock = LOCK.parse(parse(readText(path.join(ROOT, 'yarn.lock'))));
const patch = resolutions[`node-gyp@${ASKED}`] ?? '';
const version = /^patch:node-gyp@npm%3A(\d+\.\d+\.\d+)#/.exec(patch)?.[1] ?? '';
/** The release the patch is made from, which only the patch may use, and the patched package. */
const SOURCE = `node-gyp@npm:${version}`;
const PATCHED = `node-gyp@${patch}`;

/** Every way the lockfile would hand somebody a node-gyp without the patch. */
function unpatched(locked: z.infer<typeof LOCK>): string[] {
  const entries = Object.keys(locked).filter((key) => key.startsWith('node-gyp@'));
  const requests = Object.entries(locked).flatMap(([key, { dependencies }]) => {
    const asked = dependencies?.['node-gyp'] ?? ASKED;
    return asked === ASKED ? [] : [`${key} asks for node-gyp ${asked}`];
  });
  return [
    ...[SOURCE, PATCHED].filter((key) => !entries.includes(key)).map((key) => `missing ${key}`),
    ...entries.filter((key) => key !== SOURCE && key !== PATCHED).map((key) => `unpatched ${key}`),
    ...requests,
  ];
}

const consumer = (asked: string) => ({ 'consumer@npm:1.0.0': { dependencies: { 'node-gyp': asked } } });

test('the only node-gyp anything can get is the patched one', () => {
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(unpatched(lock)).toEqual([]);
});

test('a newer node-gyp in the tree is reported, with the package that asks for it', () => {
  const grown = { ...lock, 'node-gyp@npm:^99.0.0': {}, ...consumer('npm:^99.0.0') };
  expect(unpatched(grown)).toEqual([
    'unpatched node-gyp@npm:^99.0.0',
    'consumer@npm:1.0.0 asks for node-gyp npm:^99.0.0',
  ]);
});

test('a range that Yarn folds into the release the patch is made from is reported', () => {
  const { [SOURCE]: source = {}, ...others } = lock;
  const folded = `${SOURCE}, node-gyp@npm:^13.0.0`;
  expect(unpatched({ ...others, [folded]: source, ...consumer('npm:^13.0.0') })).toEqual([
    `missing ${SOURCE}`,
    `unpatched ${folded}`,
    'consumer@npm:1.0.0 asks for node-gyp npm:^13.0.0',
  ]);
});

test('a package that asks for that exact release is reported, although no entry of the lockfile changes', () => {
  expect(unpatched({ ...lock, ...consumer(`npm:${version}`) })).toEqual([
    `consumer@npm:1.0.0 asks for node-gyp npm:${version}`,
  ]);
});

test('a lockfile without the patched package is reported', () => {
  const without = Object.fromEntries(Object.entries(lock).filter(([key]) => key !== PATCHED));
  expect(unpatched(without)).toEqual([`missing ${PATCHED}`]);
});
