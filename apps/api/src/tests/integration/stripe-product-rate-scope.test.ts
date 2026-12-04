// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Remembering a Stripe product's rate is an invoicing settings change (`stripe_product_rates`,
// rlsScope "settings"), on the real sandbox bridge, row-level security and Postgres. A person who
// may issue invoices but not change the settings keeps Stripe's rate on the parked invoice: it
// issues, nothing is remembered, and the answer says why and who can. A person who holds the
// settings scope issues it and the rule is saved. The handler checks the scope before it writes:
// a denied insert would fail the whole call, the invoice included.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { sql } from "~/db"
import { type SystemContext, type UserContext, withRlsContext } from "~/db/rls"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import { registerApps } from "~/modules/apps/runtime"
import { withAppDimensionAliases } from "~/modules/apps/runtime-helpers"
import { createRpcBridge } from "~/modules/apps/sandbox/rpc-bridge"
import { insertSql } from "~/seed/factories/org/test-rows"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import { issuePipelineCtx } from "../../../../../bundled-apps/invoicing/src/__tests__/credit-note-fixtures"
import { onStripeInvoiceFinalized } from "../../../../../bundled-apps/invoicing/src/handlers/stripe-invoice-finalized"
import { finalized } from "../../../../../bundled-apps/invoicing/src/handlers/stripe-money.testkit"
import { deferredTaxOverride } from "../../../../../bundled-apps/invoicing/src/handlers/tax-override"

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..", "..")
const MANIFEST = JSON.parse(
  readFileSync(join(REPO_ROOT, "bundled-apps", "invoicing", "app.manifest.json"), "utf8"),
) as Record<string, unknown>

type Row = Record<string, unknown>
/** The host's whole context: the Stripe issue path and the tax override read the same one. */
type Ctx = Parameters<typeof onStripeInvoiceFinalized>[1] &
  Parameters<typeof deferredTaxOverride>[0]

const BOOKKEEPER = [
  "invoicing:documents:read",
  "invoicing:documents:write",
  "invoicing:settings:read",
]
const SETTINGS_WRITER = [...BOOKKEEPER, "invoicing:settings:write"]

let ORG = ""
let ISSUER = ""
let PERSON = ""

/** A French press subscription Stripe charged at 5.5 % where Liaison's rule says 20 %. */
const press = (id: string) =>
  finalized({
    stripe_invoice_id: id,
    number: `ST-${id}`,
    total_minor: "10550",
    tax_minor: "550",
    lines: [
      {
        description: "Le Journal, monthly",
        quantity: 1,
        unit_amount_excl_minor: "10000",
        tax_rate_bp: 550,
        tax_minor: "550",
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        product_id: "prod_PRESS",
        price_id: "price_PRESS",
      },
    ],
  })

/** The person's RLS actor, aliased for the app as the tool path does (execute-tool `actorForRls`). */
const person = (scopes: string[]) =>
  withAppDimensionAliases(
    { actorType: "user", userId: PERSON, orgId: ORG, scopes, dimensionGrants: {} } as UserContext,
    "invoicing",
  )

/** The Stripe event's run: the system, as the finalized event parks the invoice. */
const SYSTEM_SCOPES = ["invoicing:*"]
const system = (): SystemContext => ({
  actorType: "system",
  orgId: ORG,
  purpose: "job",
  scopes: SYSTEM_SCOPES,
})

/** The app's ctx on `tx`: the real bridge under the RLS of `who` (a person's own click, or the
 *  system's event run), the rest of the issue pipeline and Stripe stubbed. */
function ctxOn(tx: unknown, who: "system" | string[], stripeInvoiceId: string): Ctx {
  const userId = who === "system" ? "system" : PERSON
  const scopes = who === "system" ? SYSTEM_SCOPES : who
  const bridge = createRpcBridge(
    "invoicing",
    userId,
    ORG,
    tx as never,
    MANIFEST as never,
    scopes,
    who === "system" ? "system" : "user",
    undefined,
    { actor: who === "system" ? system() : person(who) },
  ) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
  const call = async (name: string, ...args: unknown[]) => {
    const out = await (bridge[name] as (...a: unknown[]) => Promise<unknown>)(...args)
    return typeof out === "string" ? JSON.parse(out) : out
  }
  const plain = (v: unknown) =>
    JSON.stringify(v ?? {}, (_k, x) => (typeof x === "bigint" ? x.toString() : x))
  return {
    ...issuePipelineCtx({} as never),
    db: {
      findMany: (e: string, o?: unknown) => call("db_findMany", e, plain(o)),
      findOne: (e: string, id: string) => call("db_findOne", e, id),
      insert: (e: string, d: unknown) => call("db_insert", e, plain(d)),
      update: (e: string, id: string, d: unknown) => call("db_update", e, id, plain(d)),
      updateMany: (e: string, o: unknown) => call("db_updateMany", e, plain(o)),
      delete: (e: string, id: string) => call("db_delete", e, id),
      count: (e: string, o?: unknown) => call("db_count", e, plain(o)),
      batch: (s: unknown) => call("db_batch", plain(s)),
    },
    // No renderer here: the document commits without its PDF, which is tried again later.
    pdf: {
      render: async () => {
        throw new Error("no renderer in this test")
      },
    },
    approval: null,
    decideApproval: async () => ({ status: "ok" }),
    getUserId: async () => userId,
    // The person's own click: no agent acts.
    turn: { get: async () => ({ agentId: null }) },
    hasScope: async (scope: string) => (await call("hasScope", scope)) === true,
    emit: async () => {},
    resolveContact: async () => null,
    // Stripe, as it answers for the invoice now.
    executeTool: async (tool: string) =>
      tool === "stripe:invoice_payload"
        ? { status: "completed", result: { invoice: press(stripeInvoiceId) } }
        : { status: "error", error: { code: "absent", message: "absent" } },
  } as unknown as Ctx
}

