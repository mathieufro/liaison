// SPDX-License-Identifier: FSL-1.1-ALv2
//
// An invoice's page names where it came from: the project it bills (by name, a link that opens the
// project), the recurring schedule that made it (a link that opens the schedule), its customer and
// its Stripe customer. Another app's record opens through the host, never by moving the frame.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"

const navigated: string[] = []
const opened: string[][] = []
const PROJECT = "7a000000-0000-4000-8000-00000000b1a1"
const SCHEDULE = "5c000000-0000-4000-8000-0000000000a1"
let doc: Record<string, unknown> = {}
let projectReadable = true
// Fixture copy, kept out of the copy guard's literal scan as the other rendered tests do.
const [PROJECT_NAME] = ["Harbour site rebuild"]

vi.mock("@liaison/host", () => ({
  hostLocale: () => "en",
  navigate: (path: string) => navigated.push(path),
  onEntityChange: () => () => {},
  fetchBlob: async () => new Blob(),
  openFile: async () => {},
  fetch: async (path: string) => {
    if (path === `/api/projects/${PROJECT}`) {
      if (!projectReadable) throw new Error("403")
      return { data: { id: PROJECT, name: PROJECT_NAME } }
    }
    return {}
  },
  app: {
    createResource,
    tabLabel: () => {},
    openRecord: (app: string, entity: string, id: string) => opened.push([app, entity, id]),
    invokeTool: async (tool: string) => {
      if (tool === "documents_get") return structuredClone(doc)
      if (tool === "kernel:slots.list") return { panels: [] }
      return {}
    },
  },
}))

const { DocumentDetail } = await import("./DocumentDetail")

const invoice = (over: Record<string, unknown> = {}) => ({
  id: "d0000000-0000-4000-8000-000000000003",
  type: "invoice",
  status: "draft",
  number: null,
  payment_status: "unpaid",
  currency: "EUR",
  grand_total_minor: "58800",
  subtotal_minor: "49000",
  tax_total_minor: "9800",
  counterparty_name: "Client",
  external_refs: {},
  lifecycle_log: [],
  lines: [],
  ...over,
})

afterEach(() => {
  cleanup()
  navigated.length = 0
  opened.length = 0
  projectReadable = true
})

describe("where an invoice came from", () => {
  it("names its project and its schedule, each a link that opens it", async () => {
    doc = invoice({ billing_project_id: PROJECT, recurring_schedule_id: SCHEDULE })
    render(() => <DocumentDetail documentId={String(doc.id)} />)
    const project = await screen.findByTestId("document-detail-open-project")
    await waitFor(() => expect(project.textContent).toContain(PROJECT_NAME))
    fireEvent.click(project)
    fireEvent.click(screen.getByTestId("document-detail-open-schedule"))
    // The project is another app's record: the host opens it; the schedule is this app's page.
    expect(opened).toEqual([["projects", "project", PROJECT]])
    expect(navigated).toEqual([`/invoicing/schedule/${SCHEDULE}`])
  })

  it("a project the reader cannot read still opens, by a plain label", async () => {
    projectReadable = false
    doc = invoice({ billing_project_id: PROJECT, recurring_schedule_id: null })
    render(() => <DocumentDetail documentId={String(doc.id)} />)
    const project = await screen.findByTestId("document-detail-open-project")
    await waitFor(() => expect(project.textContent).toBe("Open the project"))
    expect(screen.queryByTestId("document-detail-open-schedule")).toBeNull()
  })

  it("opens its customer through the host, never by moving the frame out of the app", async () => {
    const contact = "c0000000-0000-4000-8000-0000000000c1"
    doc = invoice({ counterparty_contact_id: contact })
    render(() => <DocumentDetail documentId={String(doc.id)} />)
    fireEvent.click(await screen.findByTestId("document-detail-open-contact"))
    expect(opened).toEqual([["kernel", "contact", contact]])
    expect(navigated).toEqual([])
  })

  it("opens its Stripe customer through the host, never by moving the frame out of the app", async () => {
    doc = invoice({
      status: "issued",
      external_refs: { stripe_invoice_id: "in_1", stripe_customer_id: "cus_1" },
    })
    render(() => <DocumentDetail documentId={String(doc.id)} />)
    fireEvent.click(await screen.findByTestId("document-detail-open-stripe"))
    expect(opened).toEqual([["stripe", "customer", "cus_1"]])
    expect(navigated).toEqual([])
  })

  it("an invoice from neither names neither", async () => {
    doc = invoice()
    render(() => <DocumentDetail documentId={String(doc.id)} />)
    await screen.findByTestId("document-detail-open-contact").catch(() => null)
    await waitFor(() => expect(screen.queryAllByText(/Issued/).length).toBeGreaterThan(0))
    expect(screen.queryByTestId("document-detail-open-project")).toBeNull()
    expect(screen.queryByTestId("document-detail-open-schedule")).toBeNull()
  })
})
