// SPDX-License-Identifier: FSL-1.1-ALv2
// Home holds still under the pointer (home-hold.ts): what moves or arrives waits for the pointer
// to leave; what is gone leaves at once.
import type { AttentionItem } from "@liaison/shared"
import { createStore, reconcile } from "solid-js/store"
import { afterEach, describe, expect, it, vi } from "vitest"

const live = vi.hoisted(() => ({ set: null as null | ((items: AttentionItem[]) => void) }))

vi.mock("~/modules/shell/attention-store", () => {
  const [state, setState] = createStore<{ items: AttentionItem[] }>({ items: [] })
  live.set = (items) => setState("items", reconcile(items, { key: "id" }))
  return {
    attentionStore: {
      get items() {
        return state.items
      },
    },
  }
})

import { holdHomeItems, homeItems, releaseHomeItems } from "~/modules/shell/home-hold"

const item = (id: string, summary: string, assignedTo?: string): AttentionItem =>
  ({
    id,
    app: "tickets",
    entity: "ticket",
    entityId: id,
    kind: "awaiting_agent",
    summary,
    urgency: 40,
    occurredAt: "2026-12-01T09:00:00.000Z",
    ...(assignedTo ? { metadata: { assignedTo } } : {}),
  }) as AttentionItem

afterEach(() => releaseHomeItems())

describe("Home's list under the pointer", () => {
  it("keeps rows, their order and their content while held, and shows the live feed on leave", () => {
    live.set?.([item("t-1", "Ticket 215"), item("k-1", "Knowledge page")])
    holdHomeItems()
    // The ticket is assigned to the viewer (it would move to Needs you) and a new row arrives.
    live.set?.([
      item("n-1", "New"),
      item("t-1", "Ticket 215", "u-me"),
      item("k-1", "Knowledge page"),
    ])
    expect(homeItems().map((i) => i.id)).toEqual(["t-1", "k-1"])
    expect(homeItems()[0]?.metadata).toBeUndefined()
    releaseHomeItems()
    expect(homeItems().map((i) => i.id)).toEqual(["n-1", "t-1", "k-1"])
    expect(homeItems()[1]?.metadata?.assignedTo).toBe("u-me")
  })

  it("a row that is gone leaves at once, even while held", () => {
    live.set?.([item("t-1", "Ticket 215"), item("k-1", "Knowledge page")])
    holdHomeItems()
    live.set?.([item("k-1", "Knowledge page")])
    expect(homeItems().map((i) => i.id)).toEqual(["k-1"])
  })
})
