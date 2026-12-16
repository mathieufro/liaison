// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Both sellers in the To prepare grid, on the real rendered screen: shopify + invoicing + the
// shipping app installed for real, open orders in the offline Shopify mock, Boxtal's offers from
// the Boxtal mock (with Boxtal's resold DHL Express line) and DHL Express direct from the DHL mock
// (apps/api/test-support/harness/dhl-mock-fetch.ts). Only the external APIs are mocked.
//
//   * one offer list per row, cheapest first, each line naming its seller; Boxtal's resold DHL is
//     never in it while DHL Express direct is connected
//   * the DHL offer picked in the list is the one bought: the approval card names the seller, the
//     duties (incoterm) and the insurance; approved, DHL makes the label, the row is ready to ship,
//     and Packed fulfils the Shopify order with company "DHL Express" and the waybill number
//   * DHL's daily quota used: the row keeps Boxtal's offers and says DHL gave none, and why
//   * layout: the Actions column ends before the sticky edge with the seller tag shown, at
//     1440x900 and 1600x950; and the chat dock never FULLY covers Ship, the open list's last
//     option on the last row, Add shipment's create button or the draft's create button
//
// Chat dock rule (owner, binding): a partial overlap by the chat dock is intended; never change
// layout, padding, position or the dock for it; only a FULLY hidden action is a bug, so these
// tests assert "not fully covered".
//
// Fixtures are synthetic: names, addresses, emails and order numbers are invented.

import { existsSync } from "node:fs"
import type { WorkerEnv } from "@liaison/test-helpers"
import { api } from "@liaison/test-helpers"
import type { Page } from "@playwright/test"
import { forceDarkMode } from "../agent-bootstrap"
import { loginAs } from "../fixtures/test"
import { callToolAsAgent, decideApproval } from "../helpers/approvals"
import { ks } from "../helpers/db-reads"
import { installInvoicingApp } from "../invoicing/helpers/install-invoicing-app"
import { installShopifyApp } from "../shopify/helpers/install-shopify-app"
import {
  assertBoxtalBundle,
  BOXTAL_BUNDLE,
  expect,
  INVOICING_BUNDLE,
  test,
} from "./_boxtal-fixtures"
import { clickUncovered, expectNotFullyCoveredByDock } from "./helpers/dock"
import { installBoxtalApp } from "./helpers/install-boxtal-app"
import { resetMock, setMockMode } from "./helpers/mock-boxtal"
import {
  numericOrderId,
  SENDER,
  seedIssuedInvoiceForOrder,
  seedOpenOrders,
  toolPost,
  unwrap,
} from "./helpers/seed-shipment"

test.setTimeout(300_000)

const SKU = "VARIANT-CMB"

const PROFILE = {
  product_source: "shopify",
  product_id: SKU,
  unit_weight: 0.8,
  solo_length: 30,
  solo_width: 20,
  solo_height: 12,
  content_category: "content:v1:10120",
}

const INVOICE_ITEMS = [
  {
    position: 1,
    description: "Tessera 2 controller",
    quantity: "1",
    unit_price_minor: "69900",
    product_source: "shopify",
    external_id: SKU,
  },
]

const LINE_ITEMS = [{ title: "Tessera 2 controller", sku: SKU, quantity: 1, unitAmount: "699.00" }]

/** Two customers in Switzerland: an export, so both sellers price it. */
const CUSTOMERS = [
  {
    name: "Lena Example",
    email: "lena-cmb@e2e.test",
    order: "#9301",
    address: {
      name: "Lena Example",
      address1: "Bahnhofstrasse 1",
      city: "Zurich",
      zip: "8001",
      country: "Switzerland",
      countryCode: "CH",
      phone: "+41441234501",
    },
  },
  {
    name: "Jonas Example",
    email: "jonas-cmb@e2e.test",
    order: "#9302",
    address: {
      name: "Jonas Example",
      address1: "Rue du Rhone 2",
      city: "Geneva",
      zip: "1204",
      country: "Switzerland",
      countryCode: "CH",
      phone: "+41221234502",
    },
  },
] as const

