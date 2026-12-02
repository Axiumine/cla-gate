// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni

/**
 * The argument of `toHaveAccessibleDescription` for "the description contains this text". jest-dom 8 types that
 * argument as a string (the whole description) or a regular expression, no longer as an asymmetric matcher.
 */
export function descriptionContaining(text: string): RegExp {
  // eslint-disable-next-line security/detect-non-literal-regexp -- RegExp.escape makes the text match literally, so it cannot change the pattern
  return new RegExp(RegExp.escape(text));
}
