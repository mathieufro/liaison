// SPDX-License-Identifier: FSL-1.1-ALv2
//
// P3 T17 (S28): the shipping app on DHL Express alone, through the real kernel, sandbox and host
// fetch, against the DHL mock (apps/api/test-support/harness/dhl-mock-fetch.ts). An org with no
// Boxtal connection and a DHL Express one: `quote` returns DHL offers (no content category
// asked) -> `create_shipment` (gated; approved) -> exactly one `POST /shipments`, whose Basic
// Authorization the host added from the stored connection -> the row is CONFIRMED with the AWB ->
// the label downloads through the files API and `print_pack` returns it -> `cancel_shipment`
// (approved) voids the label locally: no further `/shipments` request, the row is CANCELLED.
// Without the DHL mock in the fetch chain this scenario fails at the quote.
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { api } from "@liaison/test-helpers"
import { decideApproval, waitForApproval } from "../helpers/approvals"
import { installInvoicingApp } from "../invoicing/helpers/install-invoicing-app"
import {
  assertBoxtalBundle,
  BOXTAL_BUNDLE,
  expect,
  INVOICING_BUNDLE,
  test,
} from "./_boxtal-fixtures"
import { installBoxtalApp } from "./helpers/install-boxtal-app"
import { resetMock } from "./helpers/mock-boxtal"

// The inert values the `_test/dhl` connect route stores (dhl-install-routes.ts).
const DHL_KEY = "liaison-e2e-not-a-dhl-key"
const DHL_SECRET = "liaison-e2e-not-a-dhl-secret"

const SENDER = {
  name: "Fabrikam SAS",
  phone: "+33123456789",
  email: "shipping@fabrikam.test",
  street: "12 Rue de la Paix",
  city: "Paris",
  postalCode: "75002",
  countryIsoCode: "FR",
}
const RECIPIENT = {
  name: "Globex US",
  phone: "+12125550001",
  email: "ship@globex.test",
  street: "1 Times Sq",
  city: "New York",
  postalCode: "10036",
  countryIsoCode: "US",
  state: "NY",
}
const LINE = {
  position: 1,
  description: "Kestrel 2 controller",
  quantity: "1",
  unit_price_minor: "25000",
  product_source: "shopify",
  external_id: "VARIANT-DHL",
}
const CUSTOMS = {
  product_source: "shopify",
  external_id: "VARIANT-DHL",
  hs_code: "92071000",
  country_of_origin: "CN",
  customs_description: "Electronic musical instrument controller",
}

interface DhlRecord {
  method: string
  path: string
  authorizationScheme: string | null
  authorizationSha256: string | null
}

function unwrap(body: unknown): Record<string, unknown> {
  const b = typeof body === "object" && body !== null ? { ...body } : {}
  const data = "data" in b ? b.data : undefined
  return typeof data === "object" && data !== null ? { ...data } : b
}

async function toolPost(
  serverUrl: string,
  token: string,
  app: "shipping" | "invoicing",
  tool: string,
  params: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const resp = await api(serverUrl, `/api/apps/${app}/tools/${tool}`, {
    method: "POST",
    token,
    body: { params },
  })
  return { status: resp.status, body: unwrap(resp.body) }
}

async function dhlRequests(serverUrl: string, token: string): Promise<DhlRecord[]> {
  const resp = await api(serverUrl, "/api/_test/dhl/mock/requests", { token })
  const requests = unwrap(resp.body).requests
  return Array.isArray(requests) ? requests : []
}

async function waitFor<T>(what: string, read: () => Promise<T | null>, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const v = await read()
    if (v !== null) return v
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`timed out waiting for ${what}`)
}

/** Run a gated tool as the admin; approve it when it gated. */
async function runApproved(
  serverUrl: string,
  token: string,
  tool: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out = await toolPost(serverUrl, token, "shipping", tool, params)
  expect(out.status, JSON.stringify(out.body)).toBe(200)
  const blocked = out.body.blocked
  if (typeof blocked === "object" && blocked !== null && "approvalRequestId" in blocked) {
    const pending = await waitForApproval({ serverUrl, token, toolPrefix: "shipping:" })
    await decideApproval({ serverUrl, token, requestId: pending.id, decision: "approve" })
  }
  return out.body
}

