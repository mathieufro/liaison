// SPDX-License-Identifier: FSL-1.1-ALv2
import { batch, createRoot, createSignal } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { openRecordOf, setOpenRecord, trackOpenRecord } from "~/modules/shell/open-record"
import { TabVisibilityProvider } from "~/modules/shell/TabVisibilityContext"
import { makeTabId, openTab, resetTabStore } from "~/modules/shell/tab-store"
import { currentViewForTurn } from "./thread-send"

vi.mock("~/framework/app-registry", async (importOriginal) => {
  const real = await importOriginal<typeof import("~/framework/app-registry")>()
  return {
    ...real,
    getTabType: (type: string) => ({ id: type, label: type, singleton: false }),
    patternToUrl: () => null,
  }
})

afterEach(() => resetTabStore())

describe("the view a turn is sent from", () => {
  it("a page with a record open in a pane names that record, not the page", () => {
    openTab({ type: "shipping:shipments", entityId: "shipping/shipments", label: "Shipments" })
    expect(currentViewForTurn()).toEqual({
      tabType: "shipping:shipments",
      entityId: "shipping/shipments",
    })
    const tabId = makeTabId("shipping:shipments", "shipping/shipments")
    setOpenRecord(tabId, { tabType: "shipping:shipment", entityId: "ship-1" })
    expect(currentViewForTurn()).toEqual({ tabType: "shipping:shipment", entityId: "ship-1" })
    setOpenRecord(tabId, null)
    expect(currentViewForTurn()?.tabType).toBe("shipping:shipments")
  })

  it("the open record of a tab in the background does not speak for the active one", () => {
    openTab({ type: "shipping:shipments", entityId: "shipping/shipments", label: "Shipments" })
    setOpenRecord(makeTabId("shipping:shipments", "shipping/shipments"), {
      tabType: "shipping:shipment",
      entityId: "ship-1",
    })
    openTab({ type: "invoicing:detail", entityId: "doc-1", label: "Invoice" })
    expect(currentViewForTurn()).toEqual({ tabType: "invoicing:detail", entityId: "doc-1" })
  })

  it("the generic detail tab names the record behind it, a Shopify id with slashes included", () => {
    openTab({ type: "detail", entityId: "shopify/order/gid://shopify/Order/12", label: "Order" })
    expect(currentViewForTurn()).toEqual({
      tabType: "shopify:order",
      entityId: "gid://shopify/Order/12",
    })
  })
})

describe("trackOpenRecord", () => {
  it("follows the page's signal, and stops with the page", () => {
    let dispose = () => {}
    createRoot((d) => {
      dispose = d
      const Page = () => {
        trackOpenRecord("shipping", "shipment", () => "ship-9")
        return null
      }
      return (
        <TabVisibilityProvider value={() => true} tabId="tab-1">
          <Page />
        </TabVisibilityProvider>
      )
    })
    expect(openRecordOf("tab-1")).toEqual({ tabType: "shipping:shipment", entityId: "ship-9" })
    dispose()
    expect(openRecordOf("tab-1")).toBeUndefined()
  })

  it("a page clears only the record it set, whichever effect runs first", () => {
    const [routine, setRoutine] = createSignal<string | null>("rt-1")
    const [skill, setSkill] = createSignal<string | null>(null)
    let dispose = () => {}
    createRoot((d) => {
      dispose = d
      const Page = () => {
        trackOpenRecord("kernel", "routine", routine)
        trackOpenRecord("kernel", "skill", skill)
        return null
      }
      return (
        <TabVisibilityProvider value={() => true} tabId="tab-2">
          <Page />
        </TabVisibilityProvider>
      )
    })
    expect(openRecordOf("tab-2")).toEqual({ tabType: "kernel:routine", entityId: "rt-1" })
    batch(() => {
      setSkill("sk-1")
      setRoutine(null)
    })
    expect(openRecordOf("tab-2")).toEqual({ tabType: "kernel:skill", entityId: "sk-1" })
    batch(() => {
      setSkill(null)
      setRoutine("rt-1")
    })
    expect(openRecordOf("tab-2")).toEqual({ tabType: "kernel:routine", entityId: "rt-1" })
    dispose()
    expect(openRecordOf("tab-2")).toBeUndefined()
  })

  it("outside a tab it does nothing", () => {
    createRoot((dispose) => {
      trackOpenRecord("shipping", "shipment", () => "ship-9")
      dispose()
    })
    expect(openRecordOf("tab-1")).toBeUndefined()
  })
})
