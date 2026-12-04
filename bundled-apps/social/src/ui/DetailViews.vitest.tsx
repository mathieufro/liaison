// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The app's detail views (`views.detail.finding`, `views.detail.dm_conversation`). The host's
// detail tab and the native app mount them with the record's `id` only, never a row: the finding
// view read an `entityId` nobody passes ("No finding selected") and the conversation view waited
// for a row that never came (an empty pane). Pinned: each reads its record by id, renders it, and
// says so when the record is gone.
import { cleanup, render, screen } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  calls: [] as Array<{ name: string; params: Record<string, unknown> }>,
  missing: false,
}))

vi.mock("@liaison/host", () => ({
  app: {
    invokeTool: (name: string, params: Record<string, unknown>) => {
      state.calls.push({ name, params })
      if (name === "findings_get")
        return Promise.resolve({
          finding: state.missing
            ? null
            : {
                id: "f1",
                platform: "instagram",
                status: "new",
                relation: "comment",
                author_handle: "@fan",
                content_text: "Love the new synth",
                occurred_at: new Date().toISOString(),
              },
        })
      if (name === "dm_get")
        return Promise.resolve(
          state.missing
            ? { conversation: null, messages: [] }
            : {
                conversation: {
                  id: "c1",
                  platform: "instagram",
                  participant_handle: "@buyer",
                  last_inbound_at: new Date().toISOString(),
                  status: "open",
                },
                messages: [
                  {
                    id: "m1",
                    conversation_id: "c1",
                    direction: "inbound",
                    body: "Is it in stock?",
                  },
                ],
              },
        )
      return Promise.reject(new Error(`no ${name}`))
    },
    createResource: (fetcher: () => unknown) => createResource(fetcher),
    trackOpenRecord: () => {},
  },
  fetch: () => Promise.resolve([]),
  navigate: () => {},
}))

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

afterEach(() => {
  cleanup()
  state.calls.length = 0
  state.missing = false
})

describe("finding detail view: mounted with an id only", () => {
  it("reads the finding by id and renders it", async () => {
    const { FindingDetailPanel } = await import("./Findings")
    render(() => <FindingDetailPanel id="f1" />)
    await flush()
    expect(state.calls.find((c) => c.name === "findings_get")?.params).toEqual({ finding_id: "f1" })
    expect(screen.getByTestId("social-finding-detail").textContent).toContain("Love the new synth")
  })

  it("says the finding is not found when findings_get has none", async () => {
    state.missing = true
    const { FindingDetailPanel } = await import("./Findings")
    render(() => <FindingDetailPanel id="gone" />)
    await flush()
    expect(screen.getByTestId("social-finding-not-found")).toBeTruthy()
    expect(screen.queryByTestId("social-finding-detail")).toBeNull()
  })
})

describe("conversation detail view: mounted with an id only", () => {
  it("reads the conversation by id and renders its messages", async () => {
    const { ConversationDetailPanel } = await import("./Messages")
    render(() => <ConversationDetailPanel id="c1" />)
    await screen.findByTestId("social-dm-message-m1")
    expect(state.calls.find((c) => c.name === "dm_get")?.params).toEqual({ conversation_id: "c1" })
    expect(screen.getByTestId("social-conversation-detail").textContent).toContain("@buyer")
  })

  it("says the conversation is not found when dm_get has none", async () => {
    state.missing = true
    const { ConversationDetailPanel } = await import("./Messages")
    render(() => <ConversationDetailPanel id="gone" />)
    await flush()
    expect(screen.getByTestId("social-conversation-not-found")).toBeTruthy()
  })
})
