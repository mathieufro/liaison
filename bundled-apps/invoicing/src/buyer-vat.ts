// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Business-buyer guard for intra-EU documents. An EU issuer selling to a buyer in ANOTHER member
// state charges no VAT when the buyer is a business (reverse charge, the buyer's VAT number on the
// document) and the destination's VAT when it is a consumer (OSS). The only input that tells the
// two apart is `counterparty.vat_id`, and an agent that leaves it out turns a business sale into a
// consumer sale with VAT nobody owes. So the server never takes a missing VAT number on trust, and
// never takes the agent's word that the buyer is a consumer either:
//
//   - a supplied VAT number is checked against VIES (a short deadline, once per number and minute):
//     only a number VIES confirms for the buyer's member state earns the reverse charge. Invalid
//     and another member state's number are refused. While VIES cannot be reached, a confirmation
//     VIES gave for this buyer within VIES_CONFIRMATION_REUSE_DAYS still stands
//     (vies-confirmation.ts); without one, issuing an invoice is refused with "retry in a few
//     minutes", while a draft, an edit, a quote or a proforma goes on and says the number is not
//     confirmed yet (the invoice checks it again). Only a real outage waits like that: a number
//     VIES rejects as written (`vat_id_malformed`) is refused, and a server that cannot reach VIES
//     at all (`vies_no_egress`) refuses the invoice with what an admin opens (viesFailureKind).
//     A VIES-registered name that does not match the buyer is flagged on the approval card;
//   - the org's own data is ALWAYS searched for signs the buyer is a business (earlier documents
//     for the same contact, email or address, however the address is written; the buyer's Shopify
//     orders and customer record by email, by those documents' order numbers, by name and by
//     postcode and street; the buyer's kind and legal form), with bounded, indexed, newest-first
//     queries and capped, short-deadline Shopify reads. ANY match is evidence: it refuses a
//     consumer document. A Shopify read that fails leaves the status "NOT verified": a person
//     decides, never a silent consumer document;
//   - a VAT number on record by a STRONG match (same contact, same Shopify customer, same full
//     address with a compatible name) is filled in; a weaker match (email only, street only) is
//     only offered as a candidate, never filled in silently;
//   - with no VAT number, business evidence refuses the call, naming the evidence and where to
//     find the number;
//   - `buyer_is_consumer: true` is refused outright when a VAT number is on record for the buyer,
//     and with any other business evidence it FORCES a human approval card that lists the evidence
//     (`consumer_override_evidence`), on every tool.
//
// Read-only (lookups and one VIES call), so the stage-time preflights and the executed handlers
// call the same function and can never disagree.

import { refuseTool, type ToolRefusal } from "@liaison/app-sdk"
import { addressMatch, addressParts, normaliseAddress } from "./address-match"
import type { CrossAppExecuteTool } from "./cross-app"
import { isUuid, type ReadsFetch, settingsIssuerProfileList, vatValidate } from "./reads"
import { isEuCountry } from "./tax"
import {
  forgetViesConfirmation,
  storedViesConfirmation,
  type ViesForgetDb,
} from "./vies-confirmation"

/** The `documents` row fields the evidence search reads. */
interface PriorDocumentRow {
  id?: unknown
  number?: unknown
  type?: unknown
  status?: unknown
  counterparty_contact_id?: unknown
  counterparty_name?: unknown
  counterparty_email?: unknown
  counterparty_address?: unknown
  counterparty_vat_id?: unknown
  counterparty_country?: unknown
  tax_treatment?: unknown
  tax_total_minor?: unknown
  grand_total_minor?: unknown
  external_refs?: unknown
}

export interface BuyerVatCtx {
  db: {
    findMany(
      entity: string,
      opts?: {
        where?: Record<string, unknown>
        orderBy?: Record<string, "asc" | "desc">
        limit?: number
      },
    ): Promise<unknown[]>
  }
  executeTool?: CrossAppExecuteTool
  fetch?: ReadsFetch
}

export interface BuyerVatInput {
  issuerCountry: string | null | undefined
  /** The tax destination (tax_country, else country). */
  taxCountry: string | null | undefined
  counterparty: {
    contact_id?: string | null
    legal_name?: string | null
    email?: string | null
    address?: string | null
    vat_id?: string | null
    customer_kind?: string | null
  }
  buyerIsConsumer?: boolean | null
  /** The document being edited, left out of its own evidence. */
  excludeDocumentId?: string | null
  /**
   * An invoice is being issued: a VAT number neither VIES nor a recent stored confirmation can
   * confirm (VIES unreachable) is refused with `vies_unavailable`. Otherwise (a draft, an edit, a
   * quote, a proforma) it goes on with `vies: "unconfirmed"`, and the invoice checks it again.
   */
  issuing?: boolean
}

/** What the approval card says about the buyer's VAT status. */
export interface BuyerVatFacts {
  /** True when the sale is intra-EU cross-border (the business/consumer question applies). */
  applies: boolean
  /** The VAT number the document carries (as supplied, or filled from an earlier document). */
  vat_id: string | null
  vat_id_source: "caller" | "prior_document" | null
  /** The earlier document the VAT number was taken from. */
  prior_document_number: string | null
  /** valid: VIES confirmed it (now, or on `vies_confirmed_at` while VIES is unreachable);
   *  unconfirmed: VIES could not be reached and nothing confirmed it before (never on an invoice). */
  vies: "valid" | "unconfirmed" | null
  /** VIES could not be reached: the earlier confirmation that stands in for it (ISO date). */
  vies_confirmed_at: string | null
  vies_name: string | null
  vies_address: string | null
  /** VIES registers the VAT number to a name that shares no word with the buyer's name. */
  vies_name_mismatch: boolean
  buyer_is_consumer: boolean
  /**
   * Business evidence the caller overrode with `buyer_is_consumer: true`, in plain words. Not
   * empty means the call must be decided by a person (every tool parks an approval card listing
   * it), whatever the tool's own gating would say.
   */
  consumer_override_evidence: string[]
  /** VAT numbers found on a weaker match (same email, same street), offered and never filled in. */
  vat_candidates: string[]
  /**
   * Why the business/consumer question could not be fully checked (a Shopify read failed or timed
   * out) while nothing else showed a business. Not null means the card says "business status NOT
   * verified" and a person decides (fail closed), never a silent consumer (OSS) document.
   */
  business_unverified: string | null
}

export type BuyerVatOutcome = { ok: true; facts: BuyerVatFacts } | { ok: false; error: ToolRefusal }

const NONE: BuyerVatFacts = {
  applies: false,
  vat_id: null,
  vat_id_source: null,
  prior_document_number: null,
  vies: null,
  vies_confirmed_at: null,
  vies_name: null,
  vies_address: null,
  vies_name_mismatch: false,
  buyer_is_consumer: false,
  consumer_override_evidence: [],
  vat_candidates: [],
  business_unverified: null,
}

/** True when the agent declared a private consumer against business evidence. */
export function consumerDeclaredAgainstEvidence(
  facts: Partial<Pick<BuyerVatFacts, "consumer_override_evidence">> | null | undefined,
): boolean {
  return (facts?.consumer_override_evidence?.length ?? 0) > 0
}

