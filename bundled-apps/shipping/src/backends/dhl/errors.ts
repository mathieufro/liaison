// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Express answers in neutral terms (spec "DHL -> neutral errors", A17, A36). The call site
// decides keep-or-release from `kind`; `code` and `message` are what the tool returns.
//
// - Nothing sent (quota refused, meter unreadable, budget spent): never `uncertain`.
// - Transport failure or 5xx: `uncertain` on create (the label may be bought), else upstream.
// - 4xx: each problem entry (the detail, or each `additionalDetails` line when DHL lists several)
//   is classed, and the answer takes the strongest: account > receiver address > ship-from
//   address > Paperless Trade lane (WY) > DDP (DD) > offer > other. The WY lane refusal is
//   returned only when it is the only problem, so the retry without WY runs only when dropping
//   WY can cure the answer.
// - Address refusals are party-aware (A36): only the receiver's address is the customer's
//   (`address`, prep's address fix); any other party's address is our own ship-from setting.
//
// Messages start `DHL Express: ` and carry DHL's text cut to 300 characters; the account number
// is already redacted by the client's errors.

import type { CarrierErrorKind, CarrierOp, NeutralCarrierError } from "../types"
import { DhlApiError, DhlNotSentError, DhlQuotaError, DhlTransportError } from "./client"
import { DhlCreateBudgetError, DhlFieldError, DhlNoAccountPriceError } from "./local-errors"

const PREFIX = "DHL Express: "
const TEXT_MAX = 300
const GENERIC_MULTI = /^Multiple problems found/i

const TOO_LARGE_MESSAGE =
  "DHL Express: DHL's answer was larger than Liaison accepts (1 MB); the label may have been bought. Check MyDHL+ before buying again."

/** DHL codes that refuse an address with no party pointer (UNVERIFIED list, spec). */
const ADDRESS_CODES = new Set(["1001", "3008", "409224511"])
/** DHL codes for a product or date that is not available. */
const OFFER_CODES = new Set(["996", "410138", "8035"])

type Category =
  | { kind: "account" }
  | { kind: "address" }
  | { kind: "sender_address"; field: string }
  | { kind: "plt_lane" }
  | { kind: "ddp" }
  | { kind: "offer" }
  | { kind: "contact"; party: string; field: string }
  | { kind: "other" }

const PRIORITY: Category["kind"][] = [
  "account",
  "address",
  "sender_address",
  "plt_lane",
  "ddp",
  "offer",
  "contact",
  "other",
]

function cut(text: string): string {
  return text.trim().slice(0, TEXT_MAX)
}

function answer(
  kind: CarrierErrorKind,
  code: string,
  message: string,
  status?: number,
): NeutralCarrierError {
  return status === undefined ? { kind, code, message } : { kind, code, message, status }
}

/** DHL codes that refuse the shipper account itself (`Y:9286`). */
const ACCOUNT_CODES = new Set(["8007"])
/** DHL's account-refusal sentences that come without a code (`Y:449`). */
const ACCOUNT_TEXTS = [
  /\baccount number is not found or invalid\b/i,
  /\bshipper account is invalid\b/i,
]

/**
 * An account refusal: a pointer into `#/accounts`, a known account code, or DHL's known
 * account sentence. An entry pointing anywhere else (`#/content/exportDeclaration/...` in 7099)
 * is about that field, whatever words it uses; the word "account" alone (5556 on a pickup) is
 * not enough. UNVERIFIED beyond the YAML examples, pinned by the live run.
 */
