// SPDX-License-Identifier: FSL-1.1-ALv2
import type { AttentionItem } from "@liaison/shared"
import { describe, expect, it, vi } from "vitest"

vi.mock("~/modules/auth/auth-store", () => ({
  onAuthCleared: () => () => {},
  hasScope: () => true,
  userFromToken: () => ({ userId: "u-1", name: "Tester" }),
}))

import type { ApiClient } from "~/lib/api-client"
import {
  DecisionQueueTestAccess,
  queueDecision,
  undoDecision,
} from "~/modules/approvals/decision-queue"
import {
  homeActionItems,
  homeApprovalItems,
  isQueueVolumeItem,
} from "~/modules/shell/home-action-count"

const approval = (id: string, metadata?: Record<string, unknown>): AttentionItem => ({
  id: `kernel:approval_pending:${id}`,
  app: "kernel",
  entity: "approval_request",
  entityId: id,
  kind: "approval_pending",
  summary: "Refund",
  urgency: 60,
  occurredAt: "2026-11-07T09:00:00.000Z",
  action: { type: "decide_approval", approvalId: id },
  ...(metadata ? { metadata } : {}),
})
const viewer = { userId: "u-1", canGrantAccess: true }

describe("Home's count and rows for someone else", () => {
  it("home-action-count does not count an others row", () => {
    const items = [
      approval("mine", { placement: "mine" }),
      approval("stand", { placement: "standing_in" }),
      approval("other", { placement: "others", peerSelfApprovable: true }),
    ]
    const counted = homeActionItems(items, false, viewer).map((i) => i.entityId)
    expect(counted).toEqual(["mine", "stand"])
    expect(homeApprovalItems(items, false, viewer)).toHaveLength(2)
  })

  it("an old feed with no placement reads mine", () => {
    const items = [approval("legacy", { peerSelfApprovable: true }), approval("bare")]
    expect(
      homeActionItems(items, false, viewer)
        .map((i) => i.entityId)
        .sort(),
    ).toEqual(["bare", "legacy"])
  })
})

describe("one card of a run decided", () => {
  // Walk 2026-12-01: approving the first of two cards one run staged hid the
  // second too, and Home said "Nothing needs you" for the whole Undo window.
  it("the run's other card stays on Home while the first waits out its Undo window", () => {
    DecisionQueueTestAccess.setUndoWindow(60_000)
    const run = () => ({ runGroup: { key: "run-1", count: 2, basis: "run" } })
    const items = [approval("first", run()), approval("second", run())]
    expect(homeActionItems(items, true, viewer).map((i) => i.entityId)).toEqual(["first"])
    const decided = queueDecision({} as ApiClient, "approval", "first", { decision: "approve" })
    decided.catch(() => {})
    try {
      expect(homeApprovalItems(items, true, viewer).map((i) => i.entityId)).toEqual(["second"])
      expect(homeActionItems(items, true, viewer).map((i) => i.entityId)).toEqual(["second"])
    } finally {
      undoDecision("approval", "first")
      DecisionQueueTestAccess.setUndoWindow(8_000)
    }
  })
})

describe("a ticket waiting for a reply is the viewer's when it waits on them", () => {
  const awaiting = (id: string, metadata: Record<string, unknown>): AttentionItem => ({
    id: `awaiting_agent:${id}`,
    app: "tickets",
    entity: "ticket",
    entityId: id,
    kind: "awaiting_agent",
    summary: "Waiting for a reply",
    urgency: 60,
    occurredAt: "2026-11-07T09:00:00.000Z",
    action: { type: "open_entity", tabType: "tickets:ticket", entityId: id },
    metadata,
  })

  it("assigned to the viewer: needs them", () => {
    expect(isQueueVolumeItem(awaiting("t1", { assignedTo: "u-1" }), viewer)).toBe(false)
  })

  it("unassigned, of a client the viewer manages: needs them", () => {
    const item = awaiting("t2", { assignedTo: null, accountManagerId: "u-1" })
    expect(isQueueVolumeItem(item, viewer)).toBe(false)
  })

  it("assigned to someone else, even of a client the viewer manages: queue volume", () => {
    const item = awaiting("t3", { assignedTo: "u-2", accountManagerId: "u-1" })
    expect(isQueueVolumeItem(item, viewer)).toBe(true)
  })

  it("passed on from a colleague the viewer stands in for: needs them", () => {
    const item = awaiting("t4", { assignedTo: null, accountManagerId: "u-2", forUserId: "u-2" })
    expect(isQueueVolumeItem(item, viewer)).toBe(false)
  })

  it("nobody's: queue volume", () => {
    expect(isQueueVolumeItem(awaiting("t5", { assignedTo: null }), viewer)).toBe(true)
  })
})
