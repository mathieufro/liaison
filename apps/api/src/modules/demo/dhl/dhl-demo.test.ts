// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The demo's DHL Express answers: a demo org's rates, label purchase,
// waybill copy, tracking and pickup cancel are answered in-process with a label marked DEMO, but
// only for the seeded connection's sentinel key; any other key, and any other DHL request of a
// demo org, is refused, never forwarded. Any other org, another host or a box out of demo mode
// is untouched, except that the sentinel itself never leaves the box on any box. The seeder
// installs the sentinel connection, and the shipping app then sees two ready sellers.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { and, eq, sql } from "drizzle-orm"
import { withPrivilegedDb } from "~/db/privileged"
import { connectedAccounts } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { CryptoContext, decryptSecret } from "~/lib/crypto"
import { demoBoxtalCredentials } from "~/modules/demo/boxtal/connection"
import { DemoModeTestAccess } from "~/modules/demo/demo-mode"
import { invalidateDemoMarker, visitorMarker } from "~/modules/demo/demo-org"
import { fixtureConnectionOf } from "~/modules/demo/fixture-credential"
import { seedOrgRow, seedUserRow } from "~/seed/factories/org/rows"
import { markDemoOrgForTest } from "~/tests/helpers/demo-org"
import { offersFromRates } from "../../../../../../bundled-apps/shipping/src/backends/dhl/rates"
import { readTrackingAnswer } from "../../../../../../bundled-apps/shipping/src/backends/dhl/tracking"
import { backendsFor } from "../../../../../../bundled-apps/shipping/src/backends/index"
import { DHL_CHECKED_AT_KEY } from "../../../../../../bundled-apps/shipping/src/connection"
import { DEMO_DHL_CHECKED_AT_KEY } from "./connection"
import { installDemoDhlConnection, maybeDemoDhlResponse } from "./index"
import { DEMO_DHL_AWBS, DEMO_DHL_SENTINEL_KEY } from "./sentinel"

const DEMO_ORG = crypto.randomUUID()
const NORMAL_ORG = crypto.randomUUID()
const BASE = "https://express.api.dhl.com/mydhlapi/test"

const basic = (key: string, secret: string) =>
  `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`
const SENTINEL = basic(DEMO_DHL_SENTINEL_KEY, DEMO_DHL_SENTINEL_KEY)
const REAL = basic("a-real-dhl-key", "a-real-dhl-secret")

const ask = (
  orgId: string,
  url: string,
  method = "GET",
  body?: unknown,
  authorization: string | null = SENTINEL,
) =>
  maybeDemoDhlResponse({
    orgId,
    url,
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: authorization ? { Authorization: authorization } : {},
  })

const rateBody = (country: string) => ({
  customerDetails: {
    shipperDetails: { countryCode: "FR", postalCode: "75001", cityName: "Paris" },
    receiverDetails: { countryCode: country, postalCode: "10118", cityName: "New York" },
  },
})

