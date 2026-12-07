// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// Which server test files need a real PostgreSQL server of their own, one file at a time, and which of them also change the
// roles of that server. The CI jobs are split by these lists (docs/ci-runners.md, The LAN PostgreSQL server): the files are
// found by what they use, so a new race test joins its list without anybody writing its name anywhere.
import fs from 'node:fs';
import path from 'node:path';
import { compareNames } from '../../code-caps/types.ts';

/** The harness names that mean "this file talks to the run's database itself, or only runs on a real server". */
const NEEDS_SERVER =
  /\b(?:realPostgresOnly|realPostgresRolesOnly|requireTestDatabaseUrl|withConnections|connectionsTo)\b|\bopenTestDatabase\(|\binject\(\s*['"]testDatabaseUrl['"]\s*\)/;
/** A role test is called or imported; a comment that names the wrapper is neither. */
const ROLE_TEST = /\brealPostgresRolesOnly\(|^import[^;]*?\brealPostgresRolesOnly\b/m;

export interface Source {
  readonly path: string;
  readonly text: string;
}

export interface RealPostgresFiles {
  /** For a shared server: no test of these files creates or alters a role. */
  readonly lan: readonly string[];
  /** For a server of the job's own: role tests. */
  readonly roles: readonly string[];
}

export function classify(sources: readonly Source[]): RealPostgresFiles {
  const needing = sources
    .filter((source) => NEEDS_SERVER.test(source.text))
    .toSorted((a, b) => compareNames(a.path, b.path));
  const pathsWhere = (roles: boolean): string[] =>
    needing.filter((source) => ROLE_TEST.test(source.text) === roles).map((source) => source.path);
  return { lan: pathsWhere(false), roles: pathsWhere(true) };
}

/** The test files of the `server` Vitest project below `root`, as repository paths (vitest.projects.ts). */
export function serverTestFiles(root: string): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the repository's own src directory
  return fs
    .readdirSync(path.join(root, 'src'), { recursive: true, encoding: 'utf8' })
    .map((file) => `src/${file.split(path.sep).join('/')}`)
    .filter((file) => file.endsWith('.test.ts') && !file.startsWith('src/web/'))
    .sort(compareNames);
}

export function realPostgresFiles(root: string): RealPostgresFiles {
  return classify(
    serverTestFiles(root).map((file) => ({
      path: file,
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file just listed below the repository's src
      text: fs.readFileSync(path.join(root, file), 'utf8'),
    })),
  );
}