test.describe("Shipping app: DHL Express alone", () => {
  test("quote, gated create, label, print pack and a local void, all on DHL Express", async ({
    env,
    world,
    qa,
  }) => {
    assertBoxtalBundle()
    expect(existsSync(INVOICING_BUNDLE)).toBe(true)
    const token = qa.admin.token
    const s = env.serverUrl
    const orgId = world.org.id
    await resetMock(s, token)
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })

    // The invoice to ship (US export, profiled line), the app with its sender address.
    const invoicing = await installInvoicingApp({
      serverUrl: s,
      token,
      orgId,
      bundlePath: INVOICING_BUNDLE,
      issuerCountry: "FR",
      additionalContacts: [
        {
          country: "US",
          name: "Globex US",
          email: "globex-dhl@e2e.test",
          customerKind: "business",
        },
      ],
    })
    await installBoxtalApp({
      serverUrl: s,
      token,
      orgId,
      bundlePath: BOXTAL_BUNDLE,
      seedSenderAddress: SENDER,
      seedShippingProfiles: [
        {
          product_source: "shopify",
          product_id: "VARIANT-DHL",
          unit_weight: 0.8,
          solo_length: 30,
          solo_width: 20,
          solo_height: 12,
          content_category: "content:v1:10120",
        },
      ],
    })
    await toolPost(s, token, "invoicing", "hs_codes_assign", CUSTOMS)
    const issue = await api(s, "/api/apps/invoicing/tools/invoice_create_and_issue", {
      method: "POST",
      token,
      body: {
        params: {
          counterparty: {
            contact_id: invoicing.additionalContactIds[0],
            legal_name: "Globex US",
            country: "US",
            vat_id: null,
            address: "1 Times Sq, New York, NY 10036, US",
            email: "globex-dhl@e2e.test",
          },
          issuer_profile_id: invoicing.primaryIssuerProfileId,
          currency: "EUR",
          incoterm: "DAP",
          items: [LINE],
        },
      },
    })
    expect(issue.status, JSON.stringify(issue.body)).toBe(200)
    const issued = unwrap(issue.body)
    const nested = issued.result
    const invoiceId = String(
      issued.document_id ??
        (typeof nested === "object" && nested !== null && "document_id" in nested
          ? nested.document_id
          : ""),
    )
    expect(invoiceId).not.toBe("")

    // DHL Express only: the Boxtal connection goes, the DHL one comes.
    await api(s, "/api/_test/boxtal/disconnect-for-test", {
      method: "POST",
      token,
      body: { orgId },
    })
    const connected = await api(s, "/api/_test/dhl/connect-for-test", {
      method: "POST",
      token,
      body: { orgId },
    })
    expect(connected.status, JSON.stringify(connected.body)).toBe(200)
    // Connecting checks key, secret and account with one rates call from the sender address.
    await waitFor("the connect check", async () => {
      const rates = (await dhlRequests(s, token)).filter((r) => r.path.endsWith("/rates"))
      return rates.length > 0 ? rates : null
    })
    // A US export needs the shipper EORI (A15); DHL already collects daily here.
    const settings = await toolPost(s, token, "shipping", "settings_dhl_set", {
      shipper_eori: "FR12345678900012",
      dhl_pickup_mode: "regular_daily",
    })
    expect(settings.status, JSON.stringify(settings.body)).toBe(200)
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })

    // 1. Quote: DHL offers only.
    const quote = await toolPost(s, token, "shipping", "quote", { draft_id: invoiceId })
    expect(quote.status, JSON.stringify(quote.body)).toBe(200)
    const offers = Array.isArray(quote.body.offers) ? quote.body.offers : []
    const offer = offers.find(
      (o): o is { offer_code: string; price_ttc: number; backend: string } =>
        typeof o === "object" && o !== null && "offer_code" in o && o.offer_code === "P",
    )
    expect(offer, JSON.stringify(quote.body)).toBeTruthy()
    expect(offer?.backend).toBe("dhl_express")

    // 2. The gated create, approved: exactly one POST /shipments, Basic auth added by the host.
    await runApproved(s, token, "create_shipment", {
      draft_id: invoiceId,
      offer_code: "P",
      quoted_price_ttc: offer?.price_ttc,
      recipient_phone: RECIPIENT.phone,
      recipient_address: RECIPIENT,
    })
    const posts = await waitFor("the DHL create", async () => {
      const p = (await dhlRequests(s, token)).filter(
        (r) => r.method === "POST" && r.path.endsWith("/shipments"),
      )
      return p.length > 0 ? p : null
    })
    expect(posts).toHaveLength(1)
    expect(posts[0]?.authorizationScheme).toBe("Basic")
    const basic = `Basic ${Buffer.from(`${DHL_KEY}:${DHL_SECRET}`).toString("base64")}`
    expect(posts[0]?.authorizationSha256).toBe(createHash("sha256").update(basic).digest("hex"))

    // 3. The row is CONFIRMED with the AWB (the mock's first one after its reset).
    const awb = "9000000001"
    const shipment = await waitFor("the confirmed row", async () => {
      const got = await toolPost(s, token, "shipping", "get_shipment", { id: awb })
      return got.status === 200 && got.body.order_status === "CONFIRMED" ? got.body : null
    })
    expect(shipment.carrier_backend).toBe("dhl_express")

    // 4. The label is a stored file: it downloads through the files API, and print_pack serves it.
    const docs = await toolPost(s, token, "shipping", "get_documents", { id: awb })
    const files = Array.isArray(docs.body.files) ? docs.body.files : []
    const label = files.find(
      (f): f is { kind: string; file_id: string } =>
        typeof f === "object" && f !== null && "kind" in f && f.kind === "label",
    )
    expect(label, JSON.stringify(docs.body)).toBeTruthy()
    const download = await api(s, `/api/files/${label?.file_id}/download-url`, { token })
    expect(download.status, JSON.stringify(download.body)).toBe(200)
    const pack = await toolPost(s, token, "shipping", "print_pack", { shipment_id: awb })
    expect(pack.status, JSON.stringify(pack.body)).toBe(200)
    const packed = pack.body.label
    expect(typeof packed === "object" && packed !== null && "file_id" in packed).toBe(true)

    // 5. Cancel, approved: a local void, nothing sent to DHL's /shipments.
    const before = (await dhlRequests(s, token)).filter((r) => r.path.includes("/shipments")).length
    await runApproved(s, token, "cancel_shipment", { id: awb })
    await waitFor("the cancelled row", async () => {
      const got = await toolPost(s, token, "shipping", "get_shipment", { id: awb })
      return got.body.order_status === "CANCELLED" ? got.body : null
    })
    const after = (await dhlRequests(s, token)).filter((r) => r.path.includes("/shipments")).length
    expect(after).toBe(before)
  })
})
