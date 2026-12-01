// SPDX-License-Identifier: FSL-1.1-ALv2
import { type MissingAccessDetails, missingAccessError } from "~/modules/permissions/missing-access"

/**
 * A permission denial that names the exact missing scope and tells the actor it
 * is requestable. Thrown by `requireScope` (and the scope-request decide path)
 * instead of a bare `HTTPException(403, "Forbidden")` so the error handler can
 * serialize `{ code: "PERMISSION_DENIED", details: { missingScope, requestable } }`.
 *
 * This is a plain `Error` subclass (NOT an `HTTPException`) so the error
 * handler's second branch (`typeof status === "number" && typeof code === "string"`)
 * serializes its `message`/`code`/`details`.
 */
export class PermissionDeniedError extends Error {
  readonly status = 403
  readonly code = "PERMISSION_DENIED"
  readonly details: MissingAccessDetails | { requestable: false }

  constructor(opts: { missingScope?: string; message?: string }) {
    // The message and details of a named scope come from the one refusal shape
    // (missing-access.ts); the default-deny path names nothing it could request.
    const named = opts.missingScope
      ? missingAccessError({
          scopes: [opts.missingScope],
          ...(opts.message ? { lead: opts.message } : {}),
        })
      : null
    super(
      named?.message ?? opts.message ?? "Permission denied: you do not have access to this action.",
    )
    this.name = "PermissionDeniedError"
    this.details = named?.details ?? { requestable: false }
  }
}
