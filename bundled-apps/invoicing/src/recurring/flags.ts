// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The facts a month-end row shows beside its amounts: whether this period bills what the last one
// billed, whether the last invoice is still unpaid, whether this is the first. Each flag is read
// from stored data with plain comparisons, never from a model.

export interface PreviousInvoice {
  /** The previous period's key, `2026-10`, `2026-Q3` or `2026`. */
  period_key: string | null
  /** What the previous invoice billed, before tax, in minor units. */
  net_minor: bigint
  /** The billed lines' description, quantity, price and rate, in order. */
  lines_signature: string
  payment_status: string | null
  /** The previous invoice's currency, for the amount it names. */
  currency?: string | null
}

export interface CurrentDraft {
  net_minor: bigint
  lines_signature: string
  /** The period the draft bills, so a description that names it reads as it prints. */
  period_key?: string | null
  currency?: string | null
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]

/** How a row names a period: `October`, `Q3 2026`, `2026`. */
export function periodName(periodKey: string | null): string {
  if (!periodKey) return "the last period"
  const month = /^(\d{4})-(\d{2})$/.exec(periodKey)
  if (month) return MONTHS[Number(month[2]) - 1] ?? periodKey
  const quarter = /^(\d{4})-Q([1-4])$/.exec(periodKey)
  if (quarter) return `Q${quarter[2]} ${quarter[1]}`
  return periodKey
}

/** How a line's `{period}` reads: `November 2026`, `Q4 2026`, `2026`. */
export function periodLabel(periodKey: string): string {
  const month = /^(\d{4})-(\d{2})$/.exec(periodKey)
  if (month) return `${MONTHS[Number(month[2]) - 1]} ${month[1]}`
  const quarter = /^(\d{4})-Q([1-4])$/.exec(periodKey)
  if (quarter) return `Q${quarter[2]} ${quarter[1]}`
  return periodKey
}

/** A quantity or an amount as one canonical text, whatever form the store hands it in (`1`, `1.000`). */
function canonicalNumber(v: unknown): string {
  if (v === null || v === undefined || v === "") return ""
  if (typeof v === "bigint") return v.toString()
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return BigInt(v.trim()).toString()
  const n = Number(v)
  return Number.isFinite(n) ? String(n) : String(v)
}

/**
 * One canonical string per line set, so two periods compare by value. A description names its own
 * period (`Retainer November 2026`): given the period the lines bill, that label reads `{period}`
 * again, so the same schedule line compares equal from one period to the next.
 */
export function linesSignature(
  lines: Array<{
    description?: unknown
    quantity?: unknown
    unit_price_minor?: unknown
    tax_rate_bp?: unknown
  }>,
  periodKey?: string | null,
): string {
  const label = periodKey ? periodLabel(periodKey) : null
  return JSON.stringify(
    lines.map((l) => {
      const text = String(l.description ?? "")
      return [
        label ? text.split(label).join("{period}") : text,
        canonicalNumber(l.quantity),
        canonicalNumber(l.unit_price_minor),
        l.tax_rate_bp === null || l.tax_rate_bp === undefined ? null : Number(l.tax_rate_bp),
      ]
    }),
  )
}

type SignatureLine = [string, string, string, number | null]

function signatureLines(signature: string): SignatureLine[] {
  try {
    const parsed = JSON.parse(signature) as unknown
    return Array.isArray(parsed) ? (parsed as SignatureLine[]) : []
  } catch {
    return []
  }
}

/** How a row's amount check starts, so a reader (the panel, the run result) can find it. */
export const AMOUNT_CHECK = "Check the amount: "

/**
 * How far a row's amount may move from the last issued invoice of its schedule before the row asks
 * for a look: five times as much, or a fifth or less. A price rise or a discount stays well inside;
 * a slipped decimal (x10, x100) or a dropped digit is outside.
 */
export const AMOUNT_FAR_RATIO = 5n

function plainMinor(v: bigint, currency: string): string {
  const neg = v < 0n
  const a = neg ? -v : v
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")} ${currency}`
}

/**
 * The row's amount check: "Check the amount: October was 149.00 EUR excl." when this period bills
 * far more or far less than the last issued invoice, else null. Nothing to compare (no previous
 * invoice, a previous one of zero, a row of zero or less, which needs its own fix) is never flagged.
 */
