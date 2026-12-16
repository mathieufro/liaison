// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The agent reads "shipping" with sellers: the app guide and the agent-visible
// tool descriptions name Boxtal only where the behaviour is Boxtal's own, each listed here with its
// reason; the tools that buy or pick an offer, and the import, take the seller (`backend`); the
// guide tells the agent how two sellers' offers read; Boxtal's content categories refuse plainly
// on an org without Boxtal. Identifiers (`shipping:` scopes, `boxtal_order_id`) are not names.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ToolError } from "@liaison/app-sdk"
import type { BoxtalToolCtx } from "./ctx"
import { listContentCategories } from "./reads"
import { createMockDb } from "./test-db"

interface Section {
  tools?: string[]
  text: string
}
interface Tool {
  description?: string
  agentVisible?: boolean
  params?: { properties?: Record<string, unknown> }
}
interface Manifest {
  agentInstructions: { core: string; sections: Section[] }
  tools: Record<string, Tool>
}

const MANIFEST: Manifest = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "app.manifest.json"), "utf8"),
)

const NAMES_BOXTAL = /\bBoxtal\b/

/** Agent-visible tools whose description may name Boxtal, and why. */
const BOXTAL_TOOLS: Record<string, string> = {
  webhooks_repair: "Boxtal's webhook subscriptions (DHL Express has no webhooks)",
  list_content_categories: "Boxtal's customs content categories (refused without Boxtal)",
  import_shipments: "names both sellers and what each one's ids are",
  create_shipment: "names the two sellers it buys from, so a DHL Express buy finds it",
  import_label_document: "Boxtal's asynchronous label (a DHL label comes with the create)",
  settle_orphan_create: "Boxtal order ids and the Boxtal dashboard, beside the DHL route",
  settings_carrier_allowlist_set: "the switch for DHL Express offers resold by Boxtal",
  settings_dhl_get: "reads that switch (show_boxtal_dhl)",
}

/** Guide sections (by their opening words) that may name Boxtal, and why. */
const BOXTAL_SECTIONS: Record<string, string> = {
  "`create_shipment`: SOURCE THE ADDRESS": "Boxtal's asynchronous label (label_file_id null)",
  "`quote`: Only for a DIRECT": "Boxtal's raw collection-mode codes",
  "`stuck_list`: It returns the UNION": "Boxtal order ids and settling by them",
  "TWO SELLERS": "names the two sellers and Boxtal's resold DHL",
  "DHL EXPRESS SHIPMENTS": "says what differs from a Boxtal shipment",
}

function allowedSection(text: string): boolean {
  return Object.keys(BOXTAL_SECTIONS).some((k) => text.startsWith(k))
}

describe("the agent surface is neutral", () => {
  it("the guide's core names the sellers as sellers", () => {
    const core = MANIFEST.agentInstructions.core
    expect(core).toContain("through the connected sellers (Boxtal, DHL Express)")
    expect(core).not.toMatch(/^Boxtal is shipping/)
  })

  it("every guide section naming Boxtal is a Boxtal-specific one", () => {
    const named = MANIFEST.agentInstructions.sections
      .filter((s) => NAMES_BOXTAL.test(s.text))
      .filter((s) => !allowedSection(s.text))
      .map((s) => s.text.slice(0, 60))
    expect(named).toEqual([])
  })

  it("every agent-visible description naming Boxtal is a Boxtal-specific tool", () => {
    const named = Object.entries(MANIFEST.tools)
      .filter(([, t]) => t.agentVisible !== false && NAMES_BOXTAL.test(t.description ?? ""))
      .map(([name]) => name)
      .filter((name) => !(name in BOXTAL_TOOLS))
    expect(named).toEqual([])
  })

  it("quote reads as the connected sellers' quotes, not Boxtal's", () => {
    expect(MANIFEST.tools.quote?.description).not.toContain("Boxtal")
  })

  it("the tools that pick or buy an offer, and the import, take the seller", () => {
    for (const name of ["create_shipment", "prep_select_offer", "import_shipments"]) {
      expect(Object.keys(MANIFEST.tools[name]?.params?.properties ?? {})).toContain("backend")
    }
  })

  it("the guide says how two sellers' offers read, and what DHL Express does not do", () => {
    const sections = MANIFEST.agentInstructions.sections
    const sellers = sections.find((s) => s.text.startsWith("TWO SELLERS"))
    expect(sellers?.tools).toEqual(["quote", "create_shipment", "prep_select_offer"])
    expect(sellers?.text).toContain("backend_errors")
    expect(sellers?.text).toContain("pass the offer's `backend` with its `offer_code`")
    const dhl = sections.find((s) => s.text.startsWith("DHL EXPRESS SHIPMENTS"))
    // Honest: no refund, no re-fetched label, the operator files the claim.
    expect(dhl?.text).toContain("nothing is refunded")
    expect(dhl?.text).toContain("never serves it again")
    expect(dhl?.text).toContain("the operator files it with DHL Express")
    expect(dhl?.text).toContain("backend dhl_express")
  })

  it("settings_dhl_set says never to invent an EORI or SDT number", () => {
    expect(MANIFEST.tools.settings_dhl_set?.description).toContain(
      "never invent an EORI or SDT number: ask for it",
    )
  })
})

describe("list_content_categories without Boxtal", () => {
  it("a DHL-only org: not_supported_by_backend, never an empty list", async () => {
    const ctx: BoxtalToolCtx = {
      orgId: "org-1",
      db: createMockDb(),
      fetch: async () => ({ status: 500, headers: {}, body: "{}" }),
      config: { get: async () => null, has: async () => false },
      executeTool: async (target) => {
        throw new Error(`no ${target}`)
      },
      connections: {
        boxtal: {
          getSettings: async () => ({ values: {}, missing: ["v3Key", "v3Secret"] }),
        },
        dhl_express: {
          getSettings: async () => ({
            values: { environment: "test", accountNumber: "123456789" },
            missing: [],
          }),
        },
      },
    }
    let caught: unknown = null
    try {
      await listContentCategories(ctx, {})
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ToolError)
    expect(caught instanceof ToolError ? caught.code : null).toBe("not_supported_by_backend")
  })
})