describe("the demo's DHL Express answers", () => {
  beforeAll(async () => {
    for (const [id, name] of [
      [DEMO_ORG, "DHL Demo Org"],
      [NORMAL_ORG, "DHL Normal Org"],
    ] as const) {
      await seedOrgRow({ id, name, slug: `dhl-demo-${id.slice(0, 8)}` })
    }
    await markDemoOrgForTest(DEMO_ORG, visitorMarker(24))
    invalidateDemoMarker()
  })
  afterEach(() => DemoModeTestAccess.set(null))
  afterAll(() => invalidateDemoMarker())

  it("answers a demo org's rates with account-priced products the app's own parser reads", async () => {
    DemoModeTestAccess.set(true)
    const res = await ask(DEMO_ORG, `${BASE}/rates`, "POST", rateBody("US"))
    expect(res?.status).toBe(200)
    const offers = offersFromRates(await res?.json())
    expect(offers.map((o) => o.offer_code)).toEqual(["P", "U"])
    for (const o of offers) {
      expect(o.price_ttc).toBeGreaterThan(0)
      expect(o.backend).toBe("dhl_express")
    }
  })

  it("buys a demo label without DHL: a waybill-shaped number and a PDF that says DEMO", async () => {
    DemoModeTestAccess.set(true)
    const res = await ask(DEMO_ORG, `${BASE}/shipments`, "POST", {
      ...rateBody("US"),
      pickup: { isRequested: true, closeTime: "18:00" },
    })
    expect(res?.status).toBe(201)
    const out: {
      shipmentTrackingNumber: string
      dispatchConfirmationNumber?: string
      documents: Array<{ typeCode: string; content: string }>
    } = JSON.parse((await res?.text()) ?? "{}")
    expect(out.shipmentTrackingNumber).toMatch(/^0\d{9}$/)
    expect(out.dispatchConfirmationNumber).toMatch(/DEMO$/)
    const label = out.documents.find((d) => d.typeCode === "label")
    const pdf = Buffer.from(label?.content ?? "", "base64").toString("latin1")
    expect(pdf.startsWith("%PDF-")).toBe(true)
    expect(pdf).toContain("DEMO LABEL")
  })

  it("answers the waybill copy, tracking without a checkpoint, and a pickup cancel", async () => {
    DemoModeTestAccess.set(true)
    const image = await ask(DEMO_ORG, `${BASE}/shipments/0123456789/get-image?typeCode=waybill`)
    expect(image?.status).toBe(200)
    const track = await ask(
      DEMO_ORG,
      `${BASE}/tracking?shipmentTrackingNumber=0123456789&shipmentTrackingNumber=0987654321`,
    )
    const shipments: { shipments: Array<{ shipmentTrackingNumber: string; events: unknown[] }> } =
      JSON.parse((await track?.text()) ?? "{}")
    expect(shipments.shipments.map((s) => [s.shipmentTrackingNumber, s.events.length])).toEqual([
      ["0123456789", 0],
      ["0987654321", 0],
    ])
    const cancel = await ask(DEMO_ORG, `${BASE}/pickups/PRG20261216DEMO`, "DELETE")
    expect(cancel?.status).toBe(200)
  })

  it("refuses, never forwards, any other DHL request of a demo org", async () => {
    DemoModeTestAccess.set(true)
    const res = await ask(DEMO_ORG, `${BASE}/address-validate?type=delivery&countryCode=US`)
    expect(res?.status).toBe(404)
    expect(await res?.text()).toContain("This demo answers DHL Express")
  })

  it("refuses, never forwards, a demo org's request made with any key but the sentinel", async () => {
    DemoModeTestAccess.set(true)
    for (const auth of [REAL, null]) {
      const res = await ask(DEMO_ORG, `${BASE}/rates`, "POST", rateBody("US"), auth)
      // Not null: null would let the bridge put the request on the wire.
      expect(res?.status).toBe(403)
      expect(await res?.text()).toContain("never sent to DHL")
    }
  })

  it("leaves a normal org's real key, another host, and a box out of demo mode alone", async () => {
    DemoModeTestAccess.set(true)
    expect(await ask(NORMAL_ORG, `${BASE}/rates`, "POST", rateBody("US"), REAL)).toBeNull()
    expect(await ask(DEMO_ORG, "https://api.example.com/rates", "POST", undefined, REAL)).toBeNull()
    DemoModeTestAccess.set(false)
    expect(await ask(DEMO_ORG, `${BASE}/rates`, "POST", rateBody("US"), REAL)).toBeNull()
  })

  it("never lets the sentinel leave the box, demo mode or not", async () => {
    expect(fixtureConnectionOf(`${BASE}/rates`, { Authorization: SENTINEL })).toBe("dhl")
    expect(fixtureConnectionOf(`${BASE}/rates`, { Authorization: REAL })).toBeNull()
    DemoModeTestAccess.set(false)
    const world = await ask(DEMO_ORG, `${BASE}/rates`, "POST", rateBody("US"))
    expect(world?.status).toBe(200)
    const stranger = await ask(NORMAL_ORG, `${BASE}/rates`, "POST", rateBody("US"))
    expect(stranger?.status).toBe(403)
    expect(await stranger?.text()).toContain("never sent to DHL")
  })

  it("tracks the canned waybills with checkpoints the app's own reader maps", async () => {
    DemoModeTestAccess.set(true)
    const awbs = [DEMO_DHL_AWBS.inTransit, DEMO_DHL_AWBS.exception, DEMO_DHL_AWBS.delivered]
    const q = awbs.map((a) => `shipmentTrackingNumber=${a}`).join("&")
    const res = await ask(DEMO_ORG, `${BASE}/tracking?${q}&trackingView=all-checkpoints`)
    expect(res?.status).toBe(200)
    const reads = readTrackingAnswer(await res?.json())
    expect(awbs.map((a) => reads.get(a)?.tracking_status)).toEqual([
      "OUT_FOR_DELIVERY",
      "EXCEPTION",
      "DELIVERED",
    ])
    for (const a of awbs) {
      const read = reads.get(a)
      expect(read?.events.length).toBeGreaterThan(1)
      // A month the waybill copy can be asked with (the import reads it from the first event).
      expect(read?.first_event_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    }
  })
})

describe("the demo's DHL Express connection", () => {
  let orgId: string
  let adminId: string

  beforeAll(async () => {
    orgId = crypto.randomUUID()
    const slug = `dhl-conn-${orgId.slice(0, 8)}`
    await seedOrgRow({ id: orgId, name: "DHL Conn Org", slug })
    adminId = await seedUserRow({ orgId, email: `a@${slug}.test`, name: "A", passwordHash: "x" })
  })

  async function storedCredentials(): Promise<Record<string, string>[]> {
    const rows = await withPrivilegedDb(orgId, "dhl-demo-test-read", (tx) =>
      tx
        .select({ enc: connectedAccounts.credentialsEncrypted })
        .from(connectedAccounts)
        .where(
          and(
            eq(connectedAccounts.orgId, orgId),
            eq(connectedAccounts.appName, "shipping"),
            eq(connectedAccounts.connectionName, "dhl_express"),
          ),
        ),
    )
    return rows.map((r) =>
      JSON.parse(
        decryptSecret(
          r.enc ?? "",
          process.env.ENCRYPTION_KEY ?? "",
          CryptoContext.connectedAccountCredentials,
        ),
      ),
    )
  }

  it("stores the sentinel, the placeholder account and the test environment, once", async () => {
    await installDemoDhlConnection({ orgId, createdByUserId: adminId })
    await installDemoDhlConnection({ orgId, createdByUserId: adminId })
    const creds = await storedCredentials()
    expect(creds).toEqual([
      {
        apiKey: DEMO_DHL_SENTINEL_KEY,
        apiSecret: DEMO_DHL_SENTINEL_KEY,
        accountNumber: "123456789",
        environment: "test",
      },
    ])
  })

  it("records the demo key as checked, so the DHL card asks nothing of a demo visitor", async () => {
    await installDemoDhlConnection({ orgId, createdByUserId: adminId })
    const rows = await withPrivilegedDb(orgId, "test-read-dhl-checked", (tx) =>
      tx.execute(
        sql`SELECT value FROM ${sql.identifier(schemaRef("app_shipping"))}.app_config
            WHERE org_id = ${orgId} AND key = ${DHL_CHECKED_AT_KEY}`,
      ),
    )
    const list = (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows) as Array<{
      value: unknown
    }>
    expect(list).toHaveLength(1)
    expect(typeof list[0]?.value).toBe("string")
    expect(Number.isNaN(Date.parse(String(list[0]?.value)))).toBe(false)
  })

  it("makes both sellers ready for the shipping app, beside the demo Boxtal connection", async () => {
    const [dhl] = await storedCredentials()
    const settings = (values: Record<string, string>) => ({
      getSettings: async () => ({ values, missing: [] }),
    })
    const ready = await backendsFor({
      fetch: async () => {
        throw new Error("no upstream call expected")
      },
      connections: { boxtal: settings(demoBoxtalCredentials()), dhl_express: settings(dhl ?? {}) },
    })
    expect(ready.ok && ready.value.map((b) => b.id)).toEqual(["boxtal", "dhl_express"])
  })

  it("only the demo module and the demo seeder install the connection", () => {
    const src = path.resolve(import.meta.dir, "..", "..", "..")
    const repo = path.resolve(src, "..", "..", "..")
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === "dist") continue
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) {
          if (/\binstallDemoDhlConnection\s*\(/.test(readFileSync(full, "utf8"))) {
            hits.push(path.relative(repo, full))
          }
        }
      }
    }
    walk(src)
    walk(path.join(repo, "scripts"))
    expect(hits.length).toBeGreaterThan(0)
    for (const hit of hits) {
      expect(
        hit.startsWith("apps/api/src/modules/demo/dhl/") ||
          hit.startsWith("apps/api/src/seed/tiers/demo/"),
        hit,
      ).toBe(true)
    }
  })
})

describe("the demo's checked-at key", () => {
  it("is the key the shipping app reads, so a rename in the app turns this red", () => {
    expect(DEMO_DHL_CHECKED_AT_KEY).toBe(DHL_CHECKED_AT_KEY)
  })
})
