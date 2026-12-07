// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import type http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pickSystemFreePort } from '../ci/lib/ports.ts';
import { exists, findOnPath } from '../ci/lib/test-support.ts';
import { type FixtureServer, listenOnLoopback } from '../leaks/fixture-server.ts';
import { listNames, makeTemporaryDirectory, readText, removeDirectory, writeText } from '../smoke/files.ts';

// docs/decisions.md: the Yarn patch of node-gyp (.yarn/patches) lets it unpack a download with `tar` 8. These tests run the
// installed `node-gyp install` against a loopback server: the download, the extraction and the checksum of what came.

const GYP = path.resolve(import.meta.dirname, '../../node_modules/node-gyp/bin/node-gyp.js');
/** Not the version of the running Node, so every address comes from `--dist-url`. */
const VERSION = '22.0.0';
const RELEASE = `node-v${VERSION}`;
const ARCHIVE = `${RELEASE}-headers.tar.gz`;
/** Large, so that `tar` reaches the end of the archive while the download is still open. */
const HEADER = '// node.h\n'.repeat(100_000);
const GZIP_TRAILER_BYTES = 8;
const LATE_MS = 500;
/** Far more than the stream buffers hold, so what is never read never reaches the checksum. */
const APPENDED_BYTES = 4 * 1024 * 1024;

let root: string;
let server: FixtureServer;

/** Everything but the gzip trailer at once, the trailer a little later, as on a slow connection. */
function sendLate(response: http.ServerResponse, archive: Buffer): void {
  response.writeHead(200, { 'content-length': archive.length });
  response.write(archive.subarray(0, -GZIP_TRAILER_BYTES));
  setTimeout(() => response.end(archive.subarray(-GZIP_TRAILER_BYTES)), LATE_MS);
}

interface Published {
  readonly archive: Buffer;
  readonly checksum: string;
  /** The archive with more after it than the checksum covers. */
  readonly appended: Buffer;
}

/**
 * `/<mode>/v22.0.0/<file>`: `late…` holds back the end of the archive, `…wrong` publishes another checksum, `appended`
 * sends more after the published archive.
 */
function answer(published: Published, url: string, response: http.ServerResponse): void {
  const [, mode = '', , file] = url.split('/');
  if (file === 'SHASUMS256.txt') {
    response.end(`${mode.endsWith('wrong') ? '0'.repeat(64) : published.checksum}  ${ARCHIVE}\n`);
  } else if (mode.startsWith('late')) {
    sendLate(response, published.archive);
  } else {
    response.end(mode === 'appended' ? published.appended : published.archive);
  }
}

function serve(archive: Buffer) {
  const published: Published = {
    archive,
    checksum: createHash('sha256').update(archive).digest('hex'),
    appended: Buffer.concat([archive, gzipSync(randomBytes(APPENDED_BYTES))]),
  };
  return (request: http.IncomingMessage, response: http.ServerResponse): void => {
    answer(published, request.url ?? '', response);
  };
}

/** Runs `node-gyp install` into a directory of its own and resolves with the directory of that Node version. */
async function install(name: string, mode: string, ...options: string[]): Promise<string> {
  const devdir = path.join(root, name);
  const args = [GYP, 'install', `--target=${VERSION}`, `--devdir=${devdir}`, `--dist-url=${server.origin}/${mode}`];
  // A bare environment: node-gyp takes options from `npm_config_*` and a proxy from the environment.
  const env = { PATH: String(process.env['PATH']), HOME: root, TMPDIR: root };
  await promisify(execFile)(process.execPath, [...args, ...options], { env });
  return path.join(devdir, VERSION);
}

/** The headers and gyp files of the archive arrived, one level up (`strip`), and nothing else did (`filter`). */
function expectHeaders(installed: string): void {
  const headers = path.join(installed, 'include', 'node');
  expect(listNames(headers).toSorted((a, b) => a.localeCompare(b))).toEqual(['common.gypi', 'node.h']);
  expect(readText(path.join(headers, 'node.h'))).toBe(HEADER);
}

beforeAll(async () => {
  root = makeTemporaryDirectory();
  const headers = path.join(root, 'source', RELEASE, 'include', 'node');
  writeText(path.join(headers, 'node.h'), HEADER);
  writeText(path.join(headers, 'common.gypi'), '{}\n');
  writeText(path.join(headers, 'notes.txt'), 'neither a header nor a gyp file\n');
  const pack = (target: string) =>
    execFileSync(findOnPath('tar'), ['-czf', target, '-C', path.join(root, 'source'), RELEASE]);
  pack(path.join(root, ARCHIVE));
  server = await listenOnLoopback(serve(pack('-')), pickSystemFreePort);
});

afterAll(async () => {
  await server.close();
  removeDirectory(root);
});

test('a download is checked and unpacked', async () => {
  expectHeaders(await install('whole', 'whole'));
});

test('a download whose last bytes come after the end of the archive is read to its end', async () => {
  expectHeaders(await install('late', 'late'));
});

test.each(['wrong', 'late-wrong'])('a checksum that does not match fails and installs nothing (%s)', async (mode) => {
  await expect(install(mode, mode)).rejects.toThrow(/local checksum [0-9a-f]{64} not match remote 0{64}/);
  expect(exists(path.join(root, mode, VERSION))).toBe(false);
});

test('data after the end of the published archive is part of the checksum, so it fails', async () => {
  await expect(install('appended', 'appended')).rejects.toThrow(/local checksum [0-9a-f]{64} not match remote/);
  expect(exists(path.join(root, 'appended', VERSION))).toBe(false);
});

test('an archive given with --tarball is unpacked from the file', async () => {
  expectHeaders(await install('file', 'whole', `--tarball=${path.join(root, ARCHIVE)}`));
});
