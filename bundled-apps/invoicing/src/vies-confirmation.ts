// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The buyer's last VIES confirmation, kept on its counterparty identity (number, member state,
// when). The reverse charge (0 % VAT) needs a VAT number VIES confirms for the buyer's member
// state; VIES is down now and then, for minutes or hours. A number VIES confirmed for this very
// buyer within VIES_CONFIRMATION_REUSE_DAYS still earns the reverse charge while VIES cannot be
// asked, so an outage never turns a known business buyer into a refusal. VIES answering always
// wins: a number it now says is invalid is invalid, whatever was stored, and that answer withdraws
// every stored confirmation of the number (forgetViesConfirmation), so the next outage cannot
// bring back a confirmation older than VIES's "invalid".

/** How long a VIES confirmation stands in for VIES while VIES cannot be reached. */
export const VIES_CONFIRMATION_REUSE_DAYS = 30
const REUSE_MS = VIES_CONFIRMATION_REUSE_DAYS * 24 * 60 * 60 * 1000

export interface ViesConfirmationDb {
  findMany(
    entity: string,
    opts?: { where?: Record<string, unknown>; limit?: number },
  ): Promise<unknown[]>
}

/** The writes withdrawing a confirmation need. */
export interface ViesForgetDb extends ViesConfirmationDb {
  update(entity: string, id: string, data: Record<string, unknown>): Promise<unknown>
}

type WritableDb = ViesConfirmationDb & {
  insert(entity: string, data: Record<string, unknown>): Promise<unknown>
  update(entity: string, id: string, data: Record<string, unknown>): Promise<unknown>
}

/** A VAT number as VIES and the store compare it: no spaces, dots or dashes, upper case. */
export function compactVat(vat: string | null | undefined): string {
  return (vat ?? "").replace(/[\s.-]/g, "").toUpperCase()
}

/** The buyer's member state as stored (Greece's VAT numbers say EL). */
function stateOf(country: string): string {
  const c = country.trim().toUpperCase()
  return c === "EL" ? "GR" : c
}

function at(v: unknown): Date | null {
  if (v == null || v === "") return null
  const d = v instanceof Date ? v : new Date(String(v))
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * When VIES last confirmed `vat` for this contact in `country`, if that is recent enough to stand
 * in for VIES (VIES_CONFIRMATION_REUSE_DAYS); null otherwise.
 */
export async function storedViesConfirmation(
  db: ViesConfirmationDb,
  contactId: string | null | undefined,
  vat: string,
  country: string,
  now: Date = new Date(),
): Promise<Date | null> {
  if (!contactId) return null
  const [row] = (await db.findMany("counterparty_identities", {
    where: { contact_id: contactId },
    limit: 1,
  })) as Array<Record<string, unknown>>
  if (!row) return null
  if (compactVat(row.vies_vat_id as string | null) !== compactVat(vat)) return null
  if (stateOf(String(row.vies_country ?? "")) !== stateOf(country)) return null
  const confirmed = at(row.vies_confirmed_at)
  if (!confirmed) return null
  const age = now.getTime() - confirmed.getTime()
  return age >= 0 && age <= REUSE_MS ? confirmed : null
}

/**
 * Keep VIES's confirmation of `vat` for this contact (a VAT-registered buyer is a business: a
 * contact with no identity yet gets its derived one). Never touches an existing identity's
 * `changed_at`: the parks that wait on an identity are not re-driven by it.
 */
export async function recordViesConfirmation(
  db: WritableDb,
  input: { contact_id: string; vat: string; country: string; now?: Date },
): Promise<void> {
  const vat = compactVat(input.vat)
  const fields = {
    vies_vat_id: vat,
    vies_country: stateOf(input.country),
    vies_confirmed_at: (input.now ?? new Date()).toISOString(),
  }
  const find = async () =>
    (
      (await db.findMany("counterparty_identities", {
        where: { contact_id: input.contact_id },
        limit: 1,
      })) as Array<Record<string, unknown>>
    )[0]
  const row = await find()
  if (row?.id != null) {
    await db.update("counterparty_identities", String(row.id), fields)
    return
  }
  // No identity yet: the derived one an issue records (identity-derive.ts), with the confirmation.
  try {
    await db.insert("counterparty_identities", {
      contact_id: input.contact_id,
      customer_kind: "business",
      siren: null,
      vat_id: vat,
      source: "derived",
      confirmed_via: null,
      changed_at: new Date().toISOString(),
      ...fields,
    })
  } catch (err) {
    // A concurrent issue recorded the contact's identity between the read and this insert.
    const now = await find()
    if (now?.id == null) throw err
    await db.update("counterparty_identities", String(now.id), fields)
  }
}

/**
 * VIES now says `vat` is invalid: withdraw every stored confirmation of it, whichever buyer it was
 * kept on. Nothing else of the identity changes (nor its `changed_at`).
 */
export async function forgetViesConfirmation(db: ViesForgetDb, vat: string): Promise<void> {
  const compact = compactVat(vat)
  if (!compact) return
  const rows = (await db.findMany("counterparty_identities", {
    where: { vies_vat_id: compact },
    limit: 50,
  })) as Array<Record<string, unknown>>
  for (const row of rows) {
    if (row.id == null || row.vies_confirmed_at == null) continue
    if (compactVat(row.vies_vat_id as string | null) !== compact) continue
    await db.update("counterparty_identities", String(row.id), {
      vies_vat_id: null,
      vies_country: null,
      vies_confirmed_at: null,
    })
  }
}
