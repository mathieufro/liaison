// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Boxtal error classifier reproduces, per operation, every decision the app makes on a
// Boxtal error today: the create keep/release branches with their verbatim codes and messages,
// the quote's cotation codes, the read endpoints' "not ready yet", the not-found and auth
// predicates. Each row is one branch: dropping, merging or reordering a branch fails it.
// Errors come both as the in-process BoxtalApiError and as the plain Error the sandbox worker
// IPC flattens it to (message only), where today's predicate accepts that form.
import { describe, expect, it } from "bun:test"
import { BoxtalApiError } from "../../lib/boxtal-v3-client"
import type { CarrierOp, NeutralCarrierError } from "../types"
import { classifyBoxtalError } from "./errors"

const PAYMENT_BLOCKED_MESSAGE =
  "Boxtal refused the order because the Boxtal ACCOUNT cannot pay for it, not because of anything in this shipment. " +
  "Its deferred-payment ceiling (encours) is reached, or the payment method / SEPA mandate is invalid. " +
  "Nothing was bought and nothing was charged. " +
  "Fix: pay the pending Boxtal invoices (card, instant transfer or PayPal) to free the encours, or ask Boxtal support to raise it, then retry."

const UNCERTAIN_MESSAGE =
  "Boxtal returned a server error; verify the order in the Boxtal dashboard before retrying."

const unknownMessage = (detail: string) =>
  `Boxtal did not confirm the shipment (${detail}). ` +
  "Check the order in the Boxtal dashboard before retrying, so a second label is not bought."

const phoneBody = JSON.stringify({
  messages: [{ severity: "ERROR", text: "shipment.toAddress.contact.phone: invalid Phone" }],
})
const paymentBody = JSON.stringify({
  errors: [{ code: "InvalidPaymentException", message: "payment refused", parameters: null }],
})
const bothBody = JSON.stringify({
  messages: [{ severity: "ERROR", text: "Phone missing" }],
  errors: [{ code: "InvalidPaymentException" }],
})
const forbiddenBody = JSON.stringify({ message: "forbidden for this account" })

function api(
  status: number,
  body = "",
  message = `Boxtal v3 POST /shipping-orders failed (${status})`,
) {
  return new BoxtalApiError(message, status, body)
}

interface Row {
  name: string
  op: CarrierOp
  err: unknown
  expected: NeutralCarrierError | null
}