/**
 * True when the call must be decided by a person: the agent declared a consumer against evidence,
 * or the buyer's business status could not be verified (a Shopify read failed).
 */
export function needsHumanBuyerDecision(
  facts:
    | Partial<Pick<BuyerVatFacts, "consumer_override_evidence" | "business_unverified">>
    | null
    | undefined,
): boolean {
  return consumerDeclaredAgainstEvidence(facts) || !!facts?.business_unverified
}

/** VIES's answer within this deadline, else unavailable. */
export const BUYER_VIES_TIMEOUT_MS = 3000
/** How many earlier documents each lookup reads, newest first. */
const PRIOR_BY_PARTY_LIMIT = 25
const PRIOR_BY_COUNTRY_LIMIT = 200

// Company legal forms across the EU, matched as whole words on the buyer's name.
const LEGAL_FORM_RE =
  /(^|[\s,.(])(sas|sasu|sarl|eurl|sa|sca|snc|sci|gmbh|ag|kg|ohg|ug|srl|s\.r\.l|srls|spa|s\.p\.a|sapa|bv|b\.v|nv|n\.v|vof|bvba|sprl|ltd|limited|plc|llp|oy|oyj|aps|a\/s|asa|sl|s\.l|slu|sp\.? ?z\.? ?o\.? ?o|s\.a|lda|kft|zrt|nyrt|s\.r\.o|sro|d\.o\.o|doo|uab|sia)\.?(?=$|[\s,.)])/i

/** True when a name ends or contains a company legal form ("Studio Rosso SRL", "Kanal GmbH"). */
export function hasCompanyLegalForm(name: string | null | undefined): boolean {
  if (typeof name !== "string" || name.trim() === "") return false
  return LEGAL_FORM_RE.test(name.trim())
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null
}

export type { AddressParts } from "./address-match"
export {
  addressMatch,
  addressParts,
  normaliseAddress,
  sameAddress,
  sameFullAddress,
} from "./address-match"

const NAME_NOISE = new Set([
  "the",
  "and",
  "und",
  "et",
  "di",
  "de",
  "del",
  "della",
  "der",
  "die",
  "das",
  "van",
  "von",
  "les",
  "la",
  "le",
])

/** The words of a name that identify it: no legal form, no short or filler words. */
function nameWords(name: string | null | undefined): string[] {
  return normaliseAddress(name)
    .split(" ")
    .filter((w) => w.length >= 3 && !NAME_NOISE.has(w) && !hasCompanyLegalForm(w))
}

/** Two names that could be the same buyer: they share an identifying word. Unknown is not compatible. */
export function compatibleNames(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const wa = nameWords(a)
  const wb = new Set(nameWords(b))
  return wa.length > 0 && wb.size > 0 && wa.some((w) => wb.has(w))
}

function money(v: unknown): bigint | null {
  if (typeof v === "bigint") return v
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.round(v))
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return BigInt(v.trim())
  return null
}

function docLabel(row: PriorDocumentRow): string {
  const type = str(row.type)?.replace("_", " ") ?? "document"
  const number = str(row.number)
  return number ? `${type} ${number}` : `a ${type} draft`
}

/** A VAT number in one canonical form: no spaces or dots, upper case, with its country prefix. */
function canonicalVat(vat: string, country: string): string {
  const c = vat.replace(/[\s.-]/g, "").toUpperCase()
  return /^[A-Z]{2}/.test(c) ? c : `${country === "GR" ? "EL" : country}${c}`
}

interface VatOnRecord {
  vat: string
  /** Where it was found: a document number, or "Shopify order #1001". */
  from: string
  /** How the record matched the buyer, in words ("the same contact"). */
  how: string
}

interface Evidence {
  lines: string[]
  /** VAT numbers on record by a STRONG match (same contact, same Shopify customer, same full
   *  address with a compatible name), keyed canonically. These may be filled in. */
  strong: Map<string, VatOnRecord>
  /** VAT numbers on a weaker match (same email or same street only): candidates, never filled in. */
  weak: Map<string, VatOnRecord>
  /** Company names on the matching records: the buyer's likely legal entity. */
  companies: Array<{ name: string; from: string }>
  /** Shopify order numbers on the matching earlier documents ("2748"), looked up in Shopify. */
  shopifyOrders: Set<string>
  /** Shopify order numbers of the orders that matched the buyer ("2748"): their own documents are
   *  read too, so a company named on an earlier invoice of that order is known. */
  matchedOrders: Set<string>
  /** Earlier documents already read, by id. */
  seenDocs: Set<string>
  /** Why Shopify could not be checked, when it could not ("Shopify did not answer"). */
  shopifyUnverified: string | null
}

/** Earlier documents for the same buyer: same contact, same email or same address. */
async function priorDocumentEvidence(
  ctx: BuyerVatCtx,
  input: BuyerVatInput,
  ev: Evidence,
): Promise<void> {
  const cp = input.counterparty
  const country = (input.taxCountry ?? "").toUpperCase()
  const email = str(cp.email)
  const emailKey = email?.toLowerCase() ?? null
  const contactId = str(cp.contact_id)
  const rows: PriorDocumentRow[] = []
  const add = (list: unknown[]) => rows.push(...unseen(list, input, ev))
  // Indexed lookups (counterparty_contact_id, counterparty_email, counterparty_country + createdAt),
  // newest first and bounded: the guard runs on interactive tools with a few seconds of budget.
  const newest = { createdAt: "desc" } as const
  // One after the other: they share the handler's database session.
  if (contactId) {
    add(
      await ctx.db.findMany("documents", {
        where: { counterparty_contact_id: contactId },
        orderBy: newest,
        limit: PRIOR_BY_PARTY_LIMIT,
      }),
    )
  }
  if (email) {
    add(
      await ctx.db.findMany("documents", {
        where: { counterparty_email: email },
        orderBy: newest,
        limit: PRIOR_BY_PARTY_LIMIT,
      }),
    )
    if (emailKey && emailKey !== email) {
      add(
        await ctx.db.findMany("documents", {
          where: { counterparty_email: emailKey },
          orderBy: newest,
          limit: PRIOR_BY_PARTY_LIMIT,
        }),
      )
    }
  }
  // The address match needs the destination's documents; only read them when there is an address.
  if (country && str(cp.address)) {
    add(
      await ctx.db.findMany("documents", {
        where: { counterparty_country: country },
        orderBy: newest,
        limit: PRIOR_BY_COUNTRY_LIMIT,
      }),
    )
  }
  considerPriorRows(rows, input, ev, null)
}

/** The rows not read yet (and not the document being edited), marked read. */
function unseen(list: unknown[], input: BuyerVatInput, ev: Evidence): PriorDocumentRow[] {
  const out: PriorDocumentRow[] = []
  for (const r of list as PriorDocumentRow[]) {
    const id = String(r.id ?? "")
    if (id && (ev.seenDocs.has(id) || id === input.excludeDocumentId)) continue
    if (id) ev.seenDocs.add(id)
    out.push(r)
  }
  return out
}

