// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Every decision the app makes on a Boxtal error, in one place. `classifyBoxtalError(err, op)`
// maps an error thrown by a Boxtal call to the neutral `{kind, code, message}`, per operation,
// with today's codes and messages verbatim; `null` means "not a Boxtal answer this operation
// recognises": the caller rethrows it unchanged. The predicates below were moved here from the
// modules that used them (which re-export them under the same names).
//
// Errors arrive in two forms: the in-process `BoxtalApiError` (status + body), and the plain
// `Error` the sandbox worker IPC flattens it to (message only). Each predicate keeps the forms
// it accepted before the move.

import { BoxtalApiError } from "../../lib/boxtal-v3-client"
import type { CarrierOp, NeutralCarrierError } from "../types"

/**
 * Extract Boxtal's human-readable validation detail from an error response body
 * so a 422 surfaces WHY the shipment was rejected (the v3 API returns
 * `{ messages: [{ severity, text }] }`; some errors use `{ message }`). Falls
 * back to a truncated raw body. Without this, agents/users get an opaque
 * "rejected (422)" with no actionable field — surfaced by the M0.3 live run.
 */
export function summarizeBoxtalError(body: string): string {
  if (!body) return ""
  try {
    const parsed = JSON.parse(body) as {
      messages?: Array<{ text?: string }>
      errors?: Array<{ code?: string; message?: string; parameters?: unknown }>
      message?: string
    }
    const texts = (parsed.messages ?? []).map((m) => m.text).filter((t): t is string => !!t)
    if (texts.length > 0) return texts.join("; ")
    // The v3 `errors[]` envelope: each error's own field + message when it names them (its
    // `parameters`), else its code.
    const errs: string[] = []
    for (const e of parsed.errors ?? []) {
      const params = Array.isArray(e?.parameters)
        ? (e.parameters as Array<Record<string, unknown>>)
        : []
      const named = params
        .map((p) => {
          const field = [p?.propertyPath, p?.field, p?.path].find((v) => typeof v === "string" && v)
          const msg = [p?.message, p?.text, p?.detail].find((v) => typeof v === "string" && v)
          if (msg) return field ? `${field}: ${msg}` : String(msg)
          return null
        })
        .filter((t): t is string => !!t)
      if (named.length > 0) errs.push(...named)
      else if (typeof e?.message === "string" && e.message) errs.push(e.message)
      else if (typeof e?.code === "string" && e.code) errs.push(e.code)
    }
    if (errs.length > 0) return errs.join("; ")
    if (parsed.message) return parsed.message
  } catch {
    // non-JSON body — fall through to the raw slice
  }
  return body.slice(0, 300)
}

/** Boxtal refusing the route itself (an XML `<error>` on a 200, or a 400/404/422
 *  such as "code postal 250 invalide pour le code pays US") is a validation answer
 *  about the input: `cotation_invalid`, a 4xx the caller fixes. An auth refusal,
 *  a throttle, a 5xx or a transport failure stays `cotation_error`, an upstream
 *  fault. */
export function cotationErrorCode(err: BoxtalApiError): "cotation_invalid" | "cotation_error" {
  const s = err.status
  return s === 200 || s === 400 || s === 404 || s === 422 ? "cotation_invalid" : "cotation_error"
}

/**
 * Boxtal returns a functional 4xx (NoShippingDocumentException /
 * NoPackageTrackingFoundException) when the label or tracking is not yet
 * available for a freshly-created order. That is a normal "not ready yet"
 * state, NOT a tool failure — callers surface it as an empty/pending result so
 * an agent/operator polling right after create gets a 200, not a 500. (Live
 * Boxtal raised these where the mock always returned data — M0.3.)
 */
export function isBoxtalNotReady(err: unknown, resource: string): boolean {
  // BoxtalApiError carries status+body in-process, but across the sandbox-worker
  // IPC boundary (worker-pool) the error is flattened to a plain Error that keeps
  // only its message ("Boxtal v3 GET .../{resource} failed (422)"). Match either
  // form: a 404/422 — from the status OR the message — on the {resource} endpoint
  // is the "not generated yet" signal. A GET has no request body to validate, so
  // a 4xx on a read endpoint is always "not ready," never a validation error.
  const status = err instanceof BoxtalApiError ? err.status : undefined
  const message = err instanceof Error ? err.message : String(err)
  const body = err instanceof BoxtalApiError ? err.body : ""
  const is404or422 = status === 404 || status === 422 || /\((?:404|422)\)/.test(message)
  return is404or422 && `${message} ${body}`.includes(resource)
}

/** The shipping order does not exist upstream (import by id): 404/422 or the named exception. */
export function isOrderNotFound(err: unknown): boolean {
  const status = err instanceof BoxtalApiError ? err.status : undefined
  const message = err instanceof Error ? err.message : String(err)
  return (
    status === 404 ||
    status === 422 ||
    /\((?:404|422)\)/.test(message) ||
    message.includes("ShippingOrderNotFoundException")
  )
}

