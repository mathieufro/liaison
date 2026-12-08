// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A month-end run's draft opened in the editor: Issue saves the draft first, and a run draft
// refuses a save that does not name the version it was read at. The editor names the version
// documents_get gave it, takes the new one from each save, and a refusal reads as a sentence,
// never as the tool's text for agents.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const calls: Array<{ tool: string; params: Record<string, unknown> }> = []
let stored = "2026-11-27T09:00:00.000Z"
let changedBySomeoneElse = false

const RAW =
  'Draft d-1 is a row of a month-end run, so a change names the version it was read at; nothing was changed. Pass if_unchanged_since "x" (its updated_at) to change it as it stands now.'

const CHANGED =
  "draft_changed: Draft d-1 changed since you read it (by Ana), so nothing was changed. Read it again and pass that updated_at to write over it."

vi.mock("@liaison/host", () => ({
  hostLocale: () => "en",
  navigate: () => {},
  app: {
    createResource,
    invokeTool: async (tool: string, params: Record<string, unknown>) => {
      calls.push({ tool, params })
      if (tool === "settings_issuer_profile_list") {
        return {
          items: [{ id: "iss-1", legal_name: "Issuer", country: "FR", is_default: true }],
        }
      }
      if (tool === "drafts_update") {
        // The run's rule, as restage.ts checkUnchangedSince applies it.
        if (typeof params.if_unchanged_since !== "string") {
          return {
            status: "error",
            error: { code: "tool_error", message: `if_unchanged_since_required: ${RAW}` },
          }
        }
        if (changedBySomeoneElse || params.if_unchanged_since !== stored) {
          return {
            status: "error",
            error: {
              code: "tool_error",
              message: CHANGED,
            },
          }
        }
        stored = `2026-11-27T10:0${calls.length % 10}:00.000Z`
        return { id: "d-1", status: "draft", run_row: { item_id: "i-1", updated_at: stored } }
      }
      if (tool === "invoice_issue") return { status: "completed", number: "INV-2026-0001" }
      return { status: "ok" }
    },
  },
}))

const { Editor, defaultDraft } = await import("./Editor")

function runDraft() {
  const base = defaultDraft("invoice")
  const service = "Retainer"
  return {
    ...base,
    id: "d-1",
    updated_at: "2026-11-27T09:00:00.000Z",
    issuer_profile_id: "iss-1",
    due_at: "2026-12-31",
    counterparty_name: "Buyer",
    counterparty_email: "buyer@example.com",
    counterparty_country: "FR",
    customer_kind: "consumer",
    counterparty_address: "1 rue de Test, 75011 Paris",
    lines: base.lines.map((line) => ({
      ...line,
      description: service,
      unit_price_minor: "10000",
    })),
  }
}

const updates = () => calls.filter((c) => c.tool === "drafts_update")

async function issue() {
  await waitFor(() =>
    expect(calls.some((c) => c.tool === "settings_issuer_profile_list")).toBe(true),
  )
  fireEvent.click(await screen.findByTestId("editor-button-issue"))
}

describe("a month-end run's draft in the editor", () => {
  beforeEach(() => {
    calls.length = 0
    stored = "2026-11-27T09:00:00.000Z"
    changedBySomeoneElse = false
  })
  afterEach(cleanup)

  it("Issue saves naming the version it read, then issues; the next save names the new one", async () => {
    render(() => <Editor initial={runDraft() as never} documentId="d-1" />)
    await issue()
    await waitFor(() => expect(calls.some((c) => c.tool === "invoice_issue")).toBe(true))
    expect(updates()[0]?.params.if_unchanged_since).toBe("2026-11-27T09:00:00.000Z")
    expect(screen.queryByTestId("editor-error-banner")).toBeNull()
    const after = stored
    fireEvent.click(await screen.findByTestId("editor-button-issue"))
    await waitFor(() => expect(updates()).toHaveLength(2))
    expect(updates()[1]?.params.if_unchanged_since).toBe(after)
  })

  it("a draft someone changed since reads as a sentence, never the tool's text", async () => {
    changedBySomeoneElse = true
    render(() => <Editor initial={runDraft() as never} documentId="d-1" />)
    await issue()
    const banner = await screen.findByTestId("editor-error-banner")
    expect(banner.textContent).toContain("This draft changed since you opened it")
    expect(banner.textContent).not.toMatch(/if_unchanged_since|updated_at|draft_changed/)
    expect(calls.some((c) => c.tool === "invoice_issue")).toBe(false)
  })
})
