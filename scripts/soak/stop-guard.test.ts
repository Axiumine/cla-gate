// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import process from 'node:process';
import { expect, onTestFinished, test, vi } from 'vitest';
import { onStop, type StopEvent, type Stops, systemStops } from './stop-guard.ts';

function fakeStops() {
  const events = new EventEmitter<Record<StopEvent, [cause?: unknown]>>();
  const exit = vi.fn<(code: number) => void>();
  const stops: Stops = {
    on: (event, listener) => events.on(event, listener),
    off: (event, listener) => events.off(event, listener),
    exit,
  };
  return { stops, events, exit };
}

test('the first event cleans up and then ends the process; the ones that follow are ignored', async () => {
  const { stops, events, exit } = fakeStops();
  const cleaned = Promise.withResolvers<undefined>();
  const cleanUp = vi.fn(async () => {
    await cleaned.promise;
  });
  onStop(stops, cleanUp);
  events.emit('SIGINT');
  events.emit('SIGTERM');
  await new Promise(setImmediate);
  expect(exit).not.toHaveBeenCalled();
  cleaned.resolve(undefined);
  await vi.waitFor(() => {
    expect(exit).toHaveBeenCalledExactlyOnceWith(130);
  });
  expect(cleanUp).toHaveBeenCalledExactlyOnceWith('SIGINT');
});

test('an uncaught error cleans up too, and ends with the code of a run that failed', async () => {
  const { stops, events, exit } = fakeStops();
  const cleanUp = vi.fn(() => Promise.resolve());
  onStop(stops, cleanUp);
  events.emit('uncaughtException', new Error('boom'));
  await vi.waitFor(() => {
    expect(exit).toHaveBeenCalledWith(2);
  });
  expect(cleanUp).toHaveBeenCalledWith('an uncaught error (boom)');
});

test('a clean-up that fails still ends the process', async () => {
  const { stops, events, exit } = fakeStops();
  onStop(stops, () => Promise.reject(new Error('no')));
  events.emit('SIGTERM');
  await vi.waitFor(() => {
    expect(exit).toHaveBeenCalledWith(143);
  });
});

test('after the release nothing listens', () => {
  const { stops, events } = fakeStops();
  const release = onStop(stops, () => Promise.resolve());
  expect(events.eventNames()).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP', 'uncaughtException']);
  release();
  expect(events.eventNames()).toEqual([]);
});

test('the real events and the real end are those of the process', () => {
  const listener = vi.fn<() => void>();
  systemStops.on('SIGHUP', listener);
  expect(process.listeners('SIGHUP')).toContain(listener);
  systemStops.off('SIGHUP', listener);
  expect(process.listeners('SIGHUP')).not.toContain(listener);
  const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  onTestFinished(() => {
    exit.mockRestore();
  });
  expect(() => {
    systemStops.exit(3);
  }).toThrow('exit 3');
});

/** A real process that guards itself, says when it is ready and runs `then`. */
async function guarded(then: string) {
  const script = `
    import { onStop, systemStops } from ${JSON.stringify(new URL('./stop-guard.ts', import.meta.url).href)};
    onStop(systemStops, async (reason) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      process.stdout.write('cleaned after ' + reason);
    });
    setInterval(() => {}, 1000);
    process.stdout.write('ready;');
    ${then}`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  await vi.waitFor(
    () => {
      expect(output).toContain('ready;');
    },
    { timeout: 20_000 },
  );
  const ended = async () => {
    await once(child, 'close');
    return { code: child.exitCode, output };
  };
  return { child, ended };
}

test.each([
  ['SIGINT', 130],
  ['SIGTERM', 143],
] as const)('a real process cleans up on %s before it ends', async (signal, code) => {
  const { child, ended } = await guarded('');
  const end = ended();
  child.kill(signal);
  expect(await end).toEqual({ code, output: `ready;cleaned after ${signal}` });
});

test('a real process cleans up after an error nobody caught', async () => {
  const { ended } = await guarded(`setTimeout(() => { throw new Error('boom'); }, 100);`);
  expect(await ended()).toEqual({ code: 2, output: 'ready;cleaned after an uncaught error (boom)' });
});