const rows: Row[] = [
  // — create: keep (uncertain) vs release, codes and messages verbatim —
  {
    name: "create 500 -> uncertain create_uncertain",
    op: "create",
    err: api(500),
    expected: {
      kind: "uncertain",
      code: "create_uncertain",
      message: UNCERTAIN_MESSAGE,
      status: 500,
    },
  },
  {
    name: "create 503 -> uncertain create_uncertain",
    op: "create",
    err: api(503),
    expected: {
      kind: "uncertain",
      code: "create_uncertain",
      message: UNCERTAIN_MESSAGE,
      status: 503,
    },
  },
  {
    name: "create 504 budget exhausted -> uncertain create_uncertain",
    op: "create",
    err: new BoxtalApiError(
      "Boxtal request exceeded its 10000ms budget (upstream too slow): nothing further was sent.",
      504,
    ),
    expected: {
      kind: "uncertain",
      code: "create_uncertain",
      message: UNCERTAIN_MESSAGE,
      status: 504,
    },
  },
  {
    name: "create 422 Phone -> validation with the detail",
    op: "create",
    err: api(422, phoneBody),
    expected: {
      kind: "validation",
      code: "validation",
      message: "recipient phone invalid: shipment.toAddress.contact.phone: invalid Phone",
      status: 422,
    },
  },
  {
    // The summary is empty only for an empty body, which cannot hold "Phone": a body naming
    // nothing summarizable falls back to its raw slice, so the detail is always present.
    name: "create 422 Phone in a non-JSON body -> raw slice as the detail",
    op: "create",
    err: api(422, "Phone rejected"),
    expected: {
      kind: "validation",
      code: "validation",
      message: "recipient phone invalid: Phone rejected",
      status: 422,
    },
  },
  {
    name: "create 422 Phone AND InvalidPaymentException -> Phone wins",
    op: "create",
    err: api(422, bothBody),
    expected: {
      kind: "validation",
      code: "validation",
      message: "recipient phone invalid: Phone missing",
      status: 422,
    },
  },
  {
    name: "create 422 InvalidPaymentException -> account boxtal_account_payment_blocked",
    op: "create",
    err: api(422, paymentBody),
    expected: {
      kind: "account",
      code: "boxtal_account_payment_blocked",
      message: PAYMENT_BLOCKED_MESSAGE,
      status: 422,
    },
  },
  {
    name: "create 403 -> validation 'rejected (403)' with the detail",
    op: "create",
    err: api(403, forbiddenBody),
    expected: {
      kind: "validation",
      code: "validation",
      message: "Boxtal rejected the shipment (403): forbidden for this account",
      status: 403,
    },
  },
  {
    name: "create 403 with no body -> validation 'rejected (403)'",
    op: "create",
    err: api(403),
    expected: {
      kind: "validation",
      code: "validation",
      message: "Boxtal rejected the shipment (403)",
      status: 403,
    },
  },
  {
    name: "create 200 non-JSON -> validation 'rejected (200)' (raw body slice)",
    op: "create",
    err: new BoxtalApiError("Boxtal v3 response was not valid JSON", 200, "<html>oops</html>"),
    expected: {
      kind: "validation",
      code: "validation",
      message: "Boxtal rejected the shipment (200): <html>oops</html>",
      status: 200,
    },
  },
  {
    name: "create 401 after refresh -> validation, never auth",
    op: "create",
    err: new BoxtalApiError(
      "Boxtal v3 session could not be established (401 after refresh)",
      401,
      "",
    ),
    expected: {
      kind: "validation",
      code: "validation",
      message: "Boxtal rejected the shipment (401)",
      status: 401,
    },
  },
  {
    name: "create 429 -> validation, never quota",
    op: "create",
    err: api(429),
    expected: {
      kind: "validation",
      code: "validation",
      message: "Boxtal rejected the shipment (429)",
      status: 429,
    },
  },
  {
    name: "create TypeError -> uncertain unknown",
    op: "create",
    err: new TypeError("fetch failed"),
    expected: { kind: "uncertain", code: "unknown", message: unknownMessage("fetch failed") },
  },
  {
    name: "create flattened '(500)' Error -> uncertain unknown, never create_uncertain",
    op: "create",
    err: new Error("Boxtal v3 POST /shipping-orders failed (500)"),
    expected: {
      kind: "uncertain",
      code: "unknown",
      message: unknownMessage("Boxtal v3 POST /shipping-orders failed (500)"),
    },
  },
  {
    name: "create thrown string -> uncertain unknown via String(err)",
    op: "create",
    err: "socket hang up",
    expected: { kind: "uncertain", code: "unknown", message: unknownMessage("socket hang up") },
  },
  // — quote: cotation codes, non-Boxtal rethrown —
  {
    name: "quote 200 cotation <error> -> validation cotation_invalid",
    op: "quote",
    err: new BoxtalApiError("Boxtal v1 cotation error [x]: code postal invalide", 200, "<xml/>"),
    expected: {
      kind: "validation",
      code: "cotation_invalid",
      message: "Boxtal v1 cotation error [x]: code postal invalide",
      status: 200,
    },
  },
  {
    name: "quote 422 -> validation cotation_invalid",
    op: "quote",
    err: api(422, "", "Boxtal v1 cotation failed (422)"),
    expected: {
      kind: "validation",
      code: "cotation_invalid",
      message: "Boxtal v1 cotation failed (422)",
      status: 422,
    },
  },
  {
    name: "quote 401 -> auth, code stays cotation_error",
    op: "quote",
    err: api(401, "", "Boxtal v1 cotation failed (401)"),
    expected: {
      kind: "auth",
      code: "cotation_error",
      message: "Boxtal v1 cotation failed (401)",
      status: 401,
    },
  },
  {
    name: "quote 503 -> upstream cotation_error",
    op: "quote",
    err: api(503, "", "Boxtal v1 cotation failed (503)"),
    expected: {
      kind: "upstream",
      code: "cotation_error",
      message: "Boxtal v1 cotation failed (503)",
      status: 503,
    },
  },
  {
    name: "quote TypeError -> null (rethrown)",
    op: "quote",
    err: new TypeError("boom"),
    expected: null,
  },
  // — reads: not ready only on the named resource —
  {
    name: "track 404 on the tracking endpoint -> not_ready",
    op: "track",
    err: new BoxtalApiError("Boxtal v3 GET /shipping-orders/o1/tracking failed (404)", 404, ""),
    expected: {
      kind: "not_ready",
      code: "not_ready",
      message: "Boxtal v3 GET /shipping-orders/o1/tracking failed (404)",
      status: 404,
    },
  },
  {
    name: "track flattened '(422)' on tracking -> not_ready",
    op: "track",
    err: new Error("Boxtal v3 GET /shipping-orders/o1/tracking failed (422)"),
    expected: {
      kind: "not_ready",
      code: "not_ready",
      message: "Boxtal v3 GET /shipping-orders/o1/tracking failed (422)",
    },
  },
  {
    name: "track 404 on another resource -> null",
    op: "track",
    err: new BoxtalApiError("Boxtal v3 GET /shipping-orders/o1 failed (404)", 404, ""),
    expected: null,
  },
  {
    name: "track flattened '(401)' -> auth",
    op: "track",
    err: new Error("Boxtal v3 GET /shipping-orders/o1/tracking failed (401)"),
    expected: {
      kind: "auth",
      code: "auth",
      message: "Boxtal v3 GET /shipping-orders/o1/tracking failed (401)",
    },
  },
  {
    name: "track 500 -> null",
    op: "track",
    err: new BoxtalApiError("Boxtal v3 GET /shipping-orders/o1/tracking failed (500)", 500, ""),
    expected: null,
  },
  {
    name: "documents 422 on shipping-document -> not_ready",
    op: "documents",
    err: new BoxtalApiError(
      "Boxtal v3 GET /shipping-orders/o1/shipping-document failed (422)",
      422,
      "NoShippingDocumentException",
    ),
    expected: {
      kind: "not_ready",
      code: "not_ready",
      message: "Boxtal v3 GET /shipping-orders/o1/shipping-document failed (422)",
      status: 422,
    },
  },
  {
    name: "documents 404 on tracking -> null (wrong resource)",
    op: "documents",
    err: new BoxtalApiError("Boxtal v3 GET /shipping-orders/o1/tracking failed (404)", 404, ""),
    expected: null,
  },
  // — not found: cancel/settle in-process only, import also flattened —
  {
    name: "cancel 404 -> not_found",
    op: "cancel",
    err: api(404, "", "Boxtal v3 GET /shipping-orders/o1 failed (404)"),
    expected: {
      kind: "not_found",
      code: "not_found",
      message: "Boxtal v3 GET /shipping-orders/o1 failed (404)",
      status: 404,
    },
  },
  {
    name: "cancel 410 -> not_found",
    op: "cancel",
    err: api(410, "", "gone"),
    expected: { kind: "not_found", code: "not_found", message: "gone", status: 410 },
  },
  {
    name: "cancel flattened '(404)' -> null (instanceof-only rule)",
    op: "cancel",
    err: new Error("Boxtal v3 GET /shipping-orders/o1 failed (404)"),
    expected: null,
  },
  { name: "cancel 422 -> null", op: "cancel", err: api(422), expected: null },
  {
    name: "settle_order 410 -> not_found",
    op: "settle_order",
    err: api(410, "", "gone"),
    expected: { kind: "not_found", code: "not_found", message: "gone", status: 410 },
  },
  {
    name: "settle_order flattened '(404)' -> null",
    op: "settle_order",
    err: new Error("failed (404)"),
    expected: null,
  },
  {
    name: "import_order 422 -> not_found",
    op: "import_order",
    err: api(422, "", "Boxtal v3 GET /shipping-orders/x failed (422)"),
    expected: {
      kind: "not_found",
      code: "not_found",
      message: "Boxtal v3 GET /shipping-orders/x failed (422)",
      status: 422,
    },
  },
  {
    name: "import_order flattened ShippingOrderNotFoundException -> not_found",
    op: "import_order",
    err: new Error("ShippingOrderNotFoundException: no order x"),
    expected: {
      kind: "not_found",
      code: "not_found",
      message: "ShippingOrderNotFoundException: no order x",
    },
  },
  {
    name: "import_order flattened '(404)' -> not_found",
    op: "import_order",
    err: new Error("Boxtal v3 GET /shipping-orders/x failed (404)"),
    expected: {
      kind: "not_found",
      code: "not_found",
      message: "Boxtal v3 GET /shipping-orders/x failed (404)",
    },
  },
  { name: "import_order 500 -> null", op: "import_order", err: api(500), expected: null },
  // — connect: 401 in-process only —
  {
    name: "connect 401 -> auth",
    op: "connect",
    err: api(401, "", "Boxtal v3 session could not be established (401 after refresh)"),
    expected: {
      kind: "auth",
      code: "auth",
      message: "Boxtal v3 session could not be established (401 after refresh)",
      status: 401,
    },
  },
  { name: "connect 403 -> null", op: "connect", err: api(403), expected: null },
  {
    name: "connect flattened '(401)' -> null",
    op: "connect",
    err: new Error("failed (401)"),
    expected: null,
  },
  // — get_order: the probe's auth predicate —
  {
    name: "get_order 403 -> auth",
    op: "get_order",
    err: api(403, "", "Boxtal v3 GET /shipping-orders/o1 failed (403)"),
    expected: {
      kind: "auth",
      code: "auth",
      message: "Boxtal v3 GET /shipping-orders/o1 failed (403)",
      status: 403,
    },
  },
  {
    name: "get_order flattened '401 after refresh' -> auth",
    op: "get_order",
    err: new Error("Boxtal v3 session could not be established (401 after refresh)"),
    expected: {
      kind: "auth",
      code: "auth",
      message: "Boxtal v3 session could not be established (401 after refresh)",
    },
  },
  { name: "get_order 404 -> null", op: "get_order", err: api(404), expected: null },
]

describe("classifyBoxtalError", () => {
  for (const row of rows) {
    it(row.name, () => {
      expect(classifyBoxtalError(row.err, row.op)).toEqual(row.expected)
    })
  }
})
