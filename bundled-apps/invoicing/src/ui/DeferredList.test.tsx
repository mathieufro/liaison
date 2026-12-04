// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Deferred tab: open parks only, tax reviews (which wait for a person) first, and a gated
// override click reports that it went for approval.
import { describe, expect, it } from "bun:test"
import {
  deferredReason,
  deferredSubject,
  rememberableProduct,
  taxOverrideNote,
  visibleDeferredItems,
} from "./DeferredList"

describe("Deferred tab", () => {
  it("lists open parks only, tax reviews first", () => {
    const items = visibleDeferredItems([
      {
        id: "a",
        status: "awaiting_data",
        reason: "customer_email_missing",
        order_id: "1",
        order_number: "#1",
      },
      { id: "b", status: "resolved", reason: "order_cancelled", order_id: "2", order_number: "#2" },
      {
        id: "c",
        status: "awaiting_data",
        reason: "shopify_tax_mismatch",
        order_id: "3",
        order_number: "#3",
        resolution_options: ["shopify_reported", "as_computed"],
      },
    ])
    expect(items.map((i) => i.id)).toEqual(["c", "a"])
  })

  it("a gated override says it went for approval, an error shows its message", () => {
    expect(taxOverrideNote({ blocked: { approvalRequestId: "x" } })).toEqual({
      text: "Sent for approval.",
      isError: false,
    })
    expect(
      taxOverrideNote({
        status: "error",
        error: { code: "still_blocked", message: "Still blocked." },
      }),
    ).toEqual({
      text: "Still blocked.",
      isError: true,
    })
  })
})

describe("why a deferred row waits", () => {
  it("reads in words, and an unknown reason reads as words, never as its key", () => {
    expect(deferredReason({ reason: "issue_interrupted", status: "render_failed" })).toBe(
      "Its PDF was not made when it was issued: it is made again",
    )
    // P8-F29: a Stripe invoice park waiting on the card issuer read "issuer_undecided".
    expect(deferredReason({ reason: "issuer_undecided", status: "awaiting_config" })).toBe(
      "Waiting for you to decide who issues the invoices of card payments, in Settings",
    )
    expect(deferredReason({ reason: "something_new", status: "pending" })).toBe("Something new")
    expect(deferredReason({ reason: null, status: "awaiting_config" })).toBe("Awaiting config")
  })

  it("names a Stripe invoice's park as the Stripe invoice, not as an order id", () => {
    expect(
      deferredSubject({
        order_id: "stripe:in_123",
        order_number: null,
        blocked_on: { kind: "stripe_issuer_undecided", stripe_invoice_id: "in_123" },
      }),
    ).toBe("Stripe invoice in_123")
    expect(deferredSubject({ order_id: "stripe:in_9", order_number: null })).toBe(
      "Stripe invoice in_9",
    )
    expect(deferredSubject({ order_id: "5501", order_number: "#1093" })).toBe("Order #1093")
    expect(deferredSubject({ document_number: "F-0012", order_id: null, order_number: null })).toBe(
      "Document F-0012",
    )
  })
})

describe("remembering a Stripe product's rate", () => {
  it("is offered on a Stripe rate review whose line names its product, never elsewhere", () => {
    const park = (blocked_on: Record<string, unknown>, reason = "stripe_tax_mismatch") => ({
      id: "p",
      status: "awaiting_data",
      reason,
      order_id: null,
      order_number: null,
      resolution_options: ["shopify_reported", "as_computed"] as Array<
        "shopify_reported" | "as_computed"
      >,
      blocked_on,
    })
    const line = { tax_rate_bp: 550, liaison_rate_bp: 2000, product_ref: "prod_PRESS" }
    expect(rememberableProduct(park({ stripe_invoice_id: "in_1", lines: [line] }))).toBe(true)
    // No product named by Stripe, a Shopify order, or another park: nothing to remember.
    expect(
      rememberableProduct(
        park({ stripe_invoice_id: "in_1", lines: [{ ...line, product_ref: undefined }] }),
      ),
    ).toBe(false)
    expect(rememberableProduct(park({ lines: [line] }))).toBe(false)
    expect(
      rememberableProduct(
        park({ stripe_invoice_id: "in_1", lines: [line] }, "stripe_total_mismatch"),
      ),
    ).toBe(false)
  })
})