export function amountFarFlag(
  previous: PreviousInvoice | null,
  current: Pick<CurrentDraft, "net_minor">,
): string | null {
  if (!previous || previous.net_minor <= 0n || current.net_minor <= 0n) return null
  const far =
    current.net_minor >= previous.net_minor * AMOUNT_FAR_RATIO ||
    current.net_minor * AMOUNT_FAR_RATIO <= previous.net_minor
  if (!far) return null
  return `${AMOUNT_CHECK}${periodName(previous.period_key)} was ${plainMinor(previous.net_minor, previous.currency ?? "EUR")} excl.`
}

/** Whether a row's note entry compares it with the last invoice, so an edit can work it out again. */
export function isComparisonFlag(flag: string): boolean {
  return (
    flag === "First invoice" ||
    flag.startsWith("Same as ") ||
    flag.startsWith("Changed since ") ||
    flag.endsWith(" is still unpaid") ||
    flag.startsWith(AMOUNT_CHECK)
  )
}

/** A line as a change names it: its description, with the period it bills, cut short. */
function lineName(description: string, periodKey: string | null | undefined): string {
  const text = description
    .split("{period}")
    .join(periodKey ? periodLabel(periodKey) : "")
    .replace(/\s+/g, " ")
    .trim()
  return `"${text.length > 40 ? `${text.slice(0, 39)}…` : text || "a line"}"`
}

function rateWords(bp: number | null): string {
  return bp === null ? "no rate" : `${bp / 100}%`
}

/**
 * What changed since the last invoice, in words a person checks against the draft: the amount
 * before tax, then each line added, removed or changed (its text, quantity, price or VAT rate).
 * Empty when the two bill the same.
 */
export function changeWords(previous: PreviousInvoice, current: CurrentDraft): string[] {
  const currency = current.currency ?? previous.currency ?? "EUR"
  const words: string[] = []
  const lineWords = lineChanges(previous, current, currency)
  // One line changed says the amount by itself; several, or none (the same lines at another
  // amount), say it too.
  if (previous.net_minor !== current.net_minor && lineWords.length !== 1)
    words.push(
      `amount was ${plainMinor(previous.net_minor, currency)}, now ${plainMinor(current.net_minor, currency)} excl.`,
    )
  words.push(...lineWords.slice(0, 2))
  if (lineWords.length > 2)
    words.push(`${lineWords.length - 2} more line change${lineWords.length === 3 ? "" : "s"}`)
  return words
}

function lineChanges(previous: PreviousInvoice, current: CurrentDraft, currency: string): string[] {
  const before = signatureLines(previous.lines_signature)
  const after = signatureLines(current.lines_signature)
  const lineWords: string[] = []
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const was = before[i]
    const now = after[i]
    if (!was && now) lineWords.push(`line added: ${lineName(now[0], current.period_key)}`)
    else if (was && !now) lineWords.push(`line removed: ${lineName(was[0], previous.period_key)}`)
    else if (was && now) {
      const name = lineName(now[0], current.period_key)
      // A text that reads the same printed is the same, whatever period it names.
      if (was[0] !== now[0] && lineName(was[0], previous.period_key) !== name)
        lineWords.push(`line ${lineName(was[0], previous.period_key)} now reads ${name}`)
      if (was[1] !== now[1]) lineWords.push(`quantity of ${name} was ${was[1]}, now ${now[1]}`)
      if (was[2] !== now[2]) {
        const price = (v: string) =>
          /^-?\d+$/.test(v) ? plainMinor(BigInt(v), currency) : v || "no price"
        lineWords.push(`price of ${name} was ${price(was[2])}, now ${price(now[2])}`)
      }
      if (was[3] !== now[3])
        lineWords.push(`VAT rate of ${name} was ${rateWords(was[3])}, now ${rateWords(now[3])}`)
    }
  }
  return lineWords
}

/** The flags of one row, in the order a person reads them. */
export function runItemFlags(previous: PreviousInvoice | null, current: CurrentDraft): string[] {
  if (!previous) return ["First invoice"]
  const name = periodName(previous.period_key)
  const flags: string[] = []
  const changes = changeWords(previous, current)
  // Changed or not is what a person can see: the amount and the lines, never how they are stored.
  flags.push(
    changes.length === 0 ? `Same as ${name}` : `Changed since ${name}: ${changes.join("; ")}`,
  )
  const far = amountFarFlag(previous, current)
  if (far) flags.push(far)
  if (previous.payment_status !== "paid") flags.push(`${name} is still unpaid`)
  return flags
}
