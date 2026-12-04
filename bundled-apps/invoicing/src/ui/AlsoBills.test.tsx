// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "Also bills", the one field every Invoicing surface shows when the guard refuses a customer a
// live Stripe subscription bills (the invoice editor, a quote's convert, a sourced draft's issue,
// a row added to a month-end run): it opens on that refusal only, accepts only what the server
// accepts, and the action tried again names the person's stored statement, made for the thing it
// bills, never the text.
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { createRoot } from "solid-js"
import { createAlsoBills, isStreamConflict } from "./AlsoBills"

const REFUSAL = {
  status: "error",
  error: { code: "subscription_stream_conflict", message: "This customer pays ..." },
}

describe("Also bills", () => {
  let calls: Array<{ tool: string; args: Record<string, unknown> }> = []

  beforeEach(() => {
    calls = []
    // biome-ignore lint/suspicious/noExplicitAny: global host slot the @liaison/host shim reads.
    ;(globalThis as any).__liaisonHost = {
      invokeTool: async (_app: string, tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args })
        return { status: "completed", statement_id: "st-1" }
      },
    }
    // biome-ignore lint/suspicious/noExplicitAny: test-bound app name for the `app` namespace.
    ;(globalThis as any).__LIAISON_TEST_APP_NAME = "invoicing"
  })

  afterEach(() => {
    // biome-ignore lint/suspicious/noExplicitAny: clear the global host slot.
    ;(globalThis as any).__liaisonHost = undefined
    // biome-ignore lint/suspicious/noExplicitAny: clear the bound app name.
    ;(globalThis as any).__LIAISON_TEST_APP_NAME = undefined
  })

  it("knows the guard's refusal however it arrives: an answer or a thrown error", () => {
    expect(isStreamConflict(REFUSAL)).toBe(true)
    expect(
      isStreamConflict(new Error("subscription_stream_conflict: This customer pays ...")),
    ).toBe(true)
    expect(
      isStreamConflict({ status: "error", error: { code: "invalid_params", message: "no" } }),
    ).toBe(false)
    expect(isStreamConflict({ status: "completed" })).toBe(false)
  })

  it("opens on the refusal only, stores the person's words for this draft, and names them by id", async () => {
    await createRoot(async (dispose) => {
      const s = createAlsoBills()
      const who = { contact_id: "contact-1", email: "a@payer.example", target_id: "draft-1" }
      // Before any refusal the call goes as it is, and nothing is stored.
      expect(await s.withStatement({ draft_id: "draft-1" }, who)).toEqual({
        payload: { draft_id: "draft-1" },
      })
      s.note({ status: "error", error: { code: "invalid_params", message: "x" } })
      expect(s.conflict()).toBe(false)
      s.note(REFUSAL)
      expect(s.conflict()).toBe(true)
      // What the server refuses is never stored.
      s.setText("no")
      expect(await s.withStatement({ draft_id: "draft-1" }, who)).toEqual({
        payload: { draft_id: "draft-1" },
      })
      expect(calls).toHaveLength(0)
      s.setText("  Onsite training day  ")
      expect(await s.withStatement({ draft_id: "draft-1" }, who)).toEqual({
        payload: { draft_id: "draft-1", billsOtherStatementId: "st-1" },
      })
      expect(calls).toEqual([
        {
          tool: "bills_other_statement_create",
          args: {
            contact_id: "contact-1",
            company_id: null,
            email: "a@payer.example",
            made_for: "invoice",
            target_id: "draft-1",
            statement: "Onsite training day",
          },
        },
      ])
      dispose()
    })
  })

  it("says why when storing the statement is refused, and the action does not run", async () => {
    // biome-ignore lint/suspicious/noExplicitAny: global host slot the @liaison/host shim reads.
    ;(globalThis as any).__liaisonHost = {
      invokeTool: async () => ({
        status: "error",
        error: { code: "person_only", message: "Only a person can say what else it bills." },
      }),
    }
    await createRoot(async (dispose) => {
      const s = createAlsoBills()
      s.note(REFUSAL)
      s.setText("Onsite training day")
      expect(await s.withStatement({ source_document_id: "quote-1" }, {})).toEqual({
        error: "Only a person can say what else it bills.",
      })
      dispose()
    })
  })
})
