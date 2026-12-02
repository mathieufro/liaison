// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Billed work never goes silently unbilled: a billing draft whose issue card ran out with no
// decision is offered again; one a person turned down is left alone; a waiting card raised while
// the period was running is replaced once the period is over, with words that say so.

import { describe, expect, test } from "bun:test"
import { cardIsStale, unbilledDraftsSweep } from "./unbilled-drafts-sweep"

type Row = Record<string, unknown>

const PROJECT = "11111111-1111-4111-8111-111111111111"

function draft(id: string, extra: Row = {}): Row {
  return {
    id,
    type: "invoice",
    status: "draft",
    billing_project_id: PROJECT,
    counterparty_name: "Client Co",
    currency: "EUR",
    subtotal_minor: "100000",
    grand_total_minor: "120000",
    service_period_start: "2026-03-01",
    service_period_end: "2026-03-31",
    latest_issue_on: "2026-03-31",
    external_refs: {},
    issuer_profile_id: null,
    ...extra,
  }
}

function harness(today: string, docs: Row[], cards: Array<Row & { target_id: string }>) {
  const raised: Row[] = []
  const withdrawn: string[] = []
  const ctx = {
    db: {
      // Like the kernel's: at most 1000 rows a call, paged with offset, in the asked order.
      findMany: async (
        _t: string,
        q: { where?: Row; limit?: number; offset?: number; orderBy?: Row },
      ) => {
        const hits = docs.filter((d) =>
          Object.entries(q.where ?? {}).every(([k, v]) => (d as Row)[k] === v),
        )
        if (q.orderBy?.id === "asc") hits.sort((a, b) => String(a.id).localeCompare(String(b.id)))
        const limit = Math.min(q.limit ?? 1000, 1000)
        const offset = q.offset ?? 0
        return hits.slice(offset, offset + limit)
      },
      findOne: async (_t: string, id: string) => docs.find((d) => d.id === id) ?? null,
    },
    time: { civil: async () => ({ date: today }) },
    approvals: {
      // Only the records asked about, as the kernel answers.
      latestFor: async (_key: string, ids: string[]) =>
        JSON.stringify(cards.filter((c) => ids.includes(c.target_id))),
      withdraw: async (id: string) => {
        const c = cards.find((x) => x.id === id)
        if (!c || c.status !== "pending") return { ok: false, code: "not_pending" }
        c.status = "cancelled"
        withdrawn.push(id)
        return { ok: true, approval_id: id }
      },
    },
    requestApproval: async (input: Row) => {
      raised.push(input)
      return { approval_id: `new-${raised.length}` }
    },
  }
  return { ctx, raised, withdrawn }
}

describe("unbilled drafts sweep", () => {
  test("past a thousand drafts, every expired card is still offered again", async () => {
    const docs = Array.from({ length: 2500 }, (_, i) => draft(`d${String(i).padStart(5, "0")}`))
    const cards = ["d00003", "d01400", "d02499"].map((id) => ({
      id: `a-${id}`,
      target_id: id,
      status: "expired",
      created_at: "2026-03-20T09:00:00Z",
    }))
    const h = harness("2026-04-25", docs, cards)
    expect(await unbilledDraftsSweep(h.ctx as never)).toEqual({ reoffered: 3, refreshed: 0 })
    expect(
      h.raised.map((r) => (r as { current_payload: Row }).current_payload.draft_id).sort(),
    ).toEqual(["d00003", "d01400", "d02499"])
  })

  test("a draft whose card ran out is offered again, once per lapse, with today's words", async () => {
    const cards = [
      { id: "a1", target_id: "d1", status: "expired", created_at: "2026-03-20T09:00:00Z" },
    ]
    const h = harness("2026-04-25", [draft("d1")], cards)
    expect(await unbilledDraftsSweep(h.ctx as never)).toEqual({ reoffered: 1, refreshed: 0 })
    expect(h.raised).toHaveLength(1)
    const card = h.raised[0] as { tool_name: string; current_payload: Row; summary_detail: Row }
    expect(card.tool_name).toBe("invoicing:invoice_issue")
    expect(card.current_payload.draft_id).toBe("d1")
    const lines = (card.summary_detail.lines as string[]).join("\n")
    expect(lines).toContain("Offered again")
    expect(lines).toContain("Late: the latest issue date was 2026-03-31")
    expect(lines).not.toContain("The period is not over")
    // The next pass finds the new card waiting (the kernel's newest is pending now).
    cards[0] = {
      id: "new-1",
      target_id: "d1",
      status: "pending",
      created_at: "2026-04-25T10:00:00Z",
    }
    expect(await unbilledDraftsSweep(h.ctx as never)).toEqual({ reoffered: 0, refreshed: 0 })
  })

  test("a card a person turned down, a held draft and a never-carded draft are left alone", async () => {
    const cards = [
      { id: "a1", target_id: "d1", status: "denied", created_at: "2026-03-20T09:00:00Z" },
      { id: "a2", target_id: "d2", status: "expired", created_at: "2026-03-20T09:00:00Z" },
    ]
    const docs = [
      draft("d1"),
      draft("d2", { external_refs: { issue_held: true } }),
      draft("d3"),
      draft("d4", { billing_project_id: null }),
    ]
    const h = harness("2026-04-25", docs, cards)
    expect(await unbilledDraftsSweep(h.ctx as never)).toEqual({ reoffered: 0, refreshed: 0 })
    expect(h.raised).toHaveLength(0)
  })

  test("a waiting card raised while the period ran is replaced once the period is over", async () => {
    const cards = [
      { id: "a1", target_id: "d1", status: "pending", created_at: "2026-03-28T09:00:00Z" },
    ]
    const h = harness("2026-04-02", [draft("d1")], cards)
    expect(await unbilledDraftsSweep(h.ctx as never)).toEqual({ reoffered: 0, refreshed: 1 })
    expect(h.withdrawn).toEqual(["a1"])
    const lines = ((h.raised[0] as { summary_detail: Row }).summary_detail.lines as string[]).join(
      "\n",
    )
    expect(lines).not.toContain("The period is not over")
    expect(lines).toContain("Late: the latest issue date was 2026-03-31")
  })

  test("staleness: only a date that passed since the card was raised makes it stale", () => {
    const d = draft("d1")
    expect(cardIsStale("2026-03-28", d, "2026-03-30")).toBe(false)
    expect(cardIsStale("2026-03-28", d, "2026-04-01")).toBe(true)
    expect(cardIsStale("2026-04-01", d, "2026-04-20")).toBe(false)
  })
})
