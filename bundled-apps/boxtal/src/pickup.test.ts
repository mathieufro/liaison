// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL pickup booked inline (S21, D8, DT-7, edges 9-11, A35): the first create of the
// sender's local day asks DHL for a pickup (`pickup.isRequested: true` with the close time), later
// ones link to that day's booking; `regular_daily` never asks. Only a live booking
// (`requesting`/`requested`) holds the day: a booking that ends without a dispatch number, an
// uncertain create, a refused winner with shipments linked, and a `requesting` row older than 15
// minutes all end `failed` with one attention event, and the next create that day asks again.
// Voiding the last linked shipment cancels the booking once.
import { afterEach, describe, expect, it } from "bun:test"
import { INVOICE, makeCtx } from "./backends/create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "./backends/dhl/index"
import {
  created,
  DHL_INPUT,
  detailsOf,
  dhlHarness,
  type HarnessOptions,
  shipmentRow,
} from "./backends/dhl-create-test-kit"
import { BackendsTestAccess } from "./backends/index"
import type { HostFetch } from "./backends/types"
import { PICKUP_ENTITY, releasePickupFor } from "./pickup"
import { CreateBudgetTestAccess, createShipment } from "./shipment"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
  CreateBudgetTestAccess.reset()
})

// Wednesday 16 Dec 2026, 10:00 in Paris: a same-day pickup.
const NOW = Date.UTC(2026, 11, 16, 9, 0, 0)
const DAY = "2026-12-16"
const DCN = "PRG201220123456"

/** The DHL harness, with a second invoice (`doc-2`) for a second create the same day. */
function harness(opts: HarnessOptions = {}) {
  BackendsTestAccess.set([dhlBackend])
  DhlBackendTestAccess.setNow(() => NOW)
  const h = dhlHarness(opts)
  const executeTool = h.ctx.executeTool
  h.ctx.executeTool = async (target, args) => {
    const second =
      target === "invoicing:documents_get" &&
      typeof args === "object" &&
      args !== null &&
      "id" in args &&
      args.id === "doc-2"
    return second
      ? { status: "completed", result: { ...INVOICE, id: "doc-2" } }
      : executeTool(target, args)
  }
  return h
}

function pickupOf(raw: string | undefined): unknown {
  const body: unknown = JSON.parse(raw ?? "{}")
  return typeof body === "object" && body !== null && "pickup" in body ? body.pickup : undefined
}

function pickups(h: ReturnType<typeof dhlHarness>): Array<Record<string, unknown>> {
  return h.db.__all(PICKUP_ENTITY)
}

function pickupEvents(h: ReturnType<typeof dhlHarness>) {
  return h.events.filter((e) => e.entity === "pickup" && e.action === "failed")
}

const SECOND = { ...DHL_INPUT, draft_id: "doc-2" }

describe("the day's first DHL create books the pickup (S21)", () => {
  it("first create asks with the close time; the second the same day links (discriminator)", async () => {
    const h = harness({ shipments: [created({ dispatchConfirmationNumber: DCN }), created()] })
    const first = await createShipment(h.ctx, DHL_INPUT)
    expect(first.error ?? null).toBeNull()
    expect(pickupOf(h.calls.shipments[0]?.body)).toEqual({ isRequested: true, closeTime: "18:00" })
    const [row] = pickups(h)
    expect(row).toMatchObject({
      backend: "dhl_express",
      pickup_date: DAY,
      status: "requested",
      dispatch_confirmation_number: DCN,
      close_time: "18:00",
    })
    const firstId = String(shipmentRow(h.db)?.id)
    expect(detailsOf(shipmentRow(h.db)).pickup_id).toBe(row?.id)

    const second = await createShipment(h.ctx, SECOND)
    expect(second.error ?? null).toBeNull()
    expect(pickupOf(h.calls.shipments[1]?.body)).toEqual({ isRequested: false })
    expect(pickups(h)).toHaveLength(1)
    const ids = pickups(h)[0]?.shipment_ids
    expect(Array.isArray(ids) ? ids : []).toHaveLength(2)
    expect(Array.isArray(ids) ? ids : []).toContain(firstId)
    expect(pickupEvents(h)).toHaveLength(0)
  })

  it("the close time and location settings reach the body", async () => {
    const h = harness({ shipments: [created({ dispatchConfirmationNumber: DCN })] })
    h.db.__seed("app_config", [
      { id: "c-close", key: "dhl_pickup_close_time", value: "16:30" },
      { id: "c-loc", key: "dhl_pickup_location", value: "Loading dock" },
    ])
    await createShipment(h.ctx, DHL_INPUT)
    expect(pickupOf(h.calls.shipments[0]?.body)).toEqual({
      isRequested: true,
      closeTime: "16:30",
      location: "Loading dock",
    })
  })

  it("regular_daily never asks and keeps no pickup row", async () => {
    const h = harness({ shipments: [created(), created()] })
    h.db.__seed("app_config", [{ id: "c-mode", key: "dhl_pickup_mode", value: "regular_daily" }])
    await createShipment(h.ctx, DHL_INPUT)
    await createShipment(h.ctx, SECOND)
    expect(pickupOf(h.calls.shipments[0]?.body)).toEqual({ isRequested: false })
    expect(pickupOf(h.calls.shipments[1]?.body)).toEqual({ isRequested: false })
    expect(pickups(h)).toHaveLength(0)
    expect(detailsOf(shipmentRow(h.db)).pickup_id).toBeNull()
  })
})

