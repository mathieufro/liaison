// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { z } from "zod"
import {
  AGENT_STREAM_ACTIONS,
  AGENT_STREAM_SEQUENCED_ACTIONS,
  WS_CLOSE,
  WS_CONTRACT_SCHEMAS,
  wsClientFrameSchema,
  wsServerFrameIssues,
} from "./ws-frames"

const event = (action: string, data: Record<string, unknown>) =>
  JSON.stringify({
    type: "event",
    payload: { app: "kernel", entity: "agent_stream", action, entityId: "t1", orgId: "o1", data },
  })

const base = { threadId: "t1", agentId: "a1", turnId: "m1", askId: "m1", replyRootId: null }

describe("realtime frames", () => {
  it("accepts every frame the server sends, by type", () => {
    for (const frame of [
      { type: "pong" },
      { type: "sync" },
      { type: "presence_sync", users: { u1: "online" } },
      { type: "visibility:invalidate", threadIds: ["t1"] },
      {
        type: "notify",
        notifyId: "n",
        notificationId: "n1",
        group: "g",
        title: "t",
        body: "b",
        route: "/r",
        urgent: false,
      },
      {
        type: "event",
        eventId: 3,
        payload: { app: "kernel", entity: "message", action: "create" },
      },
      { type: "node_job_offer", jobId: "j", agentId: "a" },
    ]) {
      expect(wsServerFrameIssues(JSON.stringify(frame))).toEqual([])
    }
  })

  it("refuses a frame of an unknown type", () => {
    expect(wsServerFrameIssues(JSON.stringify({ type: "bogus" })).length).toBeGreaterThan(0)
  })

  it("an agent_stream frame missing seq fails", () => {
    const ok = event("delta", { ...base, seq: 4, itemId: "t1", delta: "hi" })
    expect(wsServerFrameIssues(ok)).toEqual([])
    const { seq: _seq, ...noSeq } = { ...base, seq: 4, delta: "hi" }
    const issues = wsServerFrameIssues(event("delta", noSeq))
    expect(issues.join(" ")).toContain("payload.data.seq")
  })

  it("an unsequenced frame (Redis failed to record it) conforms without seq", () => {
    expect(
      wsServerFrameIssues(event("delta", { ...base, unsequenced: true, delta: "hi" })),
    ).toEqual([])
    expect(
      wsServerFrameIssues(
        event("tool_call", {
          ...base,
          unsequenced: true,
          toolCallId: "c",
          toolName: "x",
          args: {},
        }),
      ),
    ).toEqual([])
    expect(wsServerFrameIssues(event("start", { ...base, unsequenced: true }))).toEqual([])
    expect(wsServerFrameIssues(event("done", { ...base, unsequenced: true }))).toEqual([])
  })

  it("a sequenced frame with neither seq nor unsequenced fails, and unsequenced must be true", () => {
    for (const action of AGENT_STREAM_SEQUENCED_ACTIONS) {
      const data = { ...base, delta: "d", toolCallId: "c", toolName: "x", args: {}, result: {} }
      const extra =
        action === "resume" ? { rewindToSeq: 0 } : action === "error" ? { message: "m" } : {}
      const issues = wsServerFrameIssues(event(action, { ...data, ...extra }))
      expect(issues.join(" ")).toContain("payload.data.seq")
      expect(wsServerFrameIssues(event(action, { ...data, ...extra, seq: 1 }))).toEqual([])
    }
    expect(
      wsServerFrameIssues(event("delta", { ...base, unsequenced: false, delta: "hi" })),
    ).not.toEqual([])
  })

  it("the contract says seq or unsequenced is required on a recorded frame", () => {
    const json = JSON.stringify(z.toJSONSchema(WS_CONTRACT_SCHEMAS.WsAgentStreamEvent.schema))
    expect(json).toContain('"anyOf":[{"required":["seq"]},{"required":["unsequenced"]}]')
  })

  it("types each action's data: a delta without its text fails, a tool_result needs its call id", () => {
    expect(wsServerFrameIssues(event("delta", { ...base, seq: 1 }))).not.toEqual([])
    expect(wsServerFrameIssues(event("tool_result", { ...base, seq: 2, result: {} }))).not.toEqual(
      [],
    )
    expect(
      wsServerFrameIssues(event("tool_result", { ...base, seq: 2, toolCallId: "c", result: {} })),
    ).toEqual([])
  })

  it("accepted and withdrawn carry no seq; open_tab names its tab", () => {
    expect(wsServerFrameIssues(event("accepted", base))).toEqual([])
    expect(wsServerFrameIssues(event("withdrawn", base))).toEqual([])
    expect(
      wsServerFrameIssues(
        event("open_tab", {
          threadId: "t1",
          requesterId: "u1",
          tab: { type: "ticket", entityId: "x" },
          label: "Ticket",
        }),
      ),
    ).toEqual([])
  })

  it("refuses an unknown agent_stream action", () => {
    expect(wsServerFrameIssues(event("teleport", { ...base, seq: 1 }))).not.toEqual([])
  })

  it("sequenced actions are a subset of the declared ones", () => {
    for (const a of AGENT_STREAM_SEQUENCED_ACTIONS) expect(AGENT_STREAM_ACTIONS).toContain(a)
  })

  it("parses the client frames by type", () => {
    expect(
      wsClientFrameSchema.safeParse({ type: "hello", lastEventId: 0, clientKind: "mobile_app" })
        .success,
    ).toBe(true)
    expect(wsClientFrameSchema.safeParse({ type: "typing" }).success).toBe(false)
    expect(wsClientFrameSchema.safeParse({ type: "ping" }).success).toBe(true)
  })

  it("names the close codes the server uses", () => {
    expect(WS_CLOSE.SERVICE_RESTART).toBe(1012)
    expect(WS_CLOSE.SESSION_INVALIDATED).toBe(4010)
    expect(new Set(Object.values(WS_CLOSE)).size).toBe(Object.keys(WS_CLOSE).length)
  })

  it("every published schema renders to JSON Schema", () => {
    for (const { schema } of Object.values(WS_CONTRACT_SCHEMAS)) {
      expect(() => z.toJSONSchema(schema, { io: "input", unrepresentable: "throw" })).not.toThrow()
    }
  })
})
