// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A month-end run's draft opened in the editor: Issue saves what the person changed first, and a
// run draft refuses a save that does not name the version it was read at. The editor names the
// version documents_get gave it, takes the new one from each save, sends only the fields that
// changed (a scheduled row asks "this month only, or from now on?" of any change to its customer,
// lines or due date), and a refusal reads as a sentence, never as the tool's text for agents.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const calls: Array<{ tool: string; params: Record<string, unknown> }> = []
let stored = "2026-11-27T09:00:00.000Z"
let changedBySomeoneElse = false
const navigated: string[] = []

const TERMS = ["counterparty_name", "counterparty_email", "counterparty_country", "due_at", "lines"]
const APPLIES =
  "Draft d-1 is a scheduled row of a month-end run, and this change touches its customer, lines or due date; nothing was changed. Ask: this month only, or from now on? Then pass applies this_month or from_now_on."

const RAW =
  'Draft d-1 is a row of a month-end run, so a change names the version it was read at; nothing was changed. Pass if_unchanged_since "x" (its updated_at) to change it as it stands now.'

const CHANGED =
  "draft_changed: Draft d-1 changed since you read it (by Ana), so nothing was changed. Read it again and pass that updated_at to write over it."

vi.mock("@liaison/host", () => ({
  hostLocale: () => "en",
  navigate: (path: string) => {
    navigated.push(path)
  },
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
        // A scheduled row's terms, as drafts.ts updateRunDraft applies it. The host hands a
        // refused tool to the frame as a thrown error carrying the server's code.
        const patch = (params.patch ?? {}) as Record<string, unknown>
        if (Object.keys(patch).some((k) => TERMS.includes(k)) && params.applies === undefined) {
          throw Object.assign(new Error(APPLIES), { code: "applies_required" })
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

async function ready() {
  await waitFor(() =>
    expect(calls.some((c) => c.tool === "settings_issuer_profile_list")).toBe(true),
  )
}

async function issue() {
  await ready()
  fireEvent.click(await screen.findByTestId("editor-button-issue"))
}

async function editNotes(text: string) {
  await ready()
  fireEvent.input(await screen.findByTestId("editor-field-notes"), { target: { value: text } })
}

describe("a month-end run's draft in the editor", () => {
  beforeEach(() => {
    calls.length = 0
    stored = "2026-11-27T09:00:00.000Z"
    changedBySomeoneElse = false
    navigated.length = 0
  })
  afterEach(cleanup)

  it("a draft of a month-end run issues with its run: no Issue here, its run opens instead", async () => {
    render(() => (
      <Editor initial={{ ...runDraft(), recurring_run_id: "run-1" } as never} documentId="d-1" />
    ))
    await ready()
    expect(screen.queryByTestId("editor-button-issue")).toBeNull()
    expect(screen.queryByTestId("editor-button-issue-email")).toBeNull()
    expect((await screen.findByTestId("editor-run-note")).textContent).toContain("month-end run")
    fireEvent.click(screen.getByTestId("editor-button-open-run"))
    expect(navigated).toEqual(["/invoicing/run/run-1"])
    expect(calls.some((c) => c.tool === "invoice_issue" || c.tool === "drafts_update")).toBe(false)
  })

  it("Issue on an untouched scheduled draft issues it, sending none of its terms back", async () => {
    render(() => <Editor initial={runDraft() as never} documentId="d-1" />)
    await issue()
    await waitFor(() => expect(calls.some((c) => c.tool === "invoice_issue")).toBe(true))
    expect(updates()).toHaveLength(0)
    expect(screen.queryByTestId("editor-error-banner")).toBeNull()
  })

  it("Issue saves only what changed, naming the version it read; the next save names the new one", async () => {
    render(() => <Editor initial={runDraft() as never} documentId="d-1" />)
    await editNotes("PO 4411")
    fireEvent.click(await screen.findByTestId("editor-button-issue"))
    await waitFor(() => expect(calls.some((c) => c.tool === "invoice_issue")).toBe(true))
    expect(updates()[0]?.params.patch).toEqual({ notes: "PO 4411" })
    expect(updates()[0]?.params.if_unchanged_since).toBe("2026-11-27T09:00:00.000Z")
    expect(screen.queryByTestId("editor-error-banner")).toBeNull()
    const after = stored
    fireEvent.input(screen.getByTestId("editor-field-notes"), { target: { value: "PO 4412" } })
    fireEvent.click(await screen.findByTestId("editor-button-issue"))
    await waitFor(() => expect(updates()).toHaveLength(2))
    expect(updates()[1]?.params.if_unchanged_since).toBe(after)
  })

  it("a change to a scheduled row's terms, refused by a thrown error, reads as a sentence", async () => {
    render(() => <Editor initial={runDraft() as never} documentId="d-1" />)
    await ready()
    fireEvent.input(await screen.findByTestId("editor-field-due-at"), {
      target: { value: "2027-01-15" },
    })
    fireEvent.click(await screen.findByTestId("editor-button-issue"))
    const banner = await screen.findByTestId("editor-error-banner")
    expect(banner.textContent).toContain("this month only or from now on")
    expect(banner.textContent).not.toMatch(/pass applies|this_month|from_now_on/)
    expect(calls.some((c) => c.tool === "invoice_issue")).toBe(false)
  })

  it("a draft someone changed since reads as a sentence, never the tool's text", async () => {
    changedBySomeoneElse = true
    render(() => <Editor initial={runDraft() as never} documentId="d-1" />)
    await editNotes("PO 4411")
    fireEvent.click(await screen.findByTestId("editor-button-issue"))
    const banner = await screen.findByTestId("editor-error-banner")
    expect(banner.textContent).toContain("This draft changed since you opened it")
    expect(banner.textContent).not.toMatch(/if_unchanged_since|updated_at|draft_changed/)
    expect(calls.some((c) => c.tool === "invoice_issue")).toBe(false)
  })
})