/** A 401/403 from Boxtal, in-process or flattened to its message across the worker IPC. */
export function isAuthRefused(err: unknown): boolean {
  const status = err instanceof BoxtalApiError ? err.status : undefined
  const message = err instanceof Error ? err.message : String(err)
  return status === 401 || status === 403 || /\((?:401|403)\)|\b401 after refresh\b/.test(message)
}

/** The in-process "this order is gone" answer (404/410) used by cancel and settle. */
function isGone(err: unknown): err is BoxtalApiError {
  return err instanceof BoxtalApiError && (err.status === 404 || err.status === 410)
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function answer(
  kind: NeutralCarrierError["kind"],
  code: string,
  message: string,
  err: unknown,
): NeutralCarrierError {
  return err instanceof BoxtalApiError
    ? { kind, code, message, status: err.status }
    : { kind, code, message }
}

/**
 * The create decision (keep the reservation on `uncertain`, release it on anything else).
 * A 5xx (incl. the 504 budget exhaustion) is indeterminate; a 422 naming the phone is a fixable
 * recipient field (checked BEFORE the payment refusal); a 422 InvalidPaymentException is the
 * account, not the shipment; every other Boxtal status is a rejection of this shipment. Anything
 * that is not a Boxtal answer (transport failure, IPC-flattened error) may have bought the label:
 * uncertain.
 */
function classifyCreate(err: unknown): NeutralCarrierError {
  if (err instanceof BoxtalApiError) {
    if (err.status >= 500) {
      return answer(
        "uncertain",
        "create_uncertain",
        "Boxtal returned a server error; verify the order in the Boxtal dashboard before retrying.",
        err,
      )
    }
    if (err.status === 422 && err.body.includes("Phone")) {
      const detail = summarizeBoxtalError(err.body)
      return answer(
        "validation",
        "validation",
        detail ? `recipient phone invalid: ${detail}` : "recipient phone invalid",
        err,
      )
    }
    if (err.status === 422 && err.body.includes("InvalidPaymentException")) {
      return answer(
        "account",
        "boxtal_account_payment_blocked",
        "Boxtal refused the order because the Boxtal ACCOUNT cannot pay for it, not because of anything in this shipment. " +
          "Its deferred-payment ceiling (encours) is reached, or the payment method / SEPA mandate is invalid. " +
          "Nothing was bought and nothing was charged. " +
          "Fix: pay the pending Boxtal invoices (card, instant transfer or PayPal) to free the encours, or ask Boxtal support to raise it, then retry.",
        err,
      )
    }
    const detail = summarizeBoxtalError(err.body)
    return answer(
      "validation",
      "validation",
      detail
        ? `Boxtal rejected the shipment (${err.status}): ${detail}`
        : `Boxtal rejected the shipment (${err.status})`,
      err,
    )
  }
  return answer(
    "uncertain",
    "unknown",
    `Boxtal did not confirm the shipment (${messageOf(err)}). ` +
      "Check the order in the Boxtal dashboard before retrying, so a second label is not bought.",
    err,
  )
}

/**
 * Neutral classification of an error thrown by a Boxtal call during `op`. Codes and messages
 * are the tool-facing texts of today's call sites; `null` = rethrow unchanged.
 */
export function classifyBoxtalError(err: unknown, op: CarrierOp): NeutralCarrierError | null {
  switch (op) {
    case "create":
      return classifyCreate(err)
    case "quote": {
      if (!(err instanceof BoxtalApiError)) return null
      const code = cotationErrorCode(err)
      const kind =
        code === "cotation_invalid"
          ? "validation"
          : err.status === 401 || err.status === 403
            ? "auth"
            : "upstream"
      return answer(kind, code, err.message, err)
    }
    case "track":
    case "documents": {
      const resource = op === "track" ? "tracking" : "shipping-document"
      if (isBoxtalNotReady(err, resource))
        return answer("not_ready", "not_ready", messageOf(err), err)
      if (isAuthRefused(err)) return answer("auth", "auth", messageOf(err), err)
      return null
    }
    case "cancel":
    case "settle_order":
      return isGone(err) ? answer("not_found", "not_found", err.message, err) : null
    case "import_order":
      return isOrderNotFound(err) ? answer("not_found", "not_found", messageOf(err), err) : null
    case "connect":
      return err instanceof BoxtalApiError && err.status === 401
        ? answer("auth", "auth", err.message, err)
        : null
    case "get_order":
      return isAuthRefused(err) ? answer("auth", "auth", messageOf(err), err) : null
    case "pickup_cancel":
      // Boxtal books no pickup, so it never cancels one.
      return null
  }
}
