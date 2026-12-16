// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL returns through create_shipment (S24, T15): a return priced by DHL is bought from DHL (not
// routed to Boxtal), shipped customer -> us on our account with `return` declared and no pickup
// booked; a return from abroad without Import Express is refused before anything is written or sent.
import { afterEach, describe, expect, it } from "bun:test"
import { CreateBudgetTestAccess, createShipment, createShipmentPreflight } from "../shipment"
import { RECIPIENT_ADDRESS } from "./create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "./dhl/index"
import { DHL_INPUT, dhlHarness, shipmentRow } from "./dhl-create-test-kit"
import { BackendsTestAccess } from "./index"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
  CreateBudgetTestAccess.reset()
})

const GENEVA = {
  ...RECIPIENT_ADDRESS,
  street: "Rue du Rhone 1",
  city: "Geneva",
  postalCode: "1204",
  countryIsoCode: "CH",
  state: undefined,
}

const NEW_YORK = {
  ...RECIPIENT_ADDRESS,
  street: "350 5th Ave",
  city: "New York",
  postalCode: "10118",
  countryIsoCode: "US",
  state: "NY",
}

const BERLIN = {
  ...RECIPIENT_ADDRESS,
  street: "Unter den Linden 1",
  city: "Berlin",
  postalCode: "10117",
  countryIsoCode: "DE",
  state: undefined,
}

function bodyOf(h: ReturnType<typeof dhlHarness>): unknown {
  const raw = h.calls.shipments[0]?.body
  if (!raw) throw new Error("no POST")
  return JSON.parse(raw)
}

function get(v: unknown, ...path: string[]): unknown {
  let cur = v
  for (const k of path) {
    if (typeof cur !== "object" || cur === null || !(k in cur)) return undefined
    cur = Object.entries(cur).find(([key]) => key === k)?.[1]
  }
  return cur
}

describe("a DHL return through create_shipment (S24)", () => {
  it("CH -> FR with Import Express on: one DHL POST, customer ships, `return`, no pickup", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness()
    h.db.__seed("app_config", [{ id: "cfg-ie", key: "dhl_import_express_enabled", value: true }])
    const res = await createShipment(h.ctx, {
      ...DHL_INPUT,
      recipient_address: GENEVA,
      is_return: true,
    })
    expect(res.error ?? null).toBeNull()
    expect(h.calls.shipments).toHaveLength(1)
    const body = bodyOf(h)
    expect(get(body, "customerDetails", "shipperDetails", "postalAddress", "countryCode")).toBe(
      "CH",
    )
    expect(get(body, "customerDetails", "receiverDetails", "postalAddress", "countryCode")).toBe(
      "FR",
    )
    expect(get(body, "accounts")).toEqual([{ typeCode: "shipper", number: "123456789" }])
    expect(get(body, "pickup")).toEqual({ isRequested: false })
    expect(get(body, "content", "exportDeclaration", "exportReasonType")).toBe("return")
    expect(JSON.stringify(body)).not.toContain("RET_COM_INVOICE_A4_01")
    expect(shipmentRow(h.db)).toMatchObject({ carrier_backend: "dhl_express", kind: "return" })
    expect(h.db.__all("carrier_pickup")).toHaveLength(0)
  })

  it("US -> FR with Import Express on: created, planned next business day 12:00 GMT+00:00 (P4 T12)", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness()
    h.db.__seed("app_config", [{ id: "cfg-ie", key: "dhl_import_express_enabled", value: true }])
    const res = await createShipment(h.ctx, {
      ...DHL_INPUT,
      recipient_address: NEW_YORK,
      is_return: true,
    })
    expect(res.error ?? null).toBeNull()
    expect(h.calls.shipments).toHaveLength(1)
    const body = bodyOf(h)
    expect(get(body, "customerDetails", "shipperDetails", "postalAddress", "countryCode")).toBe(
      "US",
    )
    expect(String(get(body, "plannedShippingDateAndTime"))).toMatch(
      /^\d{4}-\d{2}-\d{2}T12:00:00 GMT\+00:00$/,
    )
    expect(shipmentRow(h.db)).toMatchObject({ carrier_backend: "dhl_express", kind: "return" })
  })

  it("DE -> FR with Import Express off: refused before any row or POST", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness()
    const res = await createShipment(h.ctx, {
      ...DHL_INPUT,
      recipient_address: BERLIN,
      is_return: true,
    })
    expect(res.error?.code).toBe("dhl_return_needs_import_express")
    expect(h.calls.shipments).toHaveLength(0)
    expect(shipmentRow(h.db)).toBeUndefined()
  })

  it("the stage-time preflight refuses it too, so no approval is parked", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness()
    const res = await createShipmentPreflight(h.ctx, {
      ...DHL_INPUT,
      recipient_address: BERLIN,
      is_return: true,
    })
    expect("error" in res ? res.error.code : null).toBe("dhl_return_needs_import_express")
  })
})
