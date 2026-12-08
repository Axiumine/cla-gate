// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// The real server, started by `boot()` as `yarn start` does, for the soak: it listens on a random free loopback port and its
// GitHub is fake-github.ts.
import { EventEmitter } from 'node:events';
import { ensureVisualWorld } from '../../e2e/support/world/visual-world.ts';
import { boot, type RunningServer } from '../../src/server/boot.ts';
import { pickSystemFreePort } from '../ci/lib/ports.ts';
import type { FakeGitHub } from './fake-github.ts';
import { logSink } from './log-sink.ts';
import type { Site } from './requests.ts';
import { APP_ID, environment, soakGitHub } from './server-settings.ts';
import type { SoakDatabase } from './soak-database.ts';

export interface StartOptions {
  readonly database: SoakDatabase;
  /** Given every log line of the server: the control uses it to leak on purpose. */
  readonly keep?: (line: string) => void;
  /**
   * How the GitHub client waits between two writes. By default it does not: GitHub asks for a second between writes, which
   * the fake one does not need and which would make a round of 40 pull requests take minutes.
   */
  readonly githubSleep?: (milliseconds: number) => Promise<void>;
}

const noWait = (): Promise<void> => Promise.resolve();
export interface Running {
  readonly server: RunningServer;
  readonly site: Site;
  readonly github: FakeGitHub;
  readonly errors: readonly string[];
}

/** @throws Error when the server does not start; it names the messages of the errors it logged. */
export async function startServer({ database, keep, githubSleep = noWait }: StartOptions): Promise<Running> {
  await ensureVisualWorld(database.owner, new Date());
  const env = environment(database.url, await pickSystemFreePort());
  const fake = soakGitHub();
  const sink = logSink(keep);
  const server = await boot({
    env,
    signals: Object.assign(new EventEmitter(), { exitCode: undefined }),
    fetch: fake.fetch,
    githubSleep,
    logDestination: { write: sink.write },
    reconcileOnStart: false,
    ...database.boot,
  });
  if (server === undefined) {
    throw new Error(`the server did not start: ${sink.errors.join(', ')}`);
  }
  const site = { address: server.address, appId: APP_ID, webhookSecret: String(env['GITHUB_WEBHOOK_SECRET']) };
  return { server, site, github: fake, errors: sink.errors };
}