describe("a booking that does not hold (A35, edge 11)", () => {
  it("asked but no dispatch number: the row is failed, one event, no second create", async () => {
    const h = harness({ shipments: [created()] })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error ?? null).toBeNull()
    expect(h.calls.shipments).toHaveLength(1)
    expect(pickups(h)[0]?.status).toBe("failed")
    const events = pickupEvents(h)
    expect(events).toHaveLength(1)
    expect(String(events[0]?.data?.message)).toContain(`Book the DHL Express pickup for ${DAY}`)
    expect(events[0]?.data?.resolved).toBe(false)
  })

  it("an uncertain create: failed + event, and the next create that day asks again (M6)", async () => {
    const h = harness({
      shipments: [
        { throws: new Error("socket hang up") },
        created({ dispatchConfirmationNumber: DCN }),
      ],
    })
    const first = await createShipment(h.ctx, DHL_INPUT)
    expect(first.error?.code).toBe("create_uncertain")
    expect(pickups(h)[0]?.status).toBe("failed")
    const events = pickupEvents(h)
    expect(events).toHaveLength(1)
    expect(String(events[0]?.data?.message)).toContain("check MyDHL+")
    await createShipment(h.ctx, SECOND)
    expect(pickupOf(h.calls.shipments[1]?.body)).toEqual({ isRequested: true, closeTime: "18:00" })
    expect(
      pickups(h)
        .map((r) => r.status)
        .sort(),
    ).toEqual(["failed", "requested"])
  })

  it("the winner refused with nobody linked: the row is deleted, no event", async () => {
    const h = harness({
      shipments: [
        { status: 400, body: JSON.stringify({ status: 400, detail: "998: bad weight" }) },
      ],
    })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeDefined()
    expect(pickups(h)).toHaveLength(0)
    expect(pickupEvents(h)).toHaveLength(0)
  })

  it("the winner refused with a loser linked: failed (kept), event, the next create asks", async () => {
    let linked = false
    const h = harness({
      shipments: [
        { status: 400, body: JSON.stringify({ status: 400, detail: "998: bad weight" }) },
        created({ dispatchConfirmationNumber: DCN }),
      ],
    })
    // A concurrent create links to the requesting row while the winner's POST is in flight.
    const fetch = h.ctx.fetch
    h.ctx.fetch = async (url, o) => {
      if (!linked && url.includes("/shipments") && o?.method === "POST") {
        linked = true
        const row = pickups(h)[0]
        await h.db.update(PICKUP_ENTITY, String(row?.id), {
          shipment_ids: [...(Array.isArray(row?.shipment_ids) ? row.shipment_ids : []), "loser"],
        })
      }
      return fetch(url, o)
    }
    await createShipment(h.ctx, DHL_INPUT)
    expect(pickups(h)).toHaveLength(1)
    expect(pickups(h)[0]?.status).toBe("failed")
    expect(pickups(h)[0]?.shipment_ids).toEqual(["loser"])
    expect(pickupEvents(h)).toHaveLength(1)
    await createShipment(h.ctx, SECOND)
    expect(pickupOf(h.calls.shipments[1]?.body)).toEqual({ isRequested: true, closeTime: "18:00" })
  })

  it("a requesting row 16 minutes old is settled failed, and this create asks", async () => {
    const h = harness({ shipments: [created({ dispatchConfirmationNumber: DCN })] })
    h.db.__seed(PICKUP_ENTITY, [
      {
        id: "p-stale",
        backend: "dhl_express",
        pickup_date: DAY,
        status: "requesting",
        shipment_ids: ["killed"],
        close_time: "18:00",
        created_at: new Date(Date.now() - 16 * 60_000).toISOString(),
      },
    ])
    await createShipment(h.ctx, DHL_INPUT)
    expect(pickupOf(h.calls.shipments[0]?.body)).toEqual({ isRequested: true, closeTime: "18:00" })
    const stale = pickups(h).find((r) => r.id === "p-stale")
    expect(stale?.status).toBe("failed")
    expect(pickupEvents(h)).toHaveLength(1)
    expect(pickups(h).filter((r) => r.status === "requested")).toHaveLength(1)
  })

  it("a requesting row 5 minutes old holds the day: this create links", async () => {
    const h = harness({ shipments: [created()] })
    h.db.__seed(PICKUP_ENTITY, [
      {
        id: "p-young",
        backend: "dhl_express",
        pickup_date: DAY,
        status: "requesting",
        shipment_ids: ["inflight"],
        close_time: "18:00",
        created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    ])
    await createShipment(h.ctx, DHL_INPUT)
    expect(pickupOf(h.calls.shipments[0]?.body)).toEqual({ isRequested: false })
    expect(pickups(h)).toHaveLength(1)
    expect(pickups(h)[0]?.shipment_ids).toEqual(["inflight", String(shipmentRow(h.db)?.id)])
    expect(pickupEvents(h)).toHaveLength(0)
  })

  it("a concurrent insert conflict: this create sends false and links to the winner", async () => {
    const h = harness({ shipments: [created()] })
    const insertNow = h.db.insertNow.bind(h.db)
    h.db.insertNow = async (entity, data) => {
      if (entity === PICKUP_ENTITY) {
        // The other create committed its row first; the unique index refuses ours.
        h.db.__seed(PICKUP_ENTITY, [
          {
            id: "p-winner",
            backend: "dhl_express",
            pickup_date: DAY,
            status: "requesting",
            shipment_ids: ["winner"],
            close_time: "18:00",
          },
        ])
        throw new Error(
          'pg: duplicate key value violates unique constraint "carrier_pickup_backend_pickup_date_key" (23505)',
        )
      }
      return insertNow(entity, data)
    }
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error ?? null).toBeNull()
    expect(pickupOf(h.calls.shipments[0]?.body)).toEqual({ isRequested: false })
    expect(pickups(h)).toHaveLength(1)
    expect(pickups(h)[0]?.shipment_ids).toEqual(["winner", String(shipmentRow(h.db)?.id)])
    expect(detailsOf(shipmentRow(h.db)).pickup_id).toBe("p-winner")
  })
})