// The offers of the `international-dhl` Boxtal fixture and the DHL mock, cheapest first (HT):
// DPD 41.30, UPS 48.90, FedEx 54.20 via Boxtal, then EXPRESS WORLDWIDE 84.50 from DHL direct.
// Boxtal's own DHL line (79.00) is hidden while DHL Express direct is connected.
const CHEAPEST_FIRST = [
  "boxtal:DPDI-InternationalClassic",
  "boxtal:UPSE-ExpressSaver",
  "boxtal:FEDX-InternationalPriority",
  "dhl_express:P",
]
const DHL_DIRECT = "dhl_express:P"
const BOXTAL_DHL = "boxtal:DHLE-ExpressWorldwide"

/** The fields of a prep_list row this file reads. */
interface ListedOffer {
  offer_code: string
  backend?: string
  price_ttc_minor: number
  currency: string
}
interface ListedPrepRow {
  order_key: string
  document_ref: string
  recipient?: { phone?: string | null } | null
  quote: { selected?: ListedOffer | null; cheapest?: ListedOffer | null; offers: ListedOffer[] }
}

function isListedRow(v: unknown): v is ListedPrepRow {
  return typeof v === "object" && v !== null && "order_key" in v && "quote" in v
}

async function prepRow(s: string, token: string, key: string): Promise<ListedPrepRow | null> {
  const listed = await toolPost(s, token, "shipping", "prep_list", {})
  const rows: unknown[] = Array.isArray(listed.body.rows) ? listed.body.rows : []
  return rows.filter(isListedRow).find((r) => r.order_key === key) ?? null
}

interface DhlRecord {
  method: string
  path: string
}

async function dhlRequests(s: string, token: string): Promise<DhlRecord[]> {
  const resp = await api(s, "/api/_test/dhl/mock/requests", { token })
  const requests = unwrap(resp.body).requests
  return Array.isArray(requests) ? requests : []
}

async function setDhlMode(s: string, token: string, mode: string): Promise<void> {
  const resp = await api(s, "/api/_test/dhl/mock/mode", { method: "POST", token, body: { mode } })
  expect(resp.status, JSON.stringify(resp.body)).toBe(200)
}

interface ShopifyRecord {
  operation: string | null
  body: string | null
}

async function shopifyRequests(s: string, token: string): Promise<ShopifyRecord[]> {
  const resp = await api(s, "/api/_test/shopify/mock/requests", { token })
  const requests = unwrap(resp.body).requests
  return Array.isArray(requests) ? requests : []
}

/** Approval rows of the org created since `since`, oldest first. */
async function approvalsSince(
  env: WorkerEnv,
  orgId: string,
  since: Date,
): Promise<Array<{ id: string; toolName: string; status: string }>> {
  return (await env.db.sql.unsafe(
    `SELECT id, tool_name AS "toolName", status
       FROM ${ks(env)}.approval_requests
      WHERE org_id = $1 AND created_at >= $2
      ORDER BY created_at`,
    [orgId, since],
  )) as Array<{ id: string; toolName: string; status: string }>
}

/** The offer keys of the row's open list, in the order drawn. */
async function listedKeys(page: Page, key: string): Promise<string[]> {
  const list = page.getByTestId(`boxtal-prep-estimate-${key}-offer-list`)
  await expect(list).toBeVisible({ timeout: 15_000 })
  return list
    .locator("[role=option]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-offer-key") ?? ""))
}

/** Open the row's list, read its offer keys, close it: one look at what the cell offers now. */
async function lookAtList(page: Page, key: string): Promise<string[]> {
  const popover = page.getByTestId(`boxtal-prep-estimate-${key}-offer-popover`)
  if (!(await popover.isVisible())) {
    await page.getByTestId(`boxtal-prep-estimate-${key}-offer-trigger-button`).click()
  }
  const keys = await page
    .getByTestId(`boxtal-prep-estimate-${key}-offer-list`)
    .locator("[role=option]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-offer-key") ?? ""))
  await page.keyboard.press("Escape")
  return keys
}

