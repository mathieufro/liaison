// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Edge 5 on the prep worklist: prep_list names the sellers a cached offer names that cannot buy
// now, so the grid turns Ship off with the reason. A Boxtal-only worklist (no offer names a
// seller, A55) reads nothing for it.
import { afterEach, describe, expect, it } from "bun:test"
import { fakeBackend, makeCtx, OUTCOME } from "../backends/create-test-kit"
import { BackendsTestAccess } from "../backends/index"
import { PrepTestAccess } from "../prep"

afterEach(() => BackendsTestAccess.reset())

const row = (...backends: Array<string | undefined>) => ({
  quote: {
    cheapest: null,
    alternates: [],
    offers: backends.map((backend, i) => ({
      carrier: "C",
      service: "S",
      offer_code: `O${i}`,
      price_ht_minor: 100,
      price_ttc_minor: 120,
      currency: "EUR",
      delivery_date: null,
      eta_business_days: null,
      is_pickup_point: false,
      ...(backend ? { backend } : {}),
    })),
    selected_offer_code: null,
    selected: null,
    quoted_at: null,
    stale: false,
  },
})

const notReady = {
  ready: async () => ({ ok: false as const, error: { code: "not_connected", message: "no" } }),
}

describe("prep_list unready_backends", () => {
  it("DHL offers cached, DHL disconnected -> dhl_express not_connected", async () => {
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME]),
      fakeBackend("dhl_express", [], [], notReady),
    ])
    const { ctx } = makeCtx()
    expect(await PrepTestAccess.unreadyBackendsOf(ctx, [row("boxtal", "dhl_express")])).toEqual([
      { backend: "dhl_express", reason: "not_connected" },
    ])
  })

  it("both ready, DHL off in backends_enabled -> turned_off", async () => {
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME]),
      fakeBackend("dhl_express", [OUTCOME]),
    ])
    const { ctx, db } = makeCtx()
    db.__seed("app_config", [{ id: "cfg-be", key: "backends_enabled", value: ["boxtal"] }])
    expect(await PrepTestAccess.unreadyBackendsOf(ctx, [row("dhl_express")])).toEqual([
      { backend: "dhl_express", reason: "turned_off" },
    ])
  })

  it("every named seller ready -> none", async () => {
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME]),
      fakeBackend("dhl_express", [OUTCOME]),
    ])
    const { ctx } = makeCtx()
    expect(await PrepTestAccess.unreadyBackendsOf(ctx, [row("boxtal", "dhl_express")])).toEqual([])
  })

  it("Boxtal-only rows (no seller named) -> no readiness read at all", async () => {
    let readyCalls = 0
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME], [], {
        ready: async () => {
          readyCalls++
          return { ok: true, value: undefined }
        },
      }),
    ])
    const { ctx } = makeCtx()
    expect(await PrepTestAccess.unreadyBackendsOf(ctx, [row(undefined, undefined)])).toEqual([])
    expect(readyCalls).toBe(0)
  })
})
