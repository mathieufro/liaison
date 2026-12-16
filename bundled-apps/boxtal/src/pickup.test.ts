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
import { liveShipmentIds, PICKUP_ENTITY, planPickup, releasePickupFor } from "./pickup"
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

/** The shipments still on a pickup row (linked, not released). */
function liveOf(row: Record<string, unknown> | undefined): string[] {
  const ids = (k: string) => (Array.isArray(row?.[k]) ? row[k].map(String) : [])
  return liveShipmentIds({ shipment_ids: ids("shipment_ids"), released_ids: ids("released_ids") })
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
    expect(liveOf(pickups(h)[0])).toEqual(["loser"])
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
    expect(v.db.__all(PICKUP_ENTITY)[0]?.status).toBe("requested")
    expect(liveOf(v.db.__all(PICKUP_ENTITY)[0])).toEqual(["s2"])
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

/** The status a batch op writes, when it writes one. */
function movedTo(op: unknown): unknown {
  if (typeof op !== "object" || op === null || !("data" in op)) return undefined
  const data = op.data
  return typeof data === "object" && data !== null && "status" in data ? data.status : undefined
}

/** Run `hook` once, just before (or after) the first batch whose op 0 moves a pickup to `status`. */
function onPickupMove(
  db: ReturnType<typeof dhlHarness>["db"],
  status: string,
  hook: () => Promise<void>,
  when: "before" | "after" = "before",
) {
  const batch = db.batch.bind(db)
  let done = false
  db.batch = async (spec) => {
    const op = spec.ops[0]
    const moves =
      !done &&
      op !== undefined &&
      "updateMany" in op &&
      op.updateMany === PICKUP_ENTITY &&
      movedTo(op) === status
    if (moves && when === "before") {
      done = true
      await hook()
    }
    const out = await batch(spec)
    if (moves && when === "after") {
      done = true
      await hook()
    }
    return out
  }
}

describe("B3 M1: the dispatch number survives a run killed before the pickup settles", () => {
  it("settle lost, 16 minutes later: settled requested from the shipment, the next create links", async () => {
    const h = harness({
      shipments: [created({ dispatchConfirmationNumber: DCN }), created()],
    })
    // The run dies at the pickup settle: the row stays `requesting`.
    const batch = h.db.batch.bind(h.db)
    let killed = false
    h.db.batch = async (spec) => {
      const op = spec.ops[0]
      if (
        !killed &&
        op !== undefined &&
        "updateMany" in op &&
        op.updateMany === PICKUP_ENTITY &&
        movedTo(op) === "requested"
      ) {
        killed = true
        throw new Error("run killed")
      }
      return batch(spec)
    }
    await createShipment(h.ctx, DHL_INPUT)
    expect(killed).toBe(true)
    const [row] = pickups(h)
    expect(row?.status).toBe("requesting")
    expect(detailsOf(shipmentRow(h.db)).pickup_dcn).toBe(DCN)
    // 16 minutes later.
    await h.db.update(PICKUP_ENTITY, String(row?.id), {
      created_at: new Date(Date.now() - 16 * 60_000).toISOString(),
    })
    await createShipment(h.ctx, SECOND)
    expect(pickupOf(h.calls.shipments[1]?.body)).toEqual({ isRequested: false })
    expect(pickups(h)).toHaveLength(1)
    expect(pickups(h)[0]).toMatchObject({ status: "requested", dispatch_confirmation_number: DCN })
    expect(pickupEvents(h)).toHaveLength(0)
  })
})

describe("B3 M2: concurrent links and voids never lose a shipment or a needed pickup", () => {
  it("a loser links just before the refused winner leaves the day: kept failed, one event", async () => {
    const h = harness({
      shipments: [
        { status: 400, body: JSON.stringify({ status: 400, detail: "998: bad weight" }) },
      ],
    })
    onPickupMove(h.db, "cancelled", async () => {
      const row = pickups(h)[0]
      await h.db.batch({
        ops: [{ update: PICKUP_ENTITY, id: String(row?.id), append: { shipment_ids: ["loser"] } }],
      })
    })
    await createShipment(h.ctx, DHL_INPUT)
    expect(pickups(h)).toHaveLength(1)
    expect(pickups(h)[0]?.status).toBe("failed")
    expect(liveOf(pickups(h)[0])).toEqual(["loser"])
    expect(pickupEvents(h)).toHaveLength(1)
  })

  it("a loser planning after the refused winner left the day books its own pickup", async () => {
    const h = harness({
      shipments: [
        { status: 400, body: JSON.stringify({ status: 400, detail: "998: bad weight" }) },
      ],
    })
    const loser: { plan: boolean | null } = { plan: null }
    onPickupMove(
      h.db,
      "cancelled",
      async () => {
        const slot = await planPickup(h.ctx, dhlBackend, {
          senderCountry: "FR",
          cutoff: null,
          shipmentId: "loser",
          portal: "MyDHL+",
          nowMs: Date.now(),
        })
        loser.plan = slot.plan.requested
      },
      "after",
    )
    await createShipment(h.ctx, DHL_INPUT)
    expect(loser.plan).toBe(true)
    const rows = pickups(h)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: "requesting", shipment_ids: ["loser"] })
  })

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
        shipment_ids: ["s1"],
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

  it("a create links just before the last void leaves `requested`: no DELETE, the booking kept", async () => {
    const v = voidCtx()
    onPickupMove(v.db, "cancelling", async () => {
      await v.db.batch({
        ops: [{ update: PICKUP_ENTITY, id: "p1", append: { shipment_ids: ["s3"] } }],
      })
    })
    const out = await releasePickupFor(v.ctx, "p1", "s1", "Fabrikam SAS")
    expect(out).toEqual({ cancelled: false })
    expect(v.deletes).toHaveLength(0)
    expect(v.db.__all(PICKUP_ENTITY)[0]?.status).toBe("requested")
    expect(liveOf(v.db.__all(PICKUP_ENTITY)[0])).toEqual(["s3"])
  })

  it("a create that read the booking live links after the last void cancelled it: refused, it books its own", async () => {
    const v = voidCtx()
    const batch = v.db.batch.bind(v.db)
    let voided = false
    v.db.batch = async (spec) => {
      const appendsS3 = spec.ops.some(
        (op) => "append" in op && JSON.stringify(op.append).includes("s3"),
      )
      if (appendsS3 && !voided) {
        voided = true
        // The void of the last shipment runs to the end between the read and the link.
        await releasePickupFor(v.ctx, "p1", "s1", "Fabrikam SAS")
      }
      return batch(spec)
    }
    const slot = await planPickup(v.ctx, dhlBackend, {
      senderCountry: "FR",
      cutoff: null,
      shipmentId: "s3",
      portal: "MyDHL+",
      nowMs: Date.now(),
    })
    expect(voided).toBe(true)
    expect(v.deletes).toHaveLength(1)
    expect(slot.rowId).not.toBe("p1")
    expect(slot.plan.requested).toBe(true)
    expect(liveOf(v.db.__all(PICKUP_ENTITY).find((r) => r.id === "p1"))).toEqual([])
  })

  it("a create linking while the booking is cancelled plans again (its link is refused)", async () => {
    const v = voidCtx()
    const seen: { linkedTo: string | null; asked: boolean | null } = {
      linkedTo: "unset",
      asked: null,
    }
    onPickupMove(
      v.db,
      "cancelling",
      async () => {
        const slot = await planPickup(v.ctx, dhlBackend, {
          senderCountry: "FR",
          cutoff: null,
          shipmentId: "s3",
          portal: "MyDHL+",
          nowMs: Date.now(),
        })
        seen.linkedTo = slot.rowId
        seen.asked = slot.plan.requested
      },
      "after",
    )
    const out = await releasePickupFor(v.ctx, "p1", "s1", "Fabrikam SAS")
    expect(out).toEqual({ cancelled: true })
    expect(v.deletes).toHaveLength(1)
    expect(seen.linkedTo).not.toBe("p1")
    expect(seen.asked).toBe(true)
    expect(liveOf(v.db.__all(PICKUP_ENTITY).find((r) => r.id === "p1"))).toEqual([])
  })

  it("P4 L3: a link to a cancelled booking is refused when a successor is live the same day", async () => {
    // The create read p1 live; before its link, p1 was cancelled and a successor booking (another
    // dispatch number) became the day's `requested` row. The guard names p1's dispatch number, so
    // the link is refused and the create links to the successor instead of the dead booking.
    const v = voidCtx()
    const batch = v.db.batch.bind(v.db)
    let moved = false
    v.db.batch = async (spec) => {
      const appendsToP1 = spec.ops.some(
        (op) =>
          "append" in op &&
          "id" in op &&
          op.id === "p1" &&
          JSON.stringify(op.append).includes("s3"),
      )
      if (appendsToP1 && !moved) {
        moved = true
        await v.db.update(PICKUP_ENTITY, "p1", { status: "cancelled" })
        await v.db.insert(PICKUP_ENTITY, {
          id: "p2",
          backend: "dhl_express",
          pickup_date: DAY,
          status: "requested",
          dispatch_confirmation_number: "PRG201220999999",
          shipment_ids: ["s9"],
          released_ids: [],
          close_time: "18:00",
        })
      }
      return batch(spec)
    }
    const slot = await planPickup(v.ctx, dhlBackend, {
      senderCountry: "FR",
      cutoff: null,
      shipmentId: "s3",
      portal: "MyDHL+",
      nowMs: Date.now(),
    })
    expect(moved).toBe(true)
    expect(slot.rowId).toBe("p2")
    expect(slot.plan.requested).toBe(false)
    const rows = v.db.__all(PICKUP_ENTITY)
    expect(liveOf(rows.find((r) => r.id === "p1"))).toEqual(["s1"])
    expect(liveOf(rows.find((r) => r.id === "p2"))).toEqual(["s9", "s3"])
  })
})
