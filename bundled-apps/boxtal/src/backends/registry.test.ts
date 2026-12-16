// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The backend registry and the neutral row readers (S3): a row or offer written before the
// seam (no backend) reads as Boxtal; the registry asks only the Boxtal connection, once, and
// reads nothing else (no new bridge call: the recorded contract replay refuses one).
import { afterEach, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { BackendsTestAccess, backendById, backendOf, backendOfOffer, backendsFor } from "./index"
import { backendIdOfOffer, backendIdOfRow, carrierOrderIdOf } from "./rows"
import type { CarrierAdminCtx, CarrierBackend, HostFetch } from "./types"

afterEach(() => BackendsTestAccess.reset())

const noFetch: HostFetch = async () => {
  throw new Error("no upstream call expected")
}

/** A ctx counting every bridge it touches: connections reads and db reads. */
function countingCtx(connected: boolean) {
  const counts = { settings: 0, db: 0 }
  // Typed as the seam's db (A27 made `CarrierCtx.db` optional, so a ctx's `db` must fit it);
  // the trap still counts every property read, whatever the method.
  const target: CarrierAdminCtx["db"] = {
    findMany: async () => [],
    insert: async () => ({ id: "" }),
    update: async () => {},
    delete: async () => {},
  }
  const db = new Proxy(target, {
    get() {
      counts.db++
      return async () => null
    },
  })
  const ctx = {
    fetch: noFetch,
    db,
    connections: {
      boxtal: {
        getSettings: async () => {
          counts.settings++
          return connected ? { values: { environment: "sandbox" }, missing: [] as string[] } : null
        },
      },
    },
  }
  return { ctx, counts }
}

describe("row and offer readers", () => {
  it("a row with null carrier_backend resolves to boxtal", () => {
    expect(backendIdOfRow({ carrier_backend: null })).toBe("boxtal")
    expect(backendIdOfRow({})).toBe("boxtal")
    expect(backendIdOfRow({ carrier_backend: "dhl_express" })).toBe("dhl_express")
    expect(backendOf({ carrier_backend: null })).toEqual({ ok: true, value: backendById("boxtal") })
  })

  it("an offer without backend resolves to boxtal", () => {
    expect(backendIdOfOffer({ offer_code: "UPSE-Standard" })).toBe("boxtal")
    expect(backendIdOfOffer({ offer_code: "EXPRESS", backend: "dhl_express" })).toBe("dhl_express")
    // A persisted pre-seam offer: no `backend` key.
    const legacy = { offer_code: "UPSE-Standard", price_ht: 12 }
    const r = backendOfOffer(legacy)
    expect(r.ok && r.value.id).toBe("boxtal")
  })

  it("carrierOrderIdOf prefers carrier_order_id, falls back to boxtal_order_id", () => {
    expect(carrierOrderIdOf({ carrier_order_id: "c1", boxtal_order_id: "b1" })).toBe("c1")
    expect(carrierOrderIdOf({ carrier_order_id: null, boxtal_order_id: "b1" })).toBe("b1")
    expect(carrierOrderIdOf({})).toBeNull()
  })

  it("an unknown backend id is backend_unavailable, not Boxtal", () => {
    const r = backendOf({ carrier_backend: "pigeon_post" })
    expect(r.ok).toBe(false)
    expect(r.ok ? null : r.error.code).toBe("backend_unavailable")
    const o = backendOfOffer({ offer_code: "X", backend: "pigeon_post" })
    expect(o.ok ? null : o.error.code).toBe("backend_unavailable")
  })
})

describe("backendsFor", () => {
  it("with no Boxtal connection returns boxtal_not_connected with today's message", async () => {
    const { ctx } = countingCtx(false)
    expect(await backendsFor(ctx)).toEqual({
      ok: false,
      error: { code: "boxtal_not_connected", message: "Boxtal not connected" },
    })
  })

  it("makes exactly one connections read and no db read", async () => {
    const { ctx, counts } = countingCtx(true)
    const r = await backendsFor(ctx)
    expect(r.ok && r.value.map((b) => b.id)).toEqual(["boxtal"])
    expect(counts).toEqual({ settings: 1, db: 0 })
  })

  it("lists the test-registered backends that are ready, in order", async () => {
    const fake = (id: "boxtal" | "dhl_express", ready: boolean): CarrierBackend => ({
      ...backendById("boxtal"),
      id,
      ready: async () =>
        ready ? { ok: true, value: undefined } : { ok: false, error: { code: "x", message: "x" } },
    })
    BackendsTestAccess.set([fake("dhl_express", true), fake("boxtal", false)])
    const { ctx } = countingCtx(true)
    const r = await backendsFor(ctx)
    expect(r.ok && r.value.map((b) => b.id)).toEqual(["dhl_express"])
    expect(backendById("dhl_express").id).toBe("dhl_express")
  })
})

describe("manifest", () => {
  it("declares the four nullable neutral columns", () => {
    const m = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "..", "app.manifest.json"), "utf8"),
    ) as {
      schema: Record<string, { fields: Record<string, unknown> }>
    }
    const shipment = m.schema.shipment?.fields ?? {}
    const prep = m.schema.prep_state?.fields ?? {}
    expect(shipment.carrier_backend).toBe("string?")
    expect(shipment.carrier_order_id).toBe("string?")
    expect(shipment.carrier_shipment_ref).toBe("string?")
    expect(prep.selected_backend).toBe("string?")
  })
})

describe("DHL registered beside Boxtal (T16, A9)", () => {
  function ctxOf(boxtal: boolean, dhl: boolean) {
    return {
      fetch: noFetch,
      connections: {
        boxtal: {
          getSettings: async () =>
            boxtal ? { values: { environment: "sandbox" }, missing: [] as string[] } : null,
        },
        dhl_express: {
          getSettings: async () =>
            dhl
              ? { values: { environment: "test", accountNumber: "123456789" }, missing: [] }
              : null,
        },
      },
    }
  }
  const ids = async (boxtal: boolean, dhl: boolean) => {
    const r = await backendsFor(ctxOf(boxtal, dhl))
    return r.ok ? r.value.map((b) => b.id) : r.error.code
  }

  it("DHL not connected: Boxtal only", async () => {
    expect(await ids(true, false)).toEqual(["boxtal"])
  })

  it("both connected: both, Boxtal first", async () => {
    expect(await ids(true, true)).toEqual(["boxtal", "dhl_express"])
  })

  it("Boxtal not connected, DHL connected: DHL only, no 'connect Boxtal' envelope", async () => {
    expect(await ids(false, true)).toEqual(["dhl_express"])
  })

  it("neither connected: still today's Boxtal envelope", async () => {
    const r = await backendsFor(ctxOf(false, false))
    expect(r.ok ? null : r.error.code).toBe("boxtal_not_connected")
  })

  it("a DHL row resolves to the DHL backend", () => {
    const b = backendOf({ carrier_backend: "dhl_express" })
    expect(b.ok ? b.value.id : null).toBe("dhl_express")
  })
})
