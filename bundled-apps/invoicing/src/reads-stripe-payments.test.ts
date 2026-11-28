// SPDX-License-Identifier: FSL-1.1-ALv2
//
// documents_for_card_payments: the Liaison invoice behind a Stripe payment, by its
// PaymentIntent or its charge, directly or through the sale's claim rows.
import { describe, expect, test } from "bun:test"
import { documentsForCardPayments } from "./reads-stripe-payments"
import { createMockDb } from "./test-db"

const DOC_A = "00000000-0000-4000-8000-0000000000a1"
const DOC_B = "00000000-0000-4000-8000-0000000000b1"
const DOC_C = "00000000-0000-4000-8000-0000000000c1"

function ctx() {
  const db = createMockDb({
    bridgeWhereOperators: true,
    seed: {
      documents: [
        {
          id: DOC_A,
          type: "invoice",
          number: "F-0001",
          status: "issued",
          payment_status: "paid",
          external_ref: "stripe:pi_A",
        },
        {
          id: DOC_B,
          type: "invoice",
          number: "F-0002",
          status: "issued",
          payment_status: "paid",
          external_ref: null,
        },
        {
          id: DOC_C,
          type: "invoice",
          number: "F-0003",
          status: "issued",
          payment_status: "paid",
          external_ref: "stripe:ch_C",
        },
      ],
      stripe_sales: [
        { id: "00000000-0000-4000-8000-0000000000f1", key: "stripe:pi_B", document_id: DOC_B },
      ],
    },
  })
  return { db }
}

describe("documentsForCardPayments", () => {
  test("a payment's invoice is found by its PaymentIntent, its claim row or its charge", async () => {
    const r = await documentsForCardPayments(ctx() as never, {
      payments: [
        { chargeId: "ch_A", paymentIntent: "pi_A" },
        { chargeId: "ch_B", paymentIntent: "pi_B" },
        { chargeId: "ch_C", paymentIntent: null },
        { chargeId: "ch_none", paymentIntent: "pi_none" },
      ],
    })
    expect(r.links.map((l) => [l.chargeId, l.number])).toEqual([
      ["ch_A", "F-0001"],
      ["ch_B", "F-0002"],
      ["ch_C", "F-0003"],
    ])
  })

  test("ids that are not Stripe payment ids are ignored, and nothing asked is nothing read", async () => {
    expect(
      await documentsForCardPayments(ctx() as never, {
        payments: [{ chargeId: "in_X" }, { chargeId: 12 }, null],
      }),
    ).toEqual({ links: [] })
    expect(await documentsForCardPayments(ctx() as never, {})).toEqual({ links: [] })
  })
})