const as = <T>(who: "system" | string[], stripeInvoiceId: string, fn: (ctx: Ctx) => Promise<T>) =>
  withRlsContext(who === "system" ? system() : person(who), (tx) =>
    fn(ctxOn(tx, who, stripeInvoiceId)),
  )

const rules = async (): Promise<Row[]> => [
  ...(await sql<Row[]>`SELECT stripe_product_ref, tax_rate_bp, liaison_rate_bp, decided_by::text
    FROM app_invoicing.stripe_product_rates WHERE org_id = ${ORG}`),
]
const issued = async (ref: string): Promise<Row[]> => [
  ...(await sql<Row[]>`SELECT number, tax_total_minor::text AS tax FROM app_invoicing.documents
    WHERE org_id = ${ORG} AND type = 'invoice' AND external_ref = ${ref}`),
]

/** Park the invoice on its rate, then decide it with remember_for_product as `scopes`. */
async function parkAndKeepStripesRate(scopes: string[], stripeInvoiceId: string) {
  const parked = await as("system", stripeInvoiceId, (c) =>
    onStripeInvoiceFinalized(press(stripeInvoiceId), c),
  )
  expect(parked.status).toBe("deferred")
  const park = (
    await sql<Row[]>`SELECT id::text, reason FROM app_invoicing.deferred_events
      WHERE org_id = ${ORG} AND event_id = ${`stripe:${stripeInvoiceId}`}`
  )[0]
  expect(park?.reason).toBe("stripe_tax_mismatch")
  return as(scopes, stripeInvoiceId, (c) =>
    deferredTaxOverride(c, {
      deferred_id: String(park?.id),
      mode: "shopify_reported",
      remember_for_product: true,
    }),
  )
}

describe("remembering a Stripe product's rate needs the invoicing settings scope, on Postgres", () => {
  beforeAll(async () => {
    await acquireTestLock()
    process.env.LIAISON_BUNDLED_APPS_FROM_SOURCE = "1"
    ORG = (await createTestOrg()).id
    PERSON = (await minimal.person(ORG, { role: "member" })).id
    await registerApps(
      [
        {
          ...MANIFEST,
          trusted: false,
          _firstParty: true,
          _format: "manifest",
          _bundlePath: join(
            REPO_ROOT,
            "bundled-apps",
            "invoicing",
            String(MANIFEST.version),
            "bundle.js",
          ),
        } as never,
      ],
      ORG,
    )
  }, 120_000)

  beforeEach(async () => {
    for (const t of ["stripe_product_rates", "deferred_events", "stripe_sales", "stripe_streams"])
      await sql.unsafe(`DELETE FROM app_invoicing.${t} WHERE org_id = $1`, [ORG])
    ISSUER = randomUUID()
    await sql.unsafe(
      insertSql("app_invoicing.issuer_profiles", {
        id: ISSUER,
        org_id: ORG,
        legal_name: `Studio ${ISSUER.slice(0, 8)}`,
        country: "FR",
        vat_id: "FR40902000009",
        address: "1 rue de Test, 75011 Paris",
        siren: "902000009",
        legal_form: "SAS",
        share_capital: "10 000",
        rcs_city: "Paris",
        default_currency: "EUR",
        default_language: "en",
        timezone: "Europe/Paris",
      }),
    )
    await sql.unsafe(
      insertSql("app_invoicing.stripe_streams", {
        id: randomUUID(),
        org_id: ORG,
        issuer_profile_id: ISSUER,
        issuer: "liaison",
        stripe_connected: true,
        created_at: new Date(Date.UTC(2026, 10, 1, 9)).toISOString(),
      }),
    )
  })

  afterAll(async () => {
    resetAppRegistries()
    await releaseTestLock()
  })

  it("a person without it issues the invoice at Stripe's rate and is told the rate was not remembered, and why", async () => {
    const res = await parkAndKeepStripesRate(BOOKKEEPER, "in_scope1")
    expect(res).toMatchObject({
      status: "completed",
      remembered: [],
      missing_scope: "invoicing:settings:write",
    })
    expect(String((res as { not_remembered?: string }).not_remembered)).toContain(
      "invoicing settings",
    )
    expect(await issued("stripe:in_scope1")).toMatchObject([{ tax: "550" }])
    expect(await rules()).toEqual([])
  }, 60_000)

  it("a person who holds it issues the invoice and the product's rate is saved", async () => {
    const res = await parkAndKeepStripesRate(SETTINGS_WRITER, "in_scope2")
    expect(res).toMatchObject({
      status: "completed",
      remembered: [{ product_ref: "prod_PRESS", tax_rate_bp: 550, liaison_rate_bp: 2000 }],
    })
    expect(await issued("stripe:in_scope2")).toMatchObject([{ tax: "550" }])
    expect(await rules()).toEqual([
      {
        stripe_product_ref: "prod_PRESS",
        tax_rate_bp: 550,
        liaison_rate_bp: 2000,
        decided_by: PERSON,
      },
    ])
  }, 60_000)
})