/** The Shopify order number a document records ("2748"): its column, else its external_refs. */
function orderNumberOf(r: PriorDocumentRow & { shopify_order_number?: unknown }): string | null {
  const n =
    str(r.shopify_order_number) ??
    str((r.external_refs as Record<string, unknown> | null)?.shopify_order_number)
  return n ? n.replace(/^#/, "") : null
}

/** Statuses of a document nothing was sold on yet: its amounts are a proposal, not a sale. */
const NOT_ISSUED = new Set(["draft", "pending_approval"])

/** A document that was issued (or imported as issued): only such a document records a sale. */
function issuedDocument(r: PriorDocumentRow): boolean {
  return !NOT_ISSUED.has(str(r.status) ?? "")
}

/** A business sale: a VAT number on the document, a reverse-charge or destination treatment, or no
 *  VAT at all on a sale to the destination country. A draft is no sale: how it is priced proves
 *  nothing about the buyer (a run's own draft is priced by this very check). */
function businessSale(r: PriorDocumentRow, country: string): boolean {
  if (!issuedDocument(r)) return !!str(r.counterparty_vat_id)
  const tax = money(r.tax_total_minor)
  const grand = money(r.grand_total_minor)
  const treatment = str(r.tax_treatment)
  const sameDest = str(r.counterparty_country)?.toUpperCase() === country
  return (
    !!str(r.counterparty_vat_id) ||
    treatment === "eu_reverse_charge" ||
    treatment === "eu_destination" ||
    (sameDest && tax === 0n && grand !== null && grand > 0n)
  )
}

/**
 * The documents of the Shopify orders that matched the buyer (by name, address or email) and that
 * no earlier-document lookup already read: an invoice made out to the buyer's company is found
 * through its order even when the agent gave no address or email that matches it. Indexed
 * (shopify_order_number), plus the document number an imported invoice shares with its order;
 * a row counts only when it records that order.
 */
async function orderDocumentEvidence(
  ctx: BuyerVatCtx,
  input: BuyerVatInput,
  ev: Evidence,
): Promise<void> {
  const orders = [...ev.matchedOrders]
    .filter((n) => !ev.shopifyOrders.has(n))
    .slice(0, MAX_PRIOR_SHOPIFY_ORDERS)
  for (const n of orders) {
    const rows: PriorDocumentRow[] = []
    for (const where of [
      { shopify_order_number: n },
      { shopify_order_number: `#${n}` },
      { number: n },
    ]) {
      const found = (await ctx.db.findMany("documents", {
        where,
        orderBy: { createdAt: "desc" },
        limit: 5,
      })) as PriorDocumentRow[]
      rows.push(
        ...unseen(
          found.filter((r) => orderNumberOf(r) === n),
          input,
          ev,
        ),
      )
    }
    considerPriorRows(rows, input, ev, n)
  }
}

/**
 * Earlier documents as evidence. `viaOrder` is the Shopify order number the rows were found
 * through (the order matched the buyer); null for rows found by contact, email or address.
 */
function considerPriorRows(
  rows: PriorDocumentRow[],
  input: BuyerVatInput,
  ev: Evidence,
  viaOrder: string | null,
): void {
  const cp = input.counterparty
  const country = (input.taxCountry ?? "").toUpperCase()
  const emailKey = str(cp.email)?.toLowerCase() ?? null
  const contactId = str(cp.contact_id)
  for (const r of rows) {
    if (r.type === "purchase_order") continue
    const name = str(r.counterparty_name)
    const address = addressMatch(cp.address, str(r.counterparty_address))
    const byContact = contactId !== null && str(r.counterparty_contact_id) === contactId
    const byFullAddress = address === "full" && compatibleNames(cp.legal_name, name)
    const byEmail = emailKey !== null && str(r.counterparty_email)?.toLowerCase() === emailKey
    // ANY match is evidence (it refuses a consumer document); only a strong one fills in a VAT number.
    if (!byContact && !byFullAddress && !byEmail && address === null && viaOrder === null) continue
    const how = byContact
      ? "the same contact"
      : byFullAddress
        ? "the same address and name"
        : byEmail
          ? "the same email"
          : address === "full"
            ? "the same address"
            : address === "street"
              ? "the same street"
              : `the same Shopify order #${viaOrder}`
    const label = docLabel(r)
    // The buyer's company: a legal form in the name, or another name than the buyer's on a
    // business sale ("Bottega Notturna" invoiced with no VAT to the address of "Lucia Ferro").
    const company =
      name &&
      (hasCompanyLegalForm(name) ||
        (businessSale(r, country) && !compatibleNames(cp.legal_name, name)))
        ? name
        : null
    if (company && !ev.companies.some((c) => c.name === company))
      ev.companies.push({ name: company, from: label })
    const shopifyOrder = orderNumberOf(r)
    if (shopifyOrder && ev.shopifyOrders.size < MAX_PRIOR_SHOPIFY_ORDERS)
      ev.shopifyOrders.add(shopifyOrder)
    const to = company ? `, to the company "${company}"` : name ? `, to "${name}"` : ""
    const vat = str(r.counterparty_vat_id)
    if (vat) {
      const key = canonicalVat(vat, country)
      const rec: VatOnRecord = { vat, from: str(r.number) ?? label, how }
      const target = byContact || byFullAddress ? ev.strong : ev.weak
      if (!target.has(key)) target.set(key, rec)
      ev.lines.push(`${label} (${how}${to}) carries the buyer VAT number ${vat}`)
      continue
    }
    const treatment = str(r.tax_treatment)
    const tax = money(r.tax_total_minor)
    const grand = money(r.grand_total_minor)
    // No VAT on a sale to the same destination country: only a business buyer gets that.
    const sameDest = str(r.counterparty_country)?.toUpperCase() === country
    const zeroTaxSale = sameDest && tax === 0n && grand !== null && grand > 0n
    const order = shopifyOrder ? `, Shopify order ${shopifyOrder}` : ""
    // A draft records what someone typed about the buyer (its VAT number above, a company name
    // below), never a sale: its tax treatment and amounts are no evidence.
    const issued = issuedDocument(r)
    if (
      issued &&
      (treatment === "eu_reverse_charge" || treatment === "eu_destination" || zeroTaxSale)
    ) {
      ev.lines.push(
        `${label} (${how}${to}${order}) was issued WITHOUT VAT (${treatment ?? "no tax"}, ${tax === 0n ? "zero VAT" : "no VAT line"}): a business sale`,
      )
    } else if (company) {
      ev.lines.push(
        `${label} (${how}) ${issued ? "was issued" : "is made out"} to the company "${company}" (legal form in its name)`,
      )
    }
    // A document WITH VAT to a person's name is a consumer sale: no evidence either way.
  }
}

interface ShopifyOrderHit {
  id?: unknown
  title?: unknown
  attributes?: {
    email?: unknown
    tags?: unknown
    totalTax?: unknown
    totalAmount?: unknown
    taxExempt?: unknown
    customerTaxExempt?: unknown
    euDestination?: unknown
    shippingCountryCode?: unknown
    shippingAddress1?: unknown
    shippingZip?: unknown
    shippingCity?: unknown
    customer?: {
      id?: unknown
      firstName?: unknown
      lastName?: unknown
      email?: unknown
      taxExempt?: unknown
    } | null
    b2bCompany?: { name?: unknown; taxRegistrationId?: unknown } | null
  }
}

interface ShopifyCustomerHit {
  id?: unknown
  title?: unknown
  attributes?: {
    email?: unknown
    firstName?: unknown
    lastName?: unknown
    tags?: unknown
    taxExempt?: unknown
    companies?: unknown
    defaultAddress?: {
      address1?: unknown
      city?: unknown
      zip?: unknown
      countryCode?: unknown
    } | null
  }
}

/** Each Shopify lookup's deadline: the store answers within it or the check reads "not verified". */
export const SHOPIFY_LOOKUP_TIMEOUT_MS = 2500
/** At most this many Shopify reads per check, run together, each returning at most SHOPIFY_LOOKUP_LIMIT hits. */
const MAX_SHOPIFY_LOOKUPS = 5
const SHOPIFY_LOOKUP_LIMIT = 5
const MAX_PRIOR_SHOPIFY_ORDERS = 3
const B2B_TAG_RE = /^(b2b|wholesale|business|professional|dealer|reseller|distributor|trade)$/i

/** Every identifying word of the buyer's name is in the other name ("Lucia Ferro" in "Marco Lucia Ferro"). */
export function nameCovers(
  buyer: string | null | undefined,
  other: string | null | undefined,
): boolean {
  const wb = nameWords(buyer)
  const wo = new Set(nameWords(other))
  if (wb.length === 0 || wo.size === 0) return false
  if (wb.length === 1 && wb[0]!.length < 5) return false
  return wb.every((w) => wo.has(w))
}

/** No Shopify to ask (not installed, not connected): no evidence from it, and nothing unverified. */
export function shopifyAbsent(codeAndMessage: string): boolean {
  return /tool_not_found|not_connected|connection_missing|install_metadata_missing|not_installed|no shopify connection|install_metadata row not found/i.test(
    codeAndMessage,
  )
}

/** Quote-free text for a Shopify search term. */
export function shopifyTerm(s: string): string {
  return s.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim()
}

/**
 * The buyer's Shopify orders and customer record, looked up by email, by the order numbers on the
 * matching earlier documents, by the buyer's name and by the shipping postcode and street: a
 * customer who never gave an email is still found. A B2B tag, a tax exemption, a company, or no
 * tax charged on an EU delivery is evidence. The reads are capped (MAX_SHOPIFY_LOOKUPS, run
 * together, SHOPIFY_LOOKUP_LIMIT hits, SHOPIFY_LOOKUP_TIMEOUT_MS each); a read that fails or
 * times out marks the check `shopifyUnverified` (fail closed: a person decides).
 */
async function shopifyEvidence(
  ctx: BuyerVatCtx,
  input: BuyerVatInput,
  ev: Evidence,
): Promise<void> {
  if (!ctx.executeTool) return
  const exec = ctx.executeTool
  const cp = input.counterparty
  const email = str(cp.email)
  const name = str(cp.legal_name)
  const parts = addressParts(cp.address)
  const dest = (input.taxCountry ?? "").toUpperCase()
  const issuer = (input.issuerCountry ?? "").toUpperCase()
  const base = { limit: SHOPIFY_LOOKUP_LIMIT, timeout_ms: SHOPIFY_LOOKUP_TIMEOUT_MS }
  const lookups: Array<{
    tool: "shopify:orders_search" | "shopify:customers_search"
    query: string
  }> = []
  if (email) lookups.push({ tool: "shopify:orders_search", query: `email:"${shopifyTerm(email)}"` })
  if (ev.shopifyOrders.size > 0) {
    lookups.push({
      tool: "shopify:orders_search",
      query: [...ev.shopifyOrders].map((n) => `name:#${shopifyTerm(n)}`).join(" OR "),
    })
  }
  if (name && nameWords(name).length > 0) {
    lookups.push({ tool: "shopify:orders_search", query: `"${shopifyTerm(name)}"` })
    lookups.push({ tool: "shopify:customers_search", query: `"${shopifyTerm(name)}"` })
  }
  if (parts?.postcode && parts.street.length > 0) {
    const word = [...parts.street].sort((a, b) => b.length - a.length)[0]!
    lookups.push({ tool: "shopify:orders_search", query: `${parts.postcode} ${word}` })
  }
  if (lookups.length === 0) return
  let failed: string | null = null
  let absent = 0
  const answers = await Promise.all(
    lookups.slice(0, MAX_SHOPIFY_LOOKUPS).map(async (l) => {
      try {
        const env = await exec(l.tool, { ...base, query: l.query })
        if (env?.status === "completed") {
          const results = (env.result as { results?: unknown } | null)?.results
          return { tool: l.tool, results: Array.isArray(results) ? results : [] }
        }
        const code =
          env?.status === "error"
            ? String(env.error?.code ?? "error")
            : String(env?.status ?? "no answer")
        const message = env?.status === "error" ? String(env.error?.message ?? "") : ""
        if (shopifyAbsent(`${code} ${message}`)) absent++
        else failed ??= code
      } catch (err) {
        const code = String((err as { code?: unknown } | null)?.code ?? "error")
        if (shopifyAbsent(`${code} ${String((err as Error | null)?.message ?? "")}`)) absent++
        else failed ??= code
      }
      return { tool: l.tool, results: [] as unknown[] }
    }),
  )
  if (absent === Math.min(lookups.length, MAX_SHOPIFY_LOOKUPS)) return
  if (failed) ev.shopifyUnverified = `Shopify could not be checked (${failed})`

  const orders = new Map<string, ShopifyOrderHit>()
  const customers = new Map<string, ShopifyCustomerHit>()
  for (const a of answers) {
    for (const hit of a.results as Array<ShopifyOrderHit & ShopifyCustomerHit>) {
      const id = String(hit?.id ?? hit?.title ?? "")
      if (!id) continue
      if (a.tool === "shopify:customers_search") customers.set(id, hit)
      else orders.set(id, hit)
    }
  }
  for (const hit of orders.values()) {
    const a = hit.attributes
    if (!a) continue
    const order = str(hit.title) ?? "an order"
    const customerName = [str(a.customer?.firstName), str(a.customer?.lastName)]
      .filter(Boolean)
      .join(" ")
    const ship = str(a.shippingCountryCode)?.toUpperCase() ?? null
    const shipAddress = [
      str(a.shippingAddress1),
      [str(a.shippingZip), str(a.shippingCity)].filter(Boolean).join(" "),
    ]
      .filter(Boolean)
      .join(", ")
    const orderEmail = str(a.email) ?? str(a.customer?.email)
    const byEmail = !!email && orderEmail?.toLowerCase() === email.toLowerCase()
    const byNumber = ev.shopifyOrders.has(order.replace(/^#/, ""))
    const byAddress = addressMatch(cp.address, shipAddress) !== null
    const byName = nameCovers(name, customerName) && (ship === null || ship === dest)
    if (!byEmail && !byNumber && !byAddress && !byName) continue
    if (/^#?\d+$/.test(order) && ev.matchedOrders.size < MAX_PRIOR_SHOPIFY_ORDERS)
      ev.matchedOrders.add(order.replace(/^#/, ""))
    const how = byEmail
      ? `of ${email}`
      : byNumber
        ? "on the earlier document"
        : byAddress
          ? "to the same address"
          : `of the customer "${customerName}"`
    const tags = Array.isArray(a.tags)
      ? a.tags.filter((t): t is string => typeof t === "string")
      : []
    const b2bTag = tags.find((t) => B2B_TAG_RE.test(t.trim()))
    const company = str(a.b2bCompany?.name)
    const taxId = str(a.b2bCompany?.taxRegistrationId)
    if (taxId) {
      const key = canonicalVat(taxId, dest)
      const rec: VatOnRecord = {
        vat: taxId,
        from: `Shopify order ${order}`,
        how: byEmail ? "the same Shopify customer" : how,
      }
      const target = byEmail ? ev.strong : ev.weak
      if (!ev.strong.has(key) && !target.has(key)) target.set(key, rec)
    }
    if (company && !ev.companies.some((c) => c.name === company))
      ev.companies.push({ name: company, from: `Shopify order ${order}` })
    const signs: string[] = []
    if (b2bTag) signs.push(`tagged "${b2bTag}"`)
    if (company)
      signs.push(`bought by the company "${company}"${taxId ? ` (tax id ${taxId})` : ""}`)
    if (a.taxExempt === true || a.customerTaxExempt === true || a.customer?.taxExempt === true)
      signs.push("tax exempt")
    const tax =
      typeof a.totalTax === "string"
        ? Number(a.totalTax)
        : typeof a.totalTax === "number"
          ? a.totalTax
          : null
    const total =
      typeof a.totalAmount === "string"
        ? Number(a.totalAmount)
        : typeof a.totalAmount === "number"
          ? a.totalAmount
          : null
    if (
      tax === 0 &&
      total !== null &&
      total > 0 &&
      a.euDestination === true &&
      ship !== null &&
      ship !== issuer
    ) {
      signs.push("no VAT charged on an EU delivery")
    }
    if (signs.length > 0) ev.lines.push(`Shopify order ${order} (${how}): ${signs.join(", ")}`)
  }
  for (const hit of customers.values()) {
    const a = hit.attributes
    if (!a) continue
    const customerName =
      [str(a.firstName), str(a.lastName)].filter(Boolean).join(" ") || (str(hit.title) ?? "")
    const d = a.defaultAddress
    const home = d
      ? [str(d.address1), [str(d.zip), str(d.city)].filter(Boolean).join(" ")]
          .filter(Boolean)
          .join(", ")
      : ""
    const country = str(d?.countryCode)?.toUpperCase() ?? null
    const byAddress = addressMatch(cp.address, home) !== null
    const byName = nameCovers(name, customerName) && (country === null || country === dest)
    if (!byAddress && !byName) continue
    const tags = Array.isArray(a.tags)
      ? a.tags.filter((t): t is string => typeof t === "string")
      : []
    const b2bTag = tags.find((t) => B2B_TAG_RE.test(t.trim()))
    const companies = Array.isArray(a.companies)
      ? a.companies
          .map((c) => (typeof c === "string" ? c : str((c as { name?: unknown } | null)?.name)))
          .filter((c): c is string => !!c)
      : []
    const signs: string[] = []
    if (b2bTag) signs.push(`tagged "${b2bTag}"`)
    if (a.taxExempt === true) signs.push("tax exempt")
    if (companies.length > 0) signs.push(`buys for the company "${companies[0]}"`)
    for (const c of companies)
      if (!ev.companies.some((x) => x.name === c))
        ev.companies.push({ name: c, from: `Shopify customer "${customerName}"` })
    if (signs.length > 0)
      ev.lines.push(
        `Shopify customer "${customerName}" (${byAddress ? "the same address" : "the same name"}): ${signs.join(", ")}`,
      )
  }
}

/** A deliberate refusal (refuseTool): the host answers it as a 4xx at warn, never a 500 fault. */
function refuse(code: string, message: string, body?: unknown): BuyerVatOutcome {
  return { ok: false, error: refuseTool(code, message, body ? { body } : {}) }
}

export interface ViesAnswer {
  /**
   * valid / invalid: VIES's answer about the number. unavailable: VIES (or a member state's
   * register behind it) is down or did not answer in time, which passes. rejected: VIES refuses
   * the request as it stands (a malformed number), which asking again never changes. no_egress:
   * this server cannot reach VIES at all (no outbound access), which only an admin changes.
   */
  status: "valid" | "invalid" | "unavailable" | "rejected" | "no_egress"
  name: string | null
  address: string | null
  /** The raw reason VIES could not answer (`vatValidate`'s `error`), when it could not. */
  error?: string | null
}

/** VIES's own outage codes (`userError`): its service or a member state's register is down or
 *  overloaded. Asking again later gets an answer. */
const VIES_OUTAGE_CODES = new Set([
  "MS_UNAVAILABLE",
  "SERVICE_UNAVAILABLE",
  "TIMEOUT",
  "MS_MAX_CONCURRENT_REQ",
  "MS_MAX_CONCURRENT_REQ_TIME",
  "GLOBAL_MAX_CONCURRENT_REQ",
  "GLOBAL_MAX_CONCURRENT_REQ_TIME",
  "SERVER_BUSY",
])

/**
 * What a VIES failure (`vatValidate`'s `error`) means for the sale: an outage that passes
 * (`unavailable`: a timeout or a network error, a 5xx, 408 or 429, a VIES outage code, a garbled
 * answer), or a permanent one asking again never fixes: the request is rejected (`rejected`: a
 * malformed number, any other 4xx, any other VIES code) or VIES cannot be reached from this server
 * at all (`no_egress`: no outbound access, a proxy refusing it, VIES blocking the server's IP).
 */
export function viesFailureKind(error: string): "unavailable" | "rejected" | "no_egress" {
  const e = error.trim()
  if (e === "no_egress") return "no_egress"
  if (e === "invalid_input") return "rejected"
  if (e.startsWith("network_error")) return "unavailable"
  if (e === "envelope_parse_error" || e === "no_body" || e === "parse_error") return "unavailable"
  const http = /^http_(\d{3})$/.exec(e)
  if (http) {
    const code = Number(http[1])
    if (code >= 500 || code === 408 || code === 429) return "unavailable"
    if (code === 401 || code === 403 || code === 407) return "no_egress"
    return "rejected"
  }
  if (e.startsWith("http_")) return "unavailable"
  if (e.startsWith("vies_")) {
    const code = e.slice("vies_".length).toUpperCase()
    if (VIES_OUTAGE_CODES.has(code)) return "unavailable"
    if (code === "IP_BLOCKED") return "no_egress"
    return "rejected"
  }
  return "unavailable"
}

/** How long one VIES answer is reused, so one issue (its preflight, its card, its numbering) asks
 *  VIES once per number. */
export const VIES_ANSWER_TTL_MS = 60_000
/** VIES answers by egress (one per org runtime), by number and member state. */
const viesAnswers = new WeakMap<object, Map<string, { answer: ViesAnswer; at: number }>>()

/** VIES on one VAT number within BUYER_VIES_TIMEOUT_MS: valid, invalid (with VIES's answer) or
 *  unavailable. The same number asked again within VIES_ANSWER_TTL_MS gets the same answer. */
export async function viesCheck(
  ctx: Pick<BuyerVatCtx, "fetch">,
  vat: string,
  taxCountry: string,
): Promise<ViesAnswer> {
  const key = `${vat.replace(/[\s.-]/g, "").toUpperCase()}|${taxCountry}`
  const memo = ctx.fetch ? (viesAnswers.get(ctx.fetch) ?? new Map()) : null
  const hit = memo?.get(key)
  if (hit && Date.now() - hit.at < VIES_ANSWER_TTL_MS) return hit.answer
  const answer = await askVies(ctx, vat, taxCountry)
  if (ctx.fetch && memo) {
    memo.set(key, { answer, at: Date.now() })
    viesAnswers.set(ctx.fetch, memo)
  }
  return answer
}

async function askVies(
  ctx: Pick<BuyerVatCtx, "fetch">,
  vat: string,
  taxCountry: string,
): Promise<ViesAnswer> {
  const compact = vat.replace(/[\s.-]/g, "").toUpperCase()
  // The number's own prefix names its member state (Greece registers as EL); a bare number takes
  // the tax destination's.
  const prefix = /^[A-Z]{2}/.test(compact)
    ? compact.slice(0, 2)
    : taxCountry === "GR"
      ? "EL"
      : taxCountry
  const r = await vatValidate(ctx, {
    country_code: prefix,
    vat_number: compact,
    timeout_ms: BUYER_VIES_TIMEOUT_MS,
  })
  if (r.error)
    return { status: viesFailureKind(r.error), name: null, address: null, error: r.error }
  return { status: r.isValid ? "valid" : "invalid", name: r.name, address: r.address }
}

/** Why a VAT number does not earn the reverse charge, or "valid" when it does. */
export type ReverseChargeVatStanding =
  | "valid"
  | "invalid"
  | "unavailable"
  | "other_country"
  | "rejected"
  | "no_egress"

/**
 * Whether a VAT number earns the 0 % reverse charge to a buyer in `taxCountry`: only a number
 * VIES answers valid, registered in that member state. A number checked for its format only, one
 * VIES says is not valid or could not be asked about, and another member state's number never do:
 * the sale then takes the VAT it would have without one, or waits for a person.
 */
export async function reverseChargeVatStanding(
  ctx: Pick<BuyerVatCtx, "fetch"> & { db?: BuyerVatCtx["db"] & Partial<ViesForgetDb> },
  vat: string | null | undefined,
  taxCountry: string,
  contactId?: string | null,
): Promise<ReverseChargeVatStanding> {
  return (await reverseChargeVatCheck(ctx, vat, taxCountry, contactId)).standing
}

/**
 * The standing, and whether VIES said so now (`vies`) or an earlier confirmation stood in for it
 * while VIES could not be reached (`stored`, with its date). VIES answering "invalid" withdraws
 * every stored confirmation of that number (when `db` can write): a number VIES once confirmed
 * and now refuses never earns the reverse charge again from the store, in the next outage either.
 * Only an outage (`unavailable`) looks at the store: a rejected request or no egress is no outage.
 */
export async function reverseChargeVatCheck(
  ctx: Pick<BuyerVatCtx, "fetch"> & { db?: BuyerVatCtx["db"] & Partial<ViesForgetDb> },
  vat: string | null | undefined,
  taxCountry: string,
  contactId?: string | null,
): Promise<{
  standing: ReverseChargeVatStanding
  from: "vies" | "stored" | null
  vies: ViesAnswer | null
  confirmedAt: Date | null
}> {
  const compact = (vat ?? "").replace(/[\s.-]/g, "").toUpperCase()
  const none = { from: null, vies: null, confirmedAt: null }
  if (!compact) return { standing: "invalid", ...none }
  if (isOtherStatesVat(compact, taxCountry)) return { standing: "other_country", ...none }
  const dest = taxCountry.trim().toUpperCase()
  const v = await viesCheck(ctx, compact, dest)
  if (v.status === "invalid" && ctx.db?.update) {
    await forgetViesConfirmation(ctx.db as ViesForgetDb, compact)
  }
  if (v.status !== "unavailable")
    return { standing: v.status, from: "vies", vies: v, confirmedAt: null }
  const stored = ctx.db ? await storedViesConfirmation(ctx.db, contactId, compact, dest) : null
  return stored
    ? { standing: "valid", from: "stored", vies: v, confirmedAt: stored }
    : { standing: "unavailable", from: null, vies: v, confirmedAt: null }
}

/** A VAT number whose prefix names another member state than the buyer's (Greece is EL). */
export function isOtherStatesVat(vat: string, taxCountry: string): boolean {
  const compact = vat.replace(/[\s.-]/g, "").toUpperCase()
  const dest = taxCountry.trim().toUpperCase()
  return /^[A-Z]{2}/.test(compact) && compact.slice(0, 2) !== (dest === "GR" ? "EL" : dest)
}

/** The facts for a VAT number the document will carry, with what VIES said about it. */
function vatFacts(
  vat: string,
  source: "caller" | "prior_document",
  from: string | null,
  v: ViesAnswer,
  buyerName: string | null | undefined,
  confirmedAt: Date | null = null,
): BuyerVatFacts {
  return {
    ...NONE,
    applies: true,
    vat_id: vat,
    vat_id_source: source,
    prior_document_number: from,
    vies: v.status === "valid" || confirmedAt ? "valid" : "unconfirmed",
    vies_confirmed_at: confirmedAt ? confirmedAt.toISOString().slice(0, 10) : null,
    vies_name: v.name,
    vies_address: v.address,
    // VIES often answers "---" for a name it withholds: only a real name can mismatch.
    vies_name_mismatch:
      v.status === "valid" &&
      nameWords(v.name).length > 0 &&
      !!str(buyerName) &&
      !compatibleNames(buyerName, v.name),
  }
}

/**
 * The refusal of an invoice whose buyer VAT number VIES cannot confirm right now, nothing having
 * confirmed it before: what happened and the two things that work (D348).
 */
export function viesUnavailableWords(vat: string, dest: string, which?: string): string {
  return (
    `VIES, the EU's VAT number service, cannot be reached right now, so ${which ?? "the buyer's VAT number"} ${vat} cannot be confirmed, and the reverse charge (0 % VAT) needs a confirmed number. Nothing was issued and no number was used. ` +
    `Retry in a few minutes (VIES outages are usually short), or issue it now with VAT charged: leave out the VAT number and the buyer is charged ${dest} VAT.`
  )
}

/**
 * VIES rejects the request for this number as it stands (malformed, or a code that asking again
 * never changes): what happened and what works (D348).
 */
export function vatRejectedWords(vat: string, dest: string, error?: string | null): string {
  return (
    `VIES, the EU's VAT number service, rejects the VAT number ${vat} as it is written${error ? ` (${error})` : ""}, so it cannot be confirmed and the reverse charge (0 % VAT) needs a confirmed number. Nothing was issued and no number was used. ` +
    `Correct the number (a ${dest} VAT number starts with ${dest === "GR" ? "EL" : dest}; check it with invoicing__vat_validate), or leave it out so the buyer is charged ${dest} VAT.`
  )
}

/**
 * This server cannot reach VIES at all (no outbound access to ec.europa.eu): waiting never helps,
 * an admin must open it. What happened and what works (D348).
 */
export function viesNoEgressWords(vat: string, dest: string, alternative?: string): string {
  return (
    `This Liaison server cannot reach VIES, the EU's VAT number service (no outbound access to ec.europa.eu), so the buyer's VAT number ${vat} cannot be confirmed, and the reverse charge (0 % VAT) needs a confirmed number. Nothing was issued and no number was used. ` +
    `An admin of the server allows outbound HTTPS to ec.europa.eu (firewall or proxy), after which it is confirmed on the next try${alternative ? `; ${alternative}` : `; or issue it now with VAT charged: leave out the VAT number and the buyer is charged ${dest} VAT`}.`
  )
}

function recordWords(r: VatOnRecord): string {
  return `${r.vat} (on ${r.from}, ${r.how})`
}

/**
 * Decide the buyer's VAT status for an intra-EU document, or refuse the call. See the file header.
 */
export async function checkBuyerVat(
  ctx: BuyerVatCtx,
  input: BuyerVatInput,
): Promise<BuyerVatOutcome> {
  const issuer = (input.issuerCountry ?? "").trim().toUpperCase()
  const dest = (input.taxCountry ?? "").trim().toUpperCase()
  const suppliedVat = str(input.counterparty.vat_id)
  const consumer = input.buyerIsConsumer === true
  if (!isEuCountry(issuer) || !isEuCountry(dest) || issuer === dest) {
    return {
      ok: true,
      facts: {
        ...NONE,
        vat_id: suppliedVat,
        vat_id_source: suppliedVat ? "caller" : null,
        buyer_is_consumer: consumer,
      },
    }
  }
  if (suppliedVat && consumer) {
    return refuse(
      "buyer_status_contradiction",
      `counterparty.vat_id is ${suppliedVat} AND buyer_is_consumer is true. A buyer with a VAT number is a business (reverse charge, no VAT); a consumer has none. Pass one or the other.`,
    )
  }
  if (suppliedVat) {
    // Only a VAT number VIES confirms for the buyer's member state earns the reverse charge.
    if (isOtherStatesVat(suppliedVat, dest)) {
      return refuse(
        "vat_id_unverified",
        `The VAT number ${suppliedVat} is not a number of ${dest}, the buyer's member state, so it cannot carry the reverse charge (0 % VAT). Nothing was created. Pass the buyer's own ${dest} VAT number (check it with invoicing__vat_validate), or remove it so the buyer is charged VAT.`,
      )
    }
    const c = await reverseChargeVatCheck(ctx, suppliedVat, dest, input.counterparty.contact_id)
    const v = c.vies ?? { status: "unavailable", name: null, address: null }
    if (c.standing === "unavailable" && input.issuing) {
      return refuse("vies_unavailable", viesUnavailableWords(suppliedVat, dest))
    }
    if (c.standing === "no_egress" && input.issuing) {
      return refuse("vies_no_egress", viesNoEgressWords(suppliedVat, dest))
    }
    if (c.standing === "rejected") {
      return refuse("vat_id_malformed", vatRejectedWords(suppliedVat, dest, v.error))
    }
    if (v.status === "invalid") {
      return refuse(
        "vat_id_invalid",
        `VIES says the VAT number ${suppliedVat} is NOT valid. Nothing was created. Check the number (an earlier document for this buyer, the buyer's website legal notice or company registry), then call again with the correct counterparty.vat_id. Check a number with invoicing__vat_validate.`,
      )
    }
    return {
      ok: true,
      facts: vatFacts(suppliedVat, "caller", null, v, input.counterparty.legal_name, c.confirmedAt),
    }
  }

  // The evidence search runs whatever the caller says: buyer_is_consumer is a claim to check, not
  // a way around the check.
  const ev: Evidence = {
    lines: [],
    strong: new Map(),
    weak: new Map(),
    companies: [],
    shopifyOrders: new Set(),
    matchedOrders: new Set(),
    seenDocs: new Set(),
    shopifyUnverified: null,
  }
  const kind = str(input.counterparty.customer_kind)
  if (kind && kind !== "individual")
    ev.lines.push(`the counterparty is marked customer_kind "${kind}"`)
  if (hasCompanyLegalForm(input.counterparty.legal_name)) {
    ev.lines.push(
      `the buyer's name "${String(input.counterparty.legal_name).trim()}" is a company legal form`,
    )
  }
  // The earlier documents first: their Shopify order numbers are looked up in Shopify.
  await priorDocumentEvidence(ctx, input, ev)
  await shopifyEvidence(ctx, input, ev)
  // The matched Shopify orders' own documents: the company an earlier invoice was made out to.
  await orderDocumentEvidence(ctx, input, ev)
  const strong = [...ev.strong.values()]
  const weak = [...ev.weak.entries()].filter(([k]) => !ev.strong.has(k)).map(([, r]) => r)

  if (consumer) {
    // A VAT number on record for this very buyer: it is a business, whatever the caller says.
    if (strong.length > 0) {
      const first = strong[0]!
      return refuse(
        "buyer_is_consumer_refused",
        `buyer_is_consumer is true, but this buyer in ${dest} has a VAT number on record: ${strong.map(recordWords).join("; ")}. A buyer with a VAT number is a business: the document must carry it (reverse charge, no VAT). Nothing was created. ` +
          `Next step: confirm the number with invoicing__vat_validate and call again with counterparty.vat_id: "${first.vat}" and without buyer_is_consumer.`,
        { vat_on_record: strong },
      )
    }
    const evidence = [
      ...ev.lines,
      ...weak.map((r) => `VAT number ${recordWords(r)} may be this buyer's`),
    ]
    return {
      ok: true,
      facts: {
        ...NONE,
        applies: true,
        buyer_is_consumer: true,
        consumer_override_evidence: evidence.slice(0, 6),
        vat_candidates: weak.map((r) => r.vat),
        business_unverified: evidence.length === 0 ? ev.shopifyUnverified : null,
      },
    }
  }

  // One VAT number on record by a strong match: fill it in once VIES confirms it.
  if (strong.length === 1) {
    const only = strong[0]!
    const c = await reverseChargeVatCheck(ctx, only.vat, dest, input.counterparty.contact_id)
    const v = c.vies ?? { status: "unavailable", name: null, address: null }
    // VIES unreachable and nothing confirmed the number before: issuing waits for VIES; anything
    // else takes the number on record, said not confirmed yet.
    if (c.standing === "unavailable" && input.issuing) {
      return refuse(
        "vies_unavailable",
        viesUnavailableWords(
          only.vat,
          dest,
          `the VAT number on record for this buyer (on ${only.from})`,
        ),
      )
    }
    if (c.standing === "no_egress" && input.issuing) {
      return refuse("vies_no_egress", viesNoEgressWords(only.vat, dest))
    }
    if (c.standing === "valid" || c.standing === "unavailable" || c.standing === "no_egress") {
      return {
        ok: true,
        facts: vatFacts(
          only.vat,
          "prior_document",
          only.from,
          v,
          input.counterparty.legal_name,
          c.confirmedAt,
        ),
      }
    }
    ev.lines.push(
      c.standing === "other_country"
        ? `the VAT number ${only.vat} on ${only.from} is not a number of ${dest}, the buyer's member state`
        : c.standing === "rejected"
          ? `VIES rejects the VAT number ${only.vat} on ${only.from} as it is written`
          : `the VAT number ${only.vat} on ${only.from} is NOT valid in VIES any more`,
    )
  }
  if (ev.lines.length === 0 && weak.length === 0) {
    return {
      ok: true,
      facts: { ...NONE, applies: true, business_unverified: ev.shopifyUnverified },
    }
  }
  const shown = ev.lines.slice(0, 6)
  const candidates = [...strong, ...weak]
  const entity = ev.companies[0] ?? null
  const lookup = vatLookupCall(
    entity?.name ??
      (hasCompanyLegalForm(input.counterparty.legal_name)
        ? str(input.counterparty.legal_name)
        : null),
    dest,
    input.counterparty.address,
  )
  return refuse(
    "buyer_vat_id_required",
    `This buyer in ${dest} looks like a BUSINESS, but counterparty.vat_id is empty, which would charge ${dest} consumer VAT (OSS) instead of the reverse charge. Nothing was created. ` +
      (shown.length > 0 ? `Evidence: ${shown.join("; ")}. ` : "") +
      (candidates.length > 0
        ? `VAT numbers on record that may be this buyer's (NOT filled in, check they are this company): ${candidates.map(recordWords).join("; ")}. `
        : "") +
      (entity
        ? `The buyer is likely the company "${entity.name}" (the name on ${entity.from})${
            compatibleNames(entity.name, input.counterparty.legal_name)
              ? ""
              : `, not "${str(input.counterparty.legal_name) ?? "the name given"}"`
          }. `
        : "") +
      `Next step: ${lookup.text}. If it finds none, find the buyer's VAT number: on the earlier documents above (invoicing__documents_get), in VIES (invoicing__vat_validate), in the company register, in the customer's website legal notice, or on the Shopify order's company or the buyer's contact record. Then call again with counterparty.vat_id and the company's name as counterparty.legal_name. ` +
      "Only if the user confirms the buyer is a private person, pass buyer_is_consumer: true; a person then approves the document with this evidence in front of them.",
    {
      evidence: shown,
      vat_candidates: candidates.map((r) => r.vat),
      likely_legal_name: entity?.name ?? null,
      next_call: { tool: "invoicing__vat_lookup", params: lookup.params },
    },
  )
}

/** First letter of each word upper case: "torino" -> "Torino". */
function titleCase(s: string): string {
  return s.replace(/(^|\s)(\p{L})/gu, (_m, sp: string, c: string) => sp + c.toUpperCase())
}

/**
 * The exact invoicing__vat_lookup call the refusal names, from what the guard already knows: the
 * likely legal entity, the tax destination and the city and postcode read off the buyer's address.
 */
export function vatLookupCall(
  legalName: string | null,
  country: string,
  address: string | null | undefined,
): { text: string; params: Record<string, string> } {
  const parts = addressParts(address)
  const city = parts?.city ? titleCase(parts.city) : null
  const params: Record<string, string> = {
    ...(legalName ? { legal_name: legalName } : {}),
    country,
  }
  if (city) params.city = city
  if (parts?.postcode) params.postcode = parts.postcode
  const place = [
    `country '${country}'`,
    ...(city ? [`city '${city}'`] : []),
    ...(parts?.postcode ? [`postcode '${parts.postcode}'`] : []),
  ]
  if (!legalName) {
    // No company on record: never a placeholder the agent fills with the person's own name.
    return {
      text:
        `no company name is on record for this buyer: ask the user for the buyer company's legal name (never use the person's name as a company name), ` +
        `then call invoicing__vat_lookup with that legal_name, ${place.join(", ")}`,
      params,
    }
  }
  return {
    text: `call invoicing__vat_lookup with ${[`legal_name '${legalName}'`, ...place].join(", ")}`,
    params,
  }
}

/**
 * Read behind the create-and-issue approval cards (manifest `summarizerContext`): the issuer
 * profiles (as settings_issuer_profile_list returns them) plus the buyer's VAT status this call
 * resolves, so the card states the VAT number it will carry, where it came from and what VIES
 * said. Read-only; a refusal is reported in words, never thrown.
 */
export async function documentsIssuePreview(
  ctx: BuyerVatCtx & Parameters<typeof settingsIssuerProfileList>[0],
  params: {
    issuer_profile_id?: string | null
    counterparty?: unknown
    buyer_is_consumer?: boolean | null
    original_document_id?: string | null
  },
): Promise<{
  items: Record<string, unknown>[]
  buyer: BuyerVatFacts | null
  refusal: string | null
  original?: {
    number: string | null
    issued_at: string | null
    grand_total_minor: string | null
  } | null
}> {
  const { items } = await settingsIssuerProfileList(ctx)
  // A credit note's card names the invoice it reverses by its number and date, never its id.
  if (params.original_document_id) {
    const ref = params.original_document_id
    const [doc] = (await ctx.db.findMany("documents", {
      where: isUuid(ref) ? { id: ref } : { number: ref },
      limit: 1,
    })) as Array<Record<string, unknown>>
    return {
      items,
      buyer: null,
      refusal: null,
      original:
        doc?.type === "invoice"
          ? {
              number: str(doc.number),
              issued_at:
                doc.issued_at instanceof Date ? doc.issued_at.toISOString() : str(doc.issued_at),
              grand_total_minor:
                doc.grand_total_minor == null ? null : String(doc.grand_total_minor),
            }
          : null,
    }
  }
  const live = items.filter((r) => !r.archived_at)
  const issuer = params.issuer_profile_id
    ? live.find((r) => String(r.id) === params.issuer_profile_id)
    : live.length === 1
      ? live[0]
      : undefined
  let cp: Record<string, unknown> | null = null
  if (params.counterparty && typeof params.counterparty === "object")
    cp = params.counterparty as Record<string, unknown>
  else if (typeof params.counterparty === "string") {
    try {
      const parsed: unknown = JSON.parse(params.counterparty)
      if (parsed && typeof parsed === "object") cp = parsed as Record<string, unknown>
    } catch {
      cp = null
    }
  }
  if (!issuer || !cp) return { items, buyer: null, refusal: null }
  const s = (k: string) => (typeof cp?.[k] === "string" ? (cp[k] as string) : null)
  const r = await checkBuyerVat(ctx, {
    issuerCountry: typeof issuer.country === "string" ? issuer.country : null,
    taxCountry: s("tax_country") ?? s("country"),
    counterparty: {
      contact_id: s("contact_id"),
      legal_name: s("legal_name"),
      email: s("email"),
      address: s("address"),
      vat_id: s("vat_id"),
      customer_kind: s("customer_kind"),
    },
    buyerIsConsumer: params.buyer_is_consumer === true,
  })
  return r.ok
    ? { items, buyer: r.facts, refusal: null }
    : { items, buyer: null, refusal: r.error.error.message }
}
