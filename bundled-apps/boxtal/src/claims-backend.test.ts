// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Claims by seller (S44, parity row 21, HB-P4-3): a claim on a DHL Express row is recorded in
// Liaison and never reported as lodged with the carrier, even when the claims flag says the
// carrier API is available; the result tells the operator how to file it with DHL (waybill
// number, packaging, photos). A Boxtal row's result is byte-for-byte today's. The approval card
// says who files a DHL claim.
import { describe, expect, it } from "bun:test"
import { claimOpen } from "./claims"
import type { BoxtalToolCtx, CrossAppEnvelope } from "./ctx"
import { summarizeClaimOpen } from "./summarizers"
import { createMockDb } from "./test-db"

const AWB = "1103733901"

function makeCtx(claimsApiAvailable: boolean) {
  const db = createMockDb({
    seed: {
      shipment: [
        { id: "B1", tracking_status: "INCIDENT", boxtal_order_id: "ord-1" },
        {
          id: "D1",
          tracking_status: "EXCEPTION",
          carrier_backend: "dhl_express",
          carrier_order_id: AWB,
          tracking_number: AWB,
        },
        {
          id: "D_DELIVERED",
          tracking_status: "DELIVERED",
          carrier_backend: "dhl_express",
          carrier_order_id: "1103733902",
        },
      ],
    },
  })
  const calls: string[] = []
  const executeTool = async (): Promise<CrossAppEnvelope> => ({
    status: "error",
    error: { code: "unmocked", message: "x" },
  })
  const ctx: BoxtalToolCtx & { claimsApiAvailable?: boolean } = {
    orgId: "org_1",
    db,
    fetch: async (url: string) => {
      calls.push(url)
      return { status: 500, headers: {}, body: "{}" }
    },
    connections: {},
    config: { get: async () => null, has: async () => false },
    executeTool,
    claimsApiAvailable,
  }
  return { ctx, db, calls }
}

const INPUT = { type: "damaged", amount: 120, evidence_file_ids: [] }

describe("claim_open by seller (S44)", () => {
  it("a DHL row: recorded locally, never submitted, with the filing guide naming the waybill", async () => {
    const { ctx, db, calls } = makeCtx(true)
    const res = await claimOpen(ctx, { shipment_id: "D1", ...INPUT })
    expect(res).toMatchObject({ status: "open", submitted_to_carrier: false })
    expect(res.filing_guide).toBe(
      `File this claim with DHL Express customer service (MyDHL+ or your DHL contact), quoting waybill ${AWB}. Keep the packaging and photos of the damage.`,
    )
    const [row] = (await db.findMany("claim", {})) as Array<Record<string, unknown>>
    expect(row).toMatchObject({ shipment_id: "D1", submitted_to_carrier: false })
    expect(calls).toEqual([])
  })

  it("a Boxtal row: today's result exactly, no filing guide", async () => {
    const { ctx } = makeCtx(true)
    const res = await claimOpen(ctx, { shipment_id: "B1", ...INPUT })
    expect(Object.keys(res).sort()).toEqual(["claim_id", "status", "submitted_to_carrier"])
    expect(res).toEqual({ claim_id: res.claim_id, status: "open", submitted_to_carrier: true })
    const off = await claimOpen(makeCtx(false).ctx, { shipment_id: "B1", ...INPUT })
    expect(off).toEqual({ claim_id: off.claim_id, status: "open", submitted_to_carrier: false })
  })

  it("a delivered DHL row stays not claimable", async () => {
    const { ctx } = makeCtx(true)
    await expect(claimOpen(ctx, { shipment_id: "D_DELIVERED", ...INPUT })).rejects.toThrow(
      "not in an exception state",
    )
  })
})

describe("the claim approval card by seller", () => {
  const params = { shipment_id: "D1", type: "damaged", amount: 120 }

  it("a DHL row: recorded in Liaison, you file it with DHL Express", async () => {
    const s = await summarizeClaimOpen(params, undefined, {
      context: { id: "D1", tracking_status: "EXCEPTION", carrier_backend: "dhl_express" },
    })
    expect(s.lines).toContain("Recorded in Liaison; you file it with DHL Express")
  })

  it("a Boxtal row: no such line", async () => {
    const s = await summarizeClaimOpen(params, undefined, {
      context: { id: "B1", tracking_status: "INCIDENT" },
    })
    expect(s.lines.some((l) => l.includes("you file it"))).toBe(false)
  })
})
