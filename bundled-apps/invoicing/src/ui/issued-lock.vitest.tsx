// SPDX-License-Identifier: FSL-1.1-ALv2
//
// An issued invoice is a legal record. Opened in the editor it is read-only, except the email it
// is sent to, and the screen offers the correction: a credit note. An issued quote stays editable.
// The issuer VAT note is read from the issuer profile itself, never from the editor's placeholder.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const calls: Array<{ tool: string; params: Record<string, unknown> }> = []
const navigated: string[] = []
let issuerVatId: string | null = "FR12345678901"

vi.mock("@liaison/host", () => ({
  hostLocale: () => "en",
  navigate: (to: string) => navigated.push(to),
  app: {
    createResource,
    invokeTool: async (tool: string, params: Record<string, unknown>) => {
      calls.push({ tool, params })
      if (tool === "settings_issuer_profile_list") {
        return {
          items: [
            {
              id: "iss-1",
              legal_name: "Issuer",
              country: "FR",
              vat_id: issuerVatId,
              is_default: true,
              today: "2026-11-06",
            },
          ],
        }
      }
      return { status: "completed" }
    },
  },
}))

const { Editor, defaultDraft } = await import("./Editor")

function doc(over: Record<string, unknown> = {}) {
  const base = defaultDraft("invoice")
  const service = "Service"
  return {
    ...base,
    id: "inv-1",
    status: "issued",
    issuer_profile_id: "iss-1",
    issuer_vat_id: null,
    issued_at: "2026-11-01",
    due_at: "2026-12-01",
    counterparty_name: "Buyer SAS",
    counterparty_email: "ap@buyer.example",
    counterparty_country: "FR",
    counterparty_address: "1 rue de Test, 75011 Paris",
    lines: base.lines.map((line) => ({
      ...line,
      description: service,
      unit_price_minor: "120000",
    })),
    ...over,
  }
}

const disabled = (testid: string) =>
  (screen.getByTestId(testid) as HTMLInputElement | HTMLTextAreaElement).disabled

describe("an issued invoice in the editor", () => {
  beforeEach(() => {
    calls.length = 0
    navigated.length = 0
    issuerVatId = "FR12345678901"
  })
  afterEach(cleanup)

  it("opens read-only except the email, says why and offers the credit note", async () => {
    render(() => <Editor initial={doc() as never} documentId="inv-1" />)
    const notice = await screen.findByTestId("editor-issued-notice")
    expect(notice.textContent).toContain("legal record")
    expect(notice.textContent).toContain("credit note")
    for (const field of [
      "editor-field-customer-name",
      "editor-field-customer-address",
      "editor-field-issued-at",
      "editor-field-notes",
    ]) {
      expect(disabled(field), field).toBe(true)
    }
    expect(disabled("editor-field-customer-email")).toBe(false)
    expect(screen.queryByTestId("editor-readonly-banner")).toBeNull()

    fireEvent.click(screen.getByTestId("editor-button-credit-note"))
    expect(navigated).toEqual(["/invoicing/editor/new:credit_note:inv-1"])
  })

  it("saves only the email", async () => {
    render(() => <Editor initial={doc() as never} documentId="inv-1" />)
    fireEvent.input(await screen.findByTestId("editor-field-customer-email"), {
      target: { value: "billing@buyer.example" },
    })
    fireEvent.click(screen.getByTestId("editor-button-save-changes"))
    await waitFor(() => expect(calls.some((c) => c.tool === "documents_update")).toBe(true))
    expect(calls.find((c) => c.tool === "documents_update")?.params).toEqual({
      id: "inv-1",
      counterparty_email: "billing@buyer.example",
    })
  })

  it("an issued credit note is read-only too, and offers no credit note of its own", async () => {
    render(() => <Editor initial={doc({ type: "credit_note" }) as never} documentId="cn-1" />)
    const notice = await screen.findByTestId("editor-issued-notice")
    expect(notice.textContent).toContain("new credit note")
    expect(disabled("editor-field-customer-address")).toBe(true)
    expect(screen.queryByTestId("editor-button-credit-note")).toBeNull()
  })

  it("an issued quote stays editable", async () => {
    render(() => (
      <Editor initial={doc({ type: "quote", status: "sent" }) as never} documentId="q-1" />
    ))
    await screen.findByTestId("editor-issued-notice")
    expect(disabled("editor-field-customer-address")).toBe(false)
    expect(screen.queryByTestId("editor-button-credit-note")).toBeNull()
  })
})

describe("the issuer VAT note on a draft", () => {
  beforeEach(() => {
    calls.length = 0
  })
  afterEach(cleanup)

  it("is not shown when the issuer profile has a VAT number, though the opened draft's copy is empty", async () => {
    issuerVatId = "FR12345678901"
    render(() => <Editor initial={doc({ status: "draft" }) as never} documentId="d-1" />)
    await waitFor(() =>
      expect(calls.some((c) => c.tool === "settings_issuer_profile_list")).toBe(true),
    )
    await waitFor(() =>
      expect(screen.queryByTestId("editor-summary-warning-issuer_vat_id")).toBeNull(),
    )
  })

  it("is shown, naming the issuer profile, when the profile has none", async () => {
    issuerVatId = null
    render(() => <Editor initial={doc({ status: "draft" }) as never} documentId="d-1" />)
    const note = await screen.findByTestId("editor-summary-warning-issuer_vat_id")
    expect(note.textContent).toContain("issuer profile has no VAT number")
  })
})