async function openList(page: Page, key: string): Promise<void> {
  const trigger = page.getByTestId(`boxtal-prep-estimate-${key}-offer-trigger-button`)
  await expect(trigger).toBeEnabled({ timeout: 30_000 })
  await trigger.click()
  await expect(page.getByTestId(`boxtal-prep-estimate-${key}-offer-popover`)).toBeVisible()
}

async function closeList(page: Page, key: string): Promise<void> {
  await page.keyboard.press("Escape")
  await expect(page.getByTestId(`boxtal-prep-estimate-${key}-offer-popover`)).toHaveCount(0)
}

function boxtalSchema(env: WorkerEnv): string {
  return env.schemaPrefix ? `"${env.schemaPrefix}app_shipping"` : "app_shipping"
}

/**
 * Re-quote one row from its Quote button and wait for the offers the row then lists. The row's
 * cached quote is first aged past its 12 h TTL (a setting change, such as the carrier policy or
 * DHL's quota, is not in the quote's hash), so the button asks the sellers again.
 */
async function requote(
  page: Page,
  env: WorkerEnv,
  token: string,
  key: string,
  done: (row: ListedPrepRow) => boolean,
): Promise<void> {
  const s = env.serverUrl
  const listed = await prepRow(s, token, key)
  expect(listed?.document_ref, `row ${key} has a document`).toBeTruthy()
  await env.db.sql.unsafe(
    `UPDATE ${boxtalSchema(env)}.prep_quote
        SET quoted_at = now() - interval '13 hours'
      WHERE document_ref = $1`,
    [listed?.document_ref ?? ""],
  )
  await page.getByTestId(`boxtal-prep-quote-${key}`).click()
  await expect
    .poll(
      async () => {
        const row = await prepRow(s, token, key)
        return row ? done(row) : false
      },
      { timeout: 60_000 },
    )
    .toBe(true)
  await page.reload()
  await expect(page.getByTestId(`boxtal-prep-row-${key}`)).toBeVisible({ timeout: 30_000 })
}

/** The Actions cell and every other cell of the row, and the seller tag, as laid out. */
async function measureRow(page: Page, key: string) {
  return page.evaluate((k: string) => {
    const scroller = document.querySelector('[data-testid="boxtal-prep-grid-scroller"]')
    const row = document.querySelector(`[data-testid="boxtal-prep-row-${k}"]`)
    const tag = document.querySelector(`[data-testid="boxtal-prep-estimate-${k}-seller-tag"]`)
    if (!scroller || !row) return null
    const tds = [...row.querySelectorAll("td")]
    const actions = tds[tds.length - 1]
    if (!actions) return null
    const a = actions.getBoundingClientRect()
    return {
      overflows: scroller.scrollWidth > scroller.clientWidth,
      sticky: scroller.getAttribute("data-sticky-actions"),
      actionsLeft: a.left,
      others: tds.slice(0, -1).map((td, i) => ({ i, right: td.getBoundingClientRect().right })),
      tag: tag
        ? {
            right: tag.getBoundingClientRect().right,
            text: (tag.textContent ?? "").trim(),
          }
        : null,
    }
  }, key)
}

