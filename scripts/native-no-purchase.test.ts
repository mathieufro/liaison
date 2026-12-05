// SPDX-License-Identifier: FSL-1.1-ALv2
//
// S14 SWEEP: NO PURCHASE SURFACE FOR LIAISON'S OWN SERVICE IN THE PHONE APPS.
//
// The iOS app carries no Liaison plan, seat, credit top-up, upgrade, billing
// portal or checkout surface or link, and neither does the Android app (App
// Store 3.1.1; the owner's rule: no in-app purchase of any kind). Scoped, not
// generic words: business content (invoice amounts, a Stripe app's MRR, a
// Shopify price, an add-on's own upgrade) is out of scope. What is swept:
//   - the native strings manifest: no key of the cloud-billing namespace and
//     none of the web keys that send the person to Billing or a checkout;
//   - the English text of every native key: no "buy credits", "upgrade your
//     plan", "Billing" page wording;
//   - the app sources (Swift, Kotlin, the shared core): no checkout or billing
//     portal field, no purchase route, no web path of the Plan or Billing pages.
import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = join(import.meta.dir, "..")
const NATIVE = join(ROOT, "apps/native")

/** Web keys a native screen must never show (they offer Billing or paying). */
export const BANNED_KEYS = [
  "cloud-limits.suspended.adminUntil", // "export the data and pay in Billing"
  "cloud-limits.suspended.billing",
]
const BANNED_NAMESPACES = ["cloud-billing."]

/**
 * History words, never an action: the kind of a past row in an admin's credit
 * ledger (core admin/UsageView.kt TransactionKind, "purchases and resets are
 * history, shown as text"). No button, link or price goes with them.
 */
const HISTORY_LABELS = new Set(["kernel.settingsUi.txn.topUp", "kernel.usage.typeTopUp"])

/** Purchase wording for Liaison's own service. */
export const PURCHASE_TEXT =
  /\b(buy|purchase)\b[^.]{0,40}\b(credits?|seats?|plan)\b|\btop[- ]?up\b|\bupgrade (your|the) (plan|workspace|subscription)\b|\bcheckout\b|\bbilling (page|portal|settings)\b|\bin Billing\b/i

/** Source mentions of a purchase field, route or page. */
export const PURCHASE_SOURCE =
  /\b(checkoutUrl|billingPortalUrl|checkout_url|billing_portal_url)\b|\/api\/(cloud\/)?(billing|checkout|plan)\b|\/settings\/(billing|plan)\b|\bBillingClient\b|com\.android\.vending\.BILLING|StoreKit|SKPaymentQueue|Product\.purchase/

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "build" || name === ".gradle" || name.startsWith(".") || name === "DerivedData")
      continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

function englishText(key: string): string | undefined {
  const dot = key.indexOf(".")
  const ns = key.slice(0, dot)
  let node: unknown
  try {
    node = JSON.parse(
      readFileSync(join(ROOT, "packages/shared/src/i18n/locales/en", `${ns}.json`), "utf8"),
    )
  } catch {
    return undefined
  }
  for (const part of key.slice(dot + 1).split(".")) {
    if (node && typeof node === "object" && part in (node as Record<string, unknown>)) {
      node = (node as Record<string, unknown>)[part]
    } else return undefined
  }
  return typeof node === "string" ? node : undefined
}

const keys: string[] = JSON.parse(readFileSync(join(NATIVE, "strings/keys.json"), "utf8")).keys

describe("no purchase surface in the phone apps (S14)", () => {
  it("the native strings hold no billing namespace and no key that offers Billing", () => {
    const hits = keys.filter(
      (k) => BANNED_KEYS.includes(k) || BANNED_NAMESPACES.some((ns) => k.startsWith(ns)),
    )
    expect(hits).toEqual([])
  })

  it("no native string tells the person to buy, top up or upgrade Liaison", () => {
    const hits = keys
      .map((k) => [k, englishText(k)] as const)
      .filter(
        ([k, text]) => text !== undefined && !HISTORY_LABELS.has(k) && PURCHASE_TEXT.test(text),
      )
      .map(([k, text]) => `${k}: ${text}`)
    expect(hits).toEqual([])
  })

  it("no app source names a checkout or billing portal field, a purchase route or a store purchase API", () => {
    const roots = [
      "ios/Liaison",
      "ios/NotificationService",
      "ios/PushShared",
      "android/src/main",
      "core/src/commonMain",
    ]
    const files = roots
      .flatMap((r) => walk(join(NATIVE, r)))
      .filter((f) => /\.(swift|kt|kts|xml|plist|json)$/.test(f))
    expect(files.length).toBeGreaterThan(100)
    const hits = files.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((line, i) =>
          PURCHASE_SOURCE.test(line) ? [`${relative(ROOT, f)}:${i + 1}: ${line.trim()}`] : [],
        ),
    )
    expect(hits).toEqual([])
  })

  it("the patterns catch what they are for (discriminators)", () => {
    expect(PURCHASE_TEXT.test("Buy more credits to keep the assistant running.")).toBe(true)
    expect(
      PURCHASE_TEXT.test("As an admin you can export the data and pay in Billing until May 2."),
    ).toBe(true)
    expect(PURCHASE_TEXT.test("Upgrade your plan to add seats.")).toBe(true)
    expect(PURCHASE_TEXT.test("Your workspace admin can manage this on the web")).toBe(false)
    expect(PURCHASE_TEXT.test("Upgrade available for this app")).toBe(false)
    expect(PURCHASE_SOURCE.test("val url = state.checkoutUrl")).toBe(true)
    expect(PURCHASE_SOURCE.test('open(origin + "/settings/billing")')).toBe(true)
    expect(PURCHASE_SOURCE.test("import StoreKit")).toBe(true)
    expect(PURCHASE_SOURCE.test("invoice.totalAmount")).toBe(false)
  })
})
