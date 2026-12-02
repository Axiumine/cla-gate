// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Giovanni Manzoni

/** Why a call ended: no usable answer (`unreachable`), the identity or the project refused (`login_refused`, `secrets_refused`) or an answer the API does not document. */
export type InfisicalFailureReason = 'unreachable' | 'login_refused' | 'secrets_refused' | 'unexpected_response';

/** A failed read of the secrets (E19-S13). Carries the reason and the HTTP status when there was one; its message is the reason alone. */
export class InfisicalFailure extends Error {
  override readonly name = 'InfisicalFailure';
  readonly reason: InfisicalFailureReason;
  readonly status: number | undefined;

  constructor(reason: InfisicalFailureReason, status?: number) {
    super(status === undefined ? reason : `${reason} (${status})`);
    this.reason = reason;
    this.status = status;
  }
}