describe("voiding releases the pickup (edge 10)", () => {
  function voidCtx() {
    BackendsTestAccess.set([dhlBackend])
    DhlBackendTestAccess.setNow(() => NOW)
    const deletes: string[] = []
    const fetch: HostFetch = async (url, o) => {
      if (o?.method === "DELETE") deletes.push(url)
      return { status: 200, headers: {}, body: "" }
    }
    const { ctx, db } = makeCtx({ fetch })
    db.__seed(PICKUP_ENTITY, [
      {
        id: "p1",
        backend: "dhl_express",
        pickup_date: DAY,
        status: "requested",
        dispatch_confirmation_number: DCN,
        shipment_ids: ["s1", "s2"],
        close_time: "18:00",
      },
    ])
    ctx.connections = {
      dhl_express: {
        getSettings: async () => ({
          values: { environment: "test", accountNumber: "123456789" },
          missing: [] as string[],
        }),
      },
    }
    return { ctx, db, deletes }
  }

  it("void one of two: no DELETE, the other stays linked", async () => {
    const v = voidCtx()
    const out = await releasePickupFor(v.ctx, "p1", "s1", "Fabrikam SAS")
    expect(out).toEqual({ cancelled: false })
    expect(v.deletes).toHaveLength(0)
    expect(v.db.__all(PICKUP_ENTITY)[0]).toMatchObject({
      status: "requested",
      shipment_ids: ["s2"],
    })
  })

  it("void both: exactly one DELETE with the requestor and reason, row cancelled", async () => {
    const v = voidCtx()
    await releasePickupFor(v.ctx, "p1", "s1", "Fabrikam SAS")
    const out = await releasePickupFor(v.ctx, "p1", "s2", "Fabrikam SAS")
    expect(out).toEqual({ cancelled: true })
    expect(v.deletes).toHaveLength(1)
    expect(v.deletes[0]).toContain(`/pickups/${DCN}?`)
    expect(v.deletes[0]).toContain("requestorName=Fabrikam%20SAS")
    expect(v.deletes[0]).toContain("reason=not%20needed")
    expect(v.db.__all(PICKUP_ENTITY)[0]?.status).toBe("cancelled")
    // A repeated release changes nothing.
    await releasePickupFor(v.ctx, "p1", "s2", "Fabrikam SAS")
    expect(v.deletes).toHaveLength(1)
  })

  it("the cancel fails: logged, the row stays requested", async () => {
    const v = voidCtx()
    v.ctx.fetch = async () => ({ status: 500, headers: {}, body: "{}" })
    await releasePickupFor(v.ctx, "p1", "s1", "Fabrikam SAS")
    const out = await releasePickupFor(v.ctx, "p1", "s2", "Fabrikam SAS")
    expect(out).toEqual({ cancelled: false })
    expect(v.db.__all(PICKUP_ENTITY)[0]?.status).toBe("requested")
  })
})
