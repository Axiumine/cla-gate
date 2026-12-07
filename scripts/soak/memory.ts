// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
//
// One sample of what the process holds on to: the memory that is left after full collections.
import process from 'node:process';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { getHeapSpaceStatistics, type HeapSpaceInfo } from 'node:v8';

export interface Sample {
  /** Bytes in use in the V8 heap, without the spaces of compiled code ({@link CODE_SPACES}). */
  readonly objects: number;
  /** Memory outside that heap that objects of it keep alive, the bytes of a `Buffer` above all. */
  readonly external: number;
}

/**
 * The heap spaces that hold what V8 compiles. They grow for a hundred rounds and more as functions are optimised, whatever
 * the application keeps (docs/quality-gates.md, Server memory soak), and no object of the application is put in them.
 */
const CODE_SPACES = /^(?:code|trusted)_/;

/** Full collections per sample: what one frees (a finaliser, a weak reference) can make more garbage for the next. */
export const GC_PASSES = 4;

export interface MemoryDeps {
  /** Forces a full collection: `gc` of a Node started with `--expose-gc`. */
  readonly gc: () => unknown;
  readonly spaces: () => readonly Pick<HeapSpaceInfo, 'space_name' | 'space_used_size'>[];
  readonly usage: () => Pick<NodeJS.MemoryUsage, 'external'>;
}

/** @throws Error when the process was not started with `--expose-gc`: a sample without a collection says nothing. */
export function systemMemory(gc: (() => unknown) | undefined = globalThis.gc): MemoryDeps {
  if (gc === undefined) {
    throw new Error('the soak needs forced collections: start Node with --expose-gc (yarn soak does)');
  }
  return { gc, spaces: getHeapSpaceStatistics, usage: () => process.memoryUsage() };
}

/** Collects {@link GC_PASSES} times, with a turn of the event loop between them for closed handles, and reads the memory. */
export async function settledSample({ gc, spaces, usage }: MemoryDeps): Promise<Sample> {
  for (let pass = 0; pass < GC_PASSES; pass += 1) {
    await nextTurn();
    gc();
  }
  const objects = spaces()
    .filter((space) => !CODE_SPACES.test(space.space_name))
    .reduce((total, space) => total + space.space_used_size, 0);
  return { objects, external: usage().external };
}