export function isAccountRefusal(entry: string): boolean {
  // A JSON pointer, with or without its `#` (never a word/word slash inside prose).
  const pointers = entry.match(/(?:#|\B)\/[A-Za-z][\w/]*/g) ?? []
  if (pointers.some((p) => /^#?\/accounts\b/.test(p))) return true
  if (pointers.length > 0) return false
  const leading = /^\s*(\d+)\s*:/.exec(entry)?.[1] ?? null
  if (leading !== null && ACCOUNT_CODES.has(leading)) return true
  return ACCOUNT_TEXTS.some((t) => t.test(entry))
}

function partyName(details: string): string {
  const p = details.replace(/Details$/, "")
  return p === "receiver" || p === "shipper" ? p : p || "party"
}

function classifyEntry(entry: string): Category {
  if (isAccountRefusal(entry)) return { kind: "account" }
  const address = /\b(\w+Details)\/postalAddress(?:\/(\w+))?/.exec(entry)
  if (address) {
    const party = address[1] ?? ""
    if (party === "receiverDetails") return { kind: "address" }
    return { kind: "sender_address", field: address[2] ?? "postalAddress" }
  }
  const leading = /^\s*(\d+)\s*:/.exec(entry)?.[1] ?? null
  if (leading !== null && ADDRESS_CODES.has(leading)) {
    return /shipper/i.test(entry)
      ? { kind: "sender_address", field: "address" }
      : { kind: "address" }
  }
  const contact = /\b(\w+Details)\/contactInformation\/(phone|email)\b/.exec(entry)
  if (contact)
    return { kind: "contact", party: partyName(contact[1] ?? ""), field: contact[2] ?? "" }
  const bareContact = /#?\/(phone|email)\b/.exec(entry)
  if (bareContact) return { kind: "contact", party: "party", field: bareContact[1] ?? "" }
  if (leading === "7008") {
    const service = /serviceCode\s+'([^']*)'/.exec(entry)?.[1] ?? ""
    if (service === "WY") return { kind: "plt_lane" }
    if (service === "DD") return { kind: "ddp" }
    return { kind: "other" }
  }
  if (leading !== null && OFFER_CODES.has(leading)) return { kind: "offer" }
  return { kind: "other" }
}

/**
 * The problem entries of a 4xx: each listed detail, else the detail itself. One problem DHL
 * repeats (in the detail and the details) counts once, so a lone WY refusal stays alone.
 */
function entriesOf(err: DhlApiError): string[] {
  const raw =
    err.additionalDetails.length > 0 && (GENERIC_MULTI.test(err.detail) || !err.detail)
      ? err.additionalDetails
      : err.additionalDetails.length > 0
        ? [err.detail, ...err.additionalDetails]
        : [err.detail]
  const seen = new Set<string>()
  return raw.filter((entry) => {
    const key = entry.trim()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** DHL's own words for the message: the detail, or the details joined when it is generic. */
function textOf(err: DhlApiError): string {
  if (err.additionalDetails.length > 0 && (GENERIC_MULTI.test(err.detail) || !err.detail)) {
    return err.additionalDetails.join("; ")
  }
  return err.detail || err.title || `HTTP ${err.status}`
}

function classifyRefusal(err: DhlApiError): NeutralCarrierError {
  const entries = entriesOf(err)
  const categories = entries.map(classifyEntry)
  // The WY lane refusal stands only alone: with any other problem, dropping WY cures nothing.
  const usable =
    categories.length > 1
      ? categories.map((c): Category => (c.kind === "plt_lane" ? { kind: "other" } : c))
      : categories
  let best: { category: Category; entry: string } | null = null
  for (const kind of PRIORITY) {
    const i = usable.findIndex((c) => c.kind === kind)
    if (i !== -1) {
      best = { category: usable[i] ?? { kind: "other" }, entry: entries[i] ?? "" }
      break
    }
  }
  const status = err.status
  const all = PREFIX + cut(textOf(err))
  if (!best) return answer("validation", "carrier_invalid", all, status)
  const c = best.category
  switch (c.kind) {
    case "account":
      return answer(
        "account",
        "carrier_account_invalid",
        `${PREFIX}DHL refused the account number: ${cut(best.entry)}`,
        status,
      )
    case "address":
      return answer("address", "address_refused", PREFIX + cut(best.entry), status)
    case "sender_address":
      return answer(
        "validation",
        "sender_address_refused",
        `${PREFIX}DHL refused the ship-from address (${c.field}): fix it in Shipping settings`,
        status,
      )
    case "plt_lane":
      return answer("validation", "plt_lane_refused", PREFIX + cut(best.entry), status)
    case "ddp":
      return answer("validation", "ddp_unavailable", PREFIX + cut(best.entry), status)
    case "offer":
      return answer("validation", "offer_unavailable", PREFIX + cut(best.entry), status)
    case "contact":
      return answer(
        "validation",
        "validation",
        `${PREFIX}DHL refused the ${c.party} ${c.field}: ${cut(best.entry)}`,
        status,
      )
    case "other":
      return answer("validation", "carrier_invalid", all, status)
  }
}

function uncertain(detail: string, status?: number): NeutralCarrierError {
  return answer(
    "uncertain",
    "create_uncertain",
    `${PREFIX}DHL did not confirm the shipment (${cut(detail)}). Check MyDHL+ before buying again, so a second label is not bought.`,
    status,
  )
}

/**
 * Neutral classification of an error thrown by a DHL call during `op`; `null` = not a DHL
 * answer (rethrow unchanged).
 */
export function classifyDhlError(err: unknown, op: CarrierOp): NeutralCarrierError | null {
  if (err instanceof DhlFieldError) return answer("validation", err.code, err.message)
  if (err instanceof DhlNoAccountPriceError) {
    return answer("validation", "carrier_no_account_price", err.message)
  }
  if (err instanceof DhlNotSentError) {
    return answer("upstream", "carrier_unavailable", err.message)
  }
  if (err instanceof DhlCreateBudgetError) {
    return answer("upstream", "create_budget_low", err.message)
  }
  if (err instanceof DhlQuotaError) return answer("quota", "carrier_quota", err.message)
  if (err instanceof DhlTransportError) {
    if (op === "create") {
      if (err.responseTooLarge) return answer("uncertain", "create_uncertain", TOO_LARGE_MESSAGE)
      return uncertain(err.cause.message)
    }
    return answer("upstream", "carrier_unavailable", PREFIX + cut(err.cause.message))
  }
  if (!(err instanceof DhlApiError)) return null
  const status = err.status
  if (status >= 500) {
    if (op === "create") return uncertain(textOf(err), status)
    return answer("upstream", "carrier_unavailable", PREFIX + cut(textOf(err)), status)
  }
  if (status === 401 || status === 403) {
    return answer("auth", "carrier_auth", PREFIX + cut(textOf(err)), status)
  }
  if (status === 429) {
    return answer(
      "quota",
      "carrier_quota",
      `${PREFIX}DHL's daily API quota is reached (${cut(textOf(err))})`,
      status,
    )
  }
  if (status === 404 && (op === "track" || op === "get_order")) {
    return answer("not_found", "not_found", PREFIX + cut(textOf(err)), status)
  }
  if (status >= 400) return classifyRefusal(err)
  return null
}
