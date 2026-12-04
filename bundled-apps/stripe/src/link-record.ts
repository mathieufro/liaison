// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Which Liaison company and contact a Stripe customer is, kept apart from the mirror.
//
// The link lives on the customer's mirror row (`stripe_customers`), and a
// disconnect removes every mirror row. A person's links (`customer_link`) and
// the match's were then gone: connecting Stripe again imported the customers
// with no link, and nothing could make them again (the match never links an
// existing contact by its unverified email, and a company link has nothing to
// match on). So every link written to a mirror row is also kept here, by the
// Stripe customer id, and the disconnect leaves this table alone. When a
// customer comes back into the mirror with no link, its kept link is put back
// as it was: the same company, contact, method, the person who made it and the
// link it replaced. A link a person removed is kept as removed, so it is not
// put back.

type Obj = Record<string, unknown>

export const LINK_RECORD = "customer_links"

/** The columns of a customer's link, on the mirror row and here alike. */
export const KEPT_LINK_FIELDS = [
  "company_id",
  "contact_id",
  "match_method",
  "match_by",
  "previous_link",
] as const

export interface LinkRecordDb {
  findMany(
    entity: string,
    opts?: { where?: Record<string, unknown>; limit?: number },
  ): Promise<unknown[]>
  insert(entity: string, data: Record<string, unknown>): Promise<{ id: string }>
  update(entity: string, id: string, data: Record<string, unknown>): Promise<void>
}

function keptFields(link: Obj): Obj {
  return Object.fromEntries(
    KEPT_LINK_FIELDS.filter((k) => k in link).map((k) => [k, link[k] ?? null]),
  )
}

async function recordOf(db: LinkRecordDb, stripeId: string): Promise<Obj | undefined> {
  return (
    (await db.findMany(LINK_RECORD, { where: { stripe_id: stripeId }, limit: 1 })) as Obj[]
  )[0]
}

/** Keep the link just written to `stripeId`'s mirror row (only the link columns it names). */
export async function keepLink(db: LinkRecordDb, stripeId: string, link: Obj): Promise<void> {
  const data = keptFields(link)
  if (Object.keys(data).length === 0) return
  for (let attempt = 0; attempt < 2; attempt++) {
    const kept = await recordOf(db, stripeId)
    if (kept) {
      await db.update(LINK_RECORD, String(kept.id), data)
      return
    }
    try {
      await db.insert(LINK_RECORD, { stripe_id: stripeId, ...data })
      return
    } catch (err) {
      // Another write kept this customer's first link at the same moment: update that one.
      if (attempt === 1) throw err
    }
  }
}

/**
 * Put back the kept link of a mirror row that has none (a customer imported again after a
 * reconnect). A row that already carries a link is left as it is. True when a link was put back.
 */
export async function restoreKeptLink(db: LinkRecordDb, row: Obj): Promise<boolean> {
  const stripeId = typeof row.stripe_id === "string" ? row.stripe_id : ""
  if (!stripeId || typeof row.id !== "string") return false
  if (row.company_id != null || row.contact_id != null || row.match_method != null) return false
  const kept = await recordOf(db, stripeId)
  if (!kept || (kept.company_id == null && kept.contact_id == null)) return false
  await db.update("stripe_customers", row.id, keptFields(kept))
  Object.assign(row, keptFields(kept))
  return true
}

/** `restoreKeptLink` for the mirror row of `stripeId`, read fresh. */
export async function restoreKeptLinkOf(db: LinkRecordDb, stripeId: string): Promise<boolean> {
  const row = (
    (await db.findMany("stripe_customers", { where: { stripe_id: stripeId }, limit: 1 })) as Obj[]
  )[0]
  return row ? restoreKeptLink(db, row) : false
}