test.describe("Shipping app: both sellers in the To prepare grid", () => {
  // The worklist IS the open Shopify orders: the spawned API reads the OFFLINE mock for this
  // file (prep-grid.scenario.test.ts), and the live setting comes back afterwards.
  const LIVE_BEFORE = process.env.SHOPIFY_E2E_LIVE ?? "1"
  let offlineArmed = false
  async function useOfflineShopify(env: {
    restart: (o: Record<string, unknown>) => Promise<void>
  }) {
    if (offlineArmed) return
    await env.restart({ env: { SHOPIFY_E2E_LIVE: "0" }, timeoutMs: 180_000 })
    offlineArmed = true
  }
  test.afterAll(async ({ env }) => {
    if (!offlineArmed) return
    await env.restart({ env: { SHOPIFY_E2E_LIVE: LIVE_BEFORE }, timeoutMs: 180_000 })
  })

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 950 })
    await forceDarkMode(page)
  })

  test("one list of both sellers, the DHL pick bought and fulfilled, the quota disclosed", async ({
    page,
    env,
    world,
    qa,
  }) => {
    assertBoxtalBundle()
    expect(existsSync(INVOICING_BUNDLE)).toBe(true)
    const s = env.serverUrl
    const token = qa.admin.token
    const orgId = world.org.id
    await useOfflineShopify(env as never)

    // ── The world: three apps, two Swiss customers, two open orders, both invoiced ──
    await resetMock(s, token)
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })
    await api(s, "/api/_test/shopify/mock/reset", { method: "POST", token })
    const invoicing = await installInvoicingApp({
      serverUrl: s,
      token,
      orgId,
      bundlePath: INVOICING_BUNDLE,
      issuerCountry: "FR",
      additionalContacts: CUSTOMERS.map((c) => ({
        country: "CH",
        name: c.name,
        email: c.email,
        customerKind: "individual" as const,
      })),
    })
    await installShopifyApp({ serverUrl: s, token, orgId })
    await installBoxtalApp({
      serverUrl: s,
      token,
      orgId,
      bundlePath: BOXTAL_BUNDLE,
      seedSenderAddress: SENDER,
      seedShippingProfiles: [PROFILE],
    })
    await toolPost(s, token, "shipping", "settings_packaging_policy_set", {
      nominal_proforma_value_minor: 5000,
    })
    await toolPost(s, token, "invoicing", "hs_codes_assign", {
      product_source: "shopify",
      external_id: SKU,
      hs_code: "92071000",
      country_of_origin: "FR",
      customs_description: "Electronic musical instrument controller",
    })
    const gids = await seedOpenOrders(
      s,
      token,
      CUSTOMERS.map((c) => ({
        name: c.order,
        email: c.email,
        shippingAddress: c.address,
        lineItems: [...LINE_ITEMS],
      })),
    )
    const issuer = invoicing.primaryIssuerProfileId as string
    const invoices: string[] = []
    for (const [i, c] of CUSTOMERS.entries()) {
      invoices.push(
        await seedIssuedInvoiceForOrder(s, token, {
          issuerProfileId: issuer,
          contactId: invoicing.additionalContactIds[i] as string,
          shopifyOrderId: numericOrderId(gids[i] as string),
          counterpartyName: c.name,
          counterpartyCountry: "CH",
          counterpartyEmail: c.email,
          counterpartyAddress: `${c.address.address1}, ${c.address.zip} ${c.address.city}, Switzerland`,
          items: INVOICE_ITEMS,
        }),
      )
    }
    const keys = gids.map((g) => `so:${numericOrderId(g)}`)
    const [keyA, keyB] = keys as [string, string]

    // Boxtal answers with its export offers AND its resold DHL Express line.
    await setMockMode({ serverUrl: s, token, cotationFixture: "international-dhl" })
    // DHL Express direct, connected; an export needs the shipper EORI; DHL collects daily.
    const connected = await api(s, "/api/_test/dhl/connect-for-test", {
      method: "POST",
      token,
      body: { orgId },
    })
    expect(connected.status, JSON.stringify(connected.body)).toBe(200)
    const dhlSettings = await toolPost(s, token, "shipping", "settings_dhl_set", {
      shipper_eori: "FR12345678900012",
      dhl_pickup_mode: "regular_daily",
    })
    expect(dhlSettings.status, JSON.stringify(dhlSettings.body)).toBe(200)

    // ── The grid ──
    await loginAs(page, env, qa.admin.email, "12345678")
    await page.goto(`http://localhost:${env.ports[1]}/shipping/queue/to_prepare`)
    await expect(page.getByTestId("boxtal-prep-grid-table")).toBeVisible({ timeout: 30_000 })
    await page.getByTestId("boxtal-prep-pull-orders").click()
    for (const key of keys) {
      await expect(page.getByTestId(`boxtal-prep-row-${key}`)).toHaveAttribute(
        "data-state",
        "ready",
        { timeout: 60_000 },
      )
    }
    await expect
      .poll(async () => (await prepRow(s, token, keyA))?.quote.offers.length ?? 0, {
        timeout: 60_000,
      })
      .toBe(CHEAPEST_FIRST.length)
    await page.reload()
    await expect(page.getByTestId(`boxtal-prep-row-${keyA}`)).toBeVisible({ timeout: 30_000 })

    // 1. One list, cheapest first, both sellers named; no DHL via Boxtal.
    await openList(page, keyA)
    expect(await listedKeys(page, keyA)).toEqual(CHEAPEST_FIRST)
    const listA = `boxtal-prep-estimate-${keyA}-offer-list`
    await expect(page.getByTestId(`${listA}-option-${BOXTAL_DHL}`)).toHaveCount(0)
    await expect(page.getByTestId(`${listA}-seller-${DHL_DIRECT}`)).toHaveText("DHL Express direct")
    await expect(page.getByTestId(`${listA}-seller-${CHEAPEST_FIRST[0]}`)).toHaveText("via Boxtal")
    await expect(page.getByTestId(`${listA}-disclosure`)).toHaveCount(0)

    // 2. Pick the DHL offer: the row's choice is DHL direct's key.
    await page.getByTestId(`${listA}-option-${DHL_DIRECT}`).click()
    await expect(page.getByTestId(`boxtal-prep-estimate-${keyA}-offer-popover`)).toHaveCount(0)
    await expect
      .poll(async () => (await prepRow(s, token, keyA))?.quote.selected?.backend ?? null, {
        timeout: 30_000,
      })
      .toBe("dhl_express")

    // 3. The open list's last option on the LAST row is not fully covered by the dock.
    const rowKeys = await page
      .locator('[data-testid^="boxtal-prep-row-"][data-state]')
      .evaluateAll((els) =>
        els.map((el) => (el.getAttribute("data-testid") ?? "").replace("boxtal-prep-row-", "")),
      )
    const lastKey = rowKeys[rowKeys.length - 1] as string
    expect(keys).toContain(lastKey)
    await openList(page, lastKey)
    await expectNotFullyCoveredByDock(
      page,
      page
        .getByTestId(`boxtal-prep-estimate-${lastKey}-offer-list`)
        .locator("[role=option]")
        .last(),
      "the last row's last offer",
    )
    await closeList(page, lastKey)

    // 4. Layout with the seller tag: with Boxtal's DHL shown again (the org's switch), the two
    //    DHL lines are one carrier and service from two sellers, so the cell tags the pick
    //    "direct". The Actions column still ends before the sticky edge at both geometries.
    const policy = await toolPost(s, token, "shipping", "settings_carrier_policy_set", {
      show_boxtal_dhl: true,
    })
    expect(policy.status, JSON.stringify(policy.body)).toBe(200)
    await requote(page, env, token, keyA, (r) =>
      r.quote.offers.some((o) => `${o.backend ?? "boxtal"}:${o.offer_code}` === BOXTAL_DHL),
    )
    const tag = page.getByTestId(`boxtal-prep-estimate-${keyA}-seller-tag`)
    await expect(tag).toHaveText("direct", { timeout: 30_000 })
    for (const [width, height] of [
      [1440, 900],
      [1600, 950],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(500)
      const g = await measureRow(page, keyA)
      expect(g, `${width}x${height}: the row is laid out`).not.toBeNull()
      if (!g) continue
      if (g.overflows) expect(g.sticky, `${width}x${height}: no pin over a scroll`).toBe("false")
      for (const o of g.others) {
        expect(o.right, `${width}x${height}: cell ${o.i} runs under Actions`).toBeLessThanOrEqual(
          g.actionsLeft + 0.5,
        )
      }
      expect(g.tag?.text).toBe("direct")
      expect(g.tag?.right ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(g.actionsLeft + 0.5)
    }
    // Back to the default: Boxtal's DHL hidden again while DHL direct is connected.
    await toolPost(s, token, "shipping", "settings_carrier_policy_set", { show_boxtal_dhl: false })
    await requote(
      page,
      env,
      token,
      keyA,
      (r) => !r.quote.offers.some((o) => `${o.backend ?? "boxtal"}:${o.offer_code}` === BOXTAL_DHL),
    )
    // The grid redraws from its cache first, then from the fresh read: wait for the fresh list.
    await expect.poll(() => lookAtList(page, keyA), { timeout: 30_000 }).toEqual(CHEAPEST_FIRST)

    // 5. Ship: the button is reachable; the purchase, asked by an agent with exactly what Ship
    //    sends, parks one approval whose card says the seller, the duties and the insurance.
    //    (A person who may approve buys on their own click, with no card.)
    await expectNotFullyCoveredByDock(page, page.getByTestId(`boxtal-prep-ship-${keyA}`), "Ship")
    const rowA = await prepRow(s, token, keyA)
    const offer = rowA?.quote.selected
    expect(offer?.backend, JSON.stringify(rowA)).toBe("dhl_express")
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })
    const askedAt = new Date(Date.now() - 1_000)
    const asked = await callToolAsAgent(s, token, "shipping:create_shipment", {
      draft_id: rowA?.document_ref,
      offer_code: offer?.offer_code,
      backend: offer?.backend,
      quoted_price_ttc: (offer?.price_ttc_minor ?? 0) / 100,
      quoted_currency: offer?.currency,
      ...(rowA?.recipient?.phone ? { recipient_phone: rowA.recipient.phone } : {}),
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(200)
    await expect
      .poll(async () => (await approvalsSince(env, orgId, askedAt)).map((a) => a.toolName))
      .toEqual(["shipping:create_shipment"])
    // Nothing bought before the decision (staging may price the offer again, never buy it).
    expect(
      (await dhlRequests(s, token)).filter(
        (r) => r.method === "POST" && r.path.endsWith("/shipments"),
      ),
    ).toHaveLength(0)
    await page.reload()
    await expect(page.getByTestId(`boxtal-prep-ship-approval-${keyA}`)).toBeVisible({
      timeout: 30_000,
    })
    await page.getByTestId(`boxtal-prep-ship-approval-toggle-${keyA}`).click()
    const card = page.getByTestId(`boxtal-prep-ship-approval-card-${keyA}`)
    await expect(card).toContainText("Seller: DHL Express direct")
    await expect(card).toContainText("Duties and taxes: paid by the recipient (DAP)")
    await expect(card).toContainText("Insurance: not insured")
    await clickUncovered(page, page.getByTestId(`boxtal-prep-ship-approve-${keyA}`), "Approve")

    // 6. Approved: one DHL create, the label stored, the row ready to ship with the waybill.
    const awb = "9000000001"
    await expect
      .poll(
        async () =>
          (await dhlRequests(s, token)).filter(
            (r) => r.method === "POST" && r.path.endsWith("/shipments"),
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1)
    await expect
      .poll(
        async () => {
          const got = await toolPost(s, token, "shipping", "get_shipment", { id: awb })
          return got.status === 200 ? got.body.order_status : null
        },
        { timeout: 30_000 },
      )
      .toBe("CONFIRMED")
    const docs = await toolPost(s, token, "shipping", "get_documents", { id: awb })
    const files: unknown[] = Array.isArray(docs.body.files) ? docs.body.files : []
    expect(
      files.some((f) => typeof f === "object" && f !== null && "kind" in f && f.kind === "label"),
      JSON.stringify(docs.body),
    ).toBe(true)
    await page.reload()
    const ready = page.locator('[data-testid^="boxtal-ready-row-"]', { hasText: awb })
    await expect(ready).toBeVisible({ timeout: 30_000 })
    const readyId = ((await ready.getAttribute("data-testid")) ?? "").replace(
      "boxtal-ready-row-",
      "",
    )
    expect(readyId).not.toBe("")

    // 7. Packed: the Shopify order is fulfilled with DHL Express and the waybill number.
    const packedAt = new Date(Date.now() - 1_000)
    await clickUncovered(page, page.getByTestId(`boxtal-ready-packed-${readyId}`), "Packed")
    // Should the org gate fulfilments, the parked request is approved here.
    await page.waitForTimeout(2_000)
    for (const a of await approvalsSince(env, orgId, packedAt)) {
      if (a.toolName === "shopify:fulfillments_create" && a.status === "pending") {
        await decideApproval({ serverUrl: s, token, requestId: a.id, decision: "approve" })
      }
    }
    await expect
      .poll(
        async () =>
          (await shopifyRequests(s, token)).filter((r) => r.operation === "FulfillmentCreateV2")
            .length,
        { timeout: 60_000 },
      )
      .toBe(1)
    const create = (await shopifyRequests(s, token)).find(
      (r) => r.operation === "FulfillmentCreateV2",
    )
    const variables: unknown = JSON.parse(create?.body ?? "{}").variables
    const tracking =
      typeof variables === "object" && variables !== null && "fulfillment" in variables
        ? JSON.stringify(variables.fulfillment)
        : ""
    expect(tracking).toContain('"company":"DHL Express"')
    expect(tracking).toContain(`"number":"${awb}"`)
    await expect(page.getByTestId(`boxtal-ready-row-${readyId}`)).toHaveAttribute(
      "data-packed",
      "true",
      { timeout: 30_000 },
    )

    // 8. DHL's daily quota used: the other row keeps Boxtal's offers and says why DHL gave none.
    await setDhlMode(s, token, "quota_429")
    await requote(page, env, token, keyB, (r) =>
      r.quote.offers.every((o) => (o.backend ?? "boxtal") === "boxtal"),
    )
    const rowDisclosure = page.getByTestId(`boxtal-prep-estimate-${keyB}-disclosure`)
    await expect(rowDisclosure).toContainText("DHL Express: daily API quota reached")
    await expect
      .poll(() => lookAtList(page, keyB), { timeout: 30_000 })
      .toEqual(CHEAPEST_FIRST.slice(0, 3))
    await openList(page, keyB)
    const listB = `boxtal-prep-estimate-${keyB}-offer-list`
    await expect(page.getByTestId(`${listB}-disclosure`)).toContainText(
      "DHL Express: daily API quota reached",
    )
    await expect(page.getByTestId(`${listB}-disclosure`)).toHaveAttribute(
      "aria-label",
      "Sellers with no offer",
    )
    await closeList(page, keyB)

    // 9. Add shipment's create button is reachable.
    await page.getByTestId("boxtal-prep-add-shipment").click()
    await expect(page.getByTestId("boxtal-prep-add-shipment-panel")).toBeVisible()
    await expectNotFullyCoveredByDock(
      page,
      page.getByTestId("boxtal-prep-add-submit"),
      "Add shipment's create button",
    )

    // 10. The draft's create button is reachable.
    await page.goto(`http://localhost:${env.ports[1]}/shipping/create/${invoices[1]}`)
    await expect(page.getByTestId("boxtal-create-draft")).toBeVisible({ timeout: 30_000 })
    const getQuotes = page.getByTestId("boxtal-get-quotes")
    if (await getQuotes.isVisible()) await getQuotes.click()
    await expectNotFullyCoveredByDock(
      page,
      page.getByTestId("boxtal-create-submit"),
      "the draft's create button",
    )
    await setDhlMode(s, token, "ok")
  })
})
