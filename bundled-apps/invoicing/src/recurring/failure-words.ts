// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHY A MONTH-END ROW DID NOT ISSUE, IN A PERSON'S WORDS. A refusal's message is written for the
// agent (the next tool to call, its params). A person's line on Home names the customer, the
// amount and the reason in a sentence; the agent's text stays in the event's data for "Ask agent".

/** The reasons a person reads for the refusals a month-end row meets most. */
const PERSON_REASONS: Readonly<Record<string, string>> = {
  buyer_vat_id_required:
    "the customer looks like a business but has no VAT number on record. Add their VAT number, or confirm they are a private person",
  vat_id_unverified:
    "the customer's VAT number is not validated in VIES, so it cannot be invoiced without VAT. Correct the number, or remove it so VAT is charged",
  vat_id_malformed:
    "VIES rejects the customer's VAT number as it is written, so it cannot be invoiced without VAT. Correct the number, or remove it so VAT is charged",
  vies_unavailable:
    "VIES, the EU's VAT number service, could not be reached to confirm the customer's VAT number for the reverse charge. Approve it again in a few minutes",
  vies_no_egress:
    "this server cannot reach VIES, the EU's VAT number service, to confirm the customer's VAT number. An admin allows outbound access to ec.europa.eu, or remove the number so VAT is charged",
  buyer_territory_required: "the customer's territory needs a decision",
  issuer_not_found: "its issuer profile is gone",
  invalid_lines: "a line of the draft is not valid",
  not_found: "the draft is gone",
  already_invoiced: "it was already invoiced",
}

/**
 * A person's sentence for a refusal: the known reason for its code, else the refusal's first
 * sentence when it reads as a person's (no tool name, no instruction to call one).
 */
export function personReason(code: string, message: string): string {
  const known = PERSON_REASONS[code]
  if (known) return known
  const first = (message.split(/(?<=[.!?])\s+/)[0] ?? "").trim().replace(/[.!?]$/, "")
  const agentish = /__|\bcall\b|\bparams?\b|Next step|[a-z]+_[a-z]+\(/i.test(first)
  if (first && !agentish && first.length <= 200) return first
  return "it needs a fix before it can be issued"
}

/** A total in minor units as a person reads it: "1,764.00 EUR". */
export function amountWords(minor: unknown, currency: string): string | null {
  if (minor === null || minor === undefined || minor === "") return null
  let v: bigint
  try {
    v = BigInt(String(minor))
  } catch {
    return null
  }
  const neg = v < 0n
  const a = neg ? -v : v
  const whole = (a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${neg ? "-" : ""}${whole}.${String(a % 100n).padStart(2, "0")} ${currency}`
}
