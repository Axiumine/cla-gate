// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni
import { expect, test } from 'vitest';
import { descriptionContaining } from './description.ts';

test('the pattern matches the text anywhere in a longer description', () => {
  const pattern = descriptionContaining('must be before');
  expect(pattern.test('The date must be before the start')).toBe(true);
  expect(pattern.test('The date must not be before the start')).toBe(false);
});

test('characters that mean something in a regular expression match only themselves', () => {
  const pattern = descriptionContaining('a.b (c)+');
  expect(pattern.test('x a.b (c)+ y')).toBe(true);
  expect(pattern.test('x aXb (c)+ y')).toBe(false);
  expect(pattern.test('x a.b c y')).toBe(false);
});
