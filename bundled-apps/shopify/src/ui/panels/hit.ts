// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The detail panels read the app's own read tools (`customers_get`, `products_get`, ...), which
// answer a normalized hit: `{ id, entity, title, market, currency, attributes: {...} }`. A panel
// reads one flat record: the attributes, then the hit's own fields on top (they win), so
// `d.title`, `d.email` and `d.variants` read alike.

export type PanelRecord = Record<string, unknown>

export interface Money {
  amount?: string
  currencyCode?: string
}

/** A read tool's hit as one flat record (a record without `attributes` comes back as it is). */
export function flattenHit(raw: unknown): PanelRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const { attributes, ...rest } = raw as PanelRecord
  const attrs =
    attributes && typeof attributes === "object" && !Array.isArray(attributes)
      ? (attributes as PanelRecord)
      : {}
  return { ...attrs, ...rest }
}

/** Tags as a list: Shopify answers an array, older shapes a comma-separated string. */
export function tagList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : []
  return raw.map((t) => String(t).trim()).filter(Boolean)
}

/** A money value: a `{ amount, currencyCode }` object, or a bare amount with the hit's currency. */
export function moneyOf(value: unknown, currency: unknown): Money | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const m = value as Money
    return m.amount ? m : undefined
  }
  if (typeof value === "string" || typeof value === "number") {
    const amount = String(value)
    if (!amount) return undefined
    return { amount, currencyCode: typeof currency === "string" ? currency : undefined }
  }
  return undefined
}

/** The first non-empty string among `values`. */
export function firstText(...values: unknown[]): string | undefined {
  for (const v of values) if (typeof v === "string" && v.trim()) return v
  return undefined
}
