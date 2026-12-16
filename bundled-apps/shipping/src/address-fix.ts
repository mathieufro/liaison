// SPDX-License-Identifier: FSL-1.1-ALv2
//
// prep_propose_address_fix: when Boxtal refuses a row's quote because of its address (a postal
// code that does not exist, a postal code and city that do not match, a missing state or
// province...), the agent proposes a corrected address and a person approves it.
//
// Gated with noAutoApprove in the manifest: an agent's call waits for a person, and no
// auto-approve policy can answer it. No address is ever changed without that approval.
//
// The correction is stored on the order's prep state (`prep_order_state.address_fix`), next to
// the address pick, and like the pick it is tied to the address it corrects: once that address
// changes (the order edited in the store, another pick), it no longer applies. Neither the order
// nor the contact is written (the address pick writes neither either). Approving it rebuilds the
// row's draft with the corrected address and quotes the row again.
//
// The preflight refuses what can be refused before anyone is asked, and pins what the card shows
// (`shown_fix`: the address before and after, the changed fields, Boxtal's refusal). The execution
// refuses when the row's address is no longer the one the card showed.
import { ToolError } from "@liaison/app-sdk"
import { normalizeRegion, postalCodeRequired } from "./address"
import {
  ADDRESS_FIX_FIELDS,
  type AddressCheck,
  type AddressFixField,
  type AddressFixFields,
  type AddressFixRecord,
  addressFixOf,
  addressLocationHash,
} from "./address-check"
import { callingUserId, patchCachedRecipient } from "./address-choice"
import type { BoxtalToolCtx } from "./ctx"
import {
  getOrderState,
  orderKeyForDocumentRef,
  parseOrderKey,
  upsertPrepOrderState,
} from "./order-state"
import { requotePrepRow } from "./prep"
import {
  normalizePostalCode,
  ORDER_UNREADABLE_MESSAGE,
  type RecipientAddressInput,
  type ShipmentDraft,
  shipmentDraftCreate,
} from "./shipment"

export type AddressFixInput = Partial<Record<AddressFixField, string | null>>

/** The address fields the card prints, before and after. */
export interface ShownFixAddress {
  name: string | null
  company: string | null
  street: string | null
  city: string | null
  postalCode: string | null
  state: string | null
  countryIsoCode: string | null
}

/** What the approval card shows and the execution is bound to (pinned by the preflight). */
export interface ShownFix {
  before: ShownFixAddress
  after: ShownFixAddress
  changed: AddressFixField[]
  /** Boxtal's refusal: the row's recorded quote error, else the caller's text. */
  refusal: string
  /** The row's address as the card showed it (place and state). */
  hash: string
}

export interface PrepProposeAddressFixInput {
  document_ref: string
  corrected: AddressFixInput
  /** Boxtal's refusal message, as the quote returned it. */
  refusal_reason: string
  /** Pinned by the preflight, whatever the caller sent. */
  shown_fix?: ShownFix | null
}

export interface PrepProposeAddressFixResult {
  ok: true
  order_key: string
  changed: AddressFixField[]
  recipient_address: RecipientAddressInput | null
  address_check: AddressCheck | null
  /** The quote run right after the correction: how many offers, or Boxtal's answer. */
  quote: { offers: number; error: string | null }
}

const STALE_MESSAGE =
  "The row's address changed after this correction was proposed, so it was not applied. Read the row again and propose the correction again if Boxtal still refuses it."

const MAX_REASON = 500

function present(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null
}

function shownOf(a: RecipientAddressInput | null | undefined): ShownFixAddress {
  return {
    name: present(a?.name),
    company: present(a?.company),
    street: present(a?.street),
    city: present(a?.city),
    postalCode: present(a?.postalCode),
    state: present(a?.state),
    countryIsoCode: present(a?.countryIsoCode)?.toUpperCase() ?? null,
  }
}

/** The key the execution compares with the card: the address's place and its state. */
function rowAddressKey(a: RecipientAddressInput): string {
  return `${addressLocationHash(a)}:${present(a.state)?.toUpperCase() ?? ""}`
}

function invalid(message: string, code = "invalid_input"): ToolError {
  return new ToolError(message, { code, retryable: false })
}

/** The document_ref, the corrected fields and the refusal, or the refusal any call gets. */
function parseInput(input: PrepProposeAddressFixInput): {
  documentRef: string
  corrected: AddressFixInput
  reason: string
} {
  const documentRef = present(input?.document_ref)
  if (!documentRef) throw invalid("prep_propose_address_fix needs the row's document_ref.")
  const reason = present(input?.refusal_reason)
  if (!reason) {
    throw invalid(
      "prep_propose_address_fix needs refusal_reason: Boxtal's refusal message, as the quote returned it. A correction is only proposed in answer to a refusal.",
    )
  }
  const corrected = input?.corrected
  if (corrected == null || typeof corrected !== "object" || Array.isArray(corrected)) {
    throw invalid(
      "prep_propose_address_fix needs corrected: the fields to change (street, city, postalCode, state).",
    )
  }
  const keys = Object.keys(corrected)
  const unknown = keys.filter((k) => !(ADDRESS_FIX_FIELDS as readonly string[]).includes(k))
  if (unknown.length > 0) {
    throw invalid(
      `Only street, city, postalCode and state can be corrected (not ${unknown.join(", ")}). The country is never corrected here: another country is another route and another customs declaration.`,
    )
  }
  for (const k of keys) {
    if (present((corrected as Record<string, unknown>)[k]) == null) {
      throw invalid(
        `corrected.${k} is empty. Leave a field out to keep it; a correction never blanks a field.`,
      )
    }
  }
  return { documentRef, corrected, reason: reason.slice(0, MAX_REASON) }
}

/** The prep_order_state row the row's address decisions live on (the same one the draft reads). */
async function addressStateRow(
  ctx: BoxtalToolCtx,
  documentRef: string,
): Promise<{ orderKey: string; fix: AddressFixRecord | null; shopifyOrderId: string | null }> {
  const byProforma = (await ctx.db.findMany("prep_order_state", {
    where: { proforma_document_ref: documentRef },
    limit: 1,
  })) as Array<{ order_key?: string; address_fix?: unknown; shopify_order_id?: string | null }>
  if (byProforma[0]?.order_key) {
    return {
      orderKey: byProforma[0].order_key,
      fix: addressFixOf(byProforma[0].address_fix),
      shopifyOrderId: byProforma[0].shopify_order_id ?? null,
    }
  }
  const orderKey = await orderKeyForDocumentRef(ctx, documentRef)
  const parsed = parseOrderKey(orderKey)
  const row = await getOrderState(ctx, orderKey)
  return {
    orderKey,
    fix: addressFixOf(row?.address_fix),
    shopifyOrderId: parsed?.kind === "order" ? parsed.id : null,
  }
}

/** The card's before/after and the record's fields, from the draft as it reads now. */
function proposal(
  draft: ShipmentDraft,
  corrected: AddressFixInput,
): { before: ShownFixAddress; after: ShownFixAddress; changed: AddressFixField[] } {
  const check = draft.address_check
  if (check?.order_read === "failed") {
    throw new ToolError(ORDER_UNREADABLE_MESSAGE, { code: "order_unreadable", retryable: true })
  }
  const current = draft.recipient_address
  const country = present(current?.countryIsoCode)?.toUpperCase() ?? null
  if (!current || !country) {
    throw invalid(
      "This row has no address to correct yet (no country). Complete the address on the row first.",
      "address_fix_no_address",
    )
  }
  const before = shownOf(current)
  const after: ShownFixAddress = { ...before }
  for (const k of ADDRESS_FIX_FIELDS) {
    const raw = present(corrected[k])
    if (raw == null) continue
    if (k === "postalCode") {
      if (!postalCodeRequired(country)) {
        throw invalid(
          `${country} addresses have no postal code: Boxtal prices the route without one, so there is none to correct.`,
        )
      }
      const normalized = normalizePostalCode(raw, country)
      if (!normalized) {
        throw invalid(`"${raw}" is not a postal code for ${country}.`, "address_fix_invalid")
      }
      after.postalCode = normalized
    } else if (k === "state") {
      const normalized = normalizeRegion(country, raw)
      if (!normalized) {
        throw invalid(`"${raw}" is not a state or province of ${country}.`, "address_fix_invalid")
      }
      after.state = normalized
    } else {
      after[k] = raw
    }
  }
  const changed = ADDRESS_FIX_FIELDS.filter((k) => (after[k] ?? "") !== (before[k] ?? ""))
  if (changed.length === 0) {
    throw invalid(
      "The proposed address is the one the row already ships to: nothing to correct.",
      "address_fix_no_change",
    )
  }
  return { before, after, changed }
}

/** The refusal the card shows: the row's recorded quote error when there is one. */
async function recordedRefusal(ctx: BoxtalToolCtx, documentRef: string): Promise<string | null> {
  try {
    const rows = (await ctx.db.findMany("prep_quote", {
      where: { document_ref: documentRef },
      limit: 1,
    })) as Array<{ quote_error?: string | null }>
    return present(rows[0]?.quote_error)
  } catch {
    return null
  }
}

/**
 * Stage-time preflight (execute-tool.ts): a proposal that could only be refused after a person
 * decided is refused here, with no side effect, and what the card shows is pinned on the call.
 */
export async function prepProposeAddressFixPreflight(
  ctx: BoxtalToolCtx,
  input: PrepProposeAddressFixInput,
): Promise<
  | { ok: true; pinnedParams: { shown_fix: ShownFix } }
  | { error: { code: string; message: string; retryable: boolean } }
> {
  try {
    const { documentRef, corrected, reason } = parseInput(input)
    const draft = await shipmentDraftCreate(ctx, { document_ref: documentRef })
    const { before, after, changed } = proposal(draft, corrected)
    const refusal = (await recordedRefusal(ctx, documentRef)) ?? reason
    return {
      ok: true,
      pinnedParams: {
        shown_fix: {
          before,
          after,
          changed,
          refusal: refusal.slice(0, MAX_REASON),
          hash: rowAddressKey(draft.recipient_address as RecipientAddressInput),
        },
      },
    }
  } catch (err) {
    if (err instanceof ToolError) {
      return { error: { code: err.code, message: err.message, retryable: err.retryable } }
    }
    return {
      error: {
        code: "draft_unresolved",
        message: err instanceof Error ? err.message : String(err),
        retryable: false,
      },
    }
  }
}

export async function prepProposeAddressFix(
  ctx: BoxtalToolCtx,
  input: PrepProposeAddressFixInput,
): Promise<PrepProposeAddressFixResult> {
  const { documentRef } = parseInput(input)
  const shown = input.shown_fix ?? null
  const draft = await shipmentDraftCreate(ctx, { document_ref: documentRef })
  if (draft.address_check?.order_read === "failed") {
    throw new ToolError(ORDER_UNREADABLE_MESSAGE, { code: "order_unreadable", retryable: true })
  }
  // No pinned card: a call nobody saw the correction of. Never applied.
  if (
    !shown ||
    !draft.recipient_address ||
    rowAddressKey(draft.recipient_address) !== shown.hash ||
    !Array.isArray(shown.changed) ||
    shown.changed.length === 0
  ) {
    throw new ToolError(STALE_MESSAGE, { code: "address_fix_stale", retryable: false })
  }

  const state = await addressStateRow(ctx, documentRef)
  // A correction already in force: the new one builds on it, and each field it already corrects
  // keeps the value it corrected (the address underneath still reads that way).
  const active = draft.address_check?.fix && state.fix ? state.fix : null
  const current = draft.recipient_address
  const fields: AddressFixFields = { ...(active?.fields ?? {}) }
  const before: AddressFixRecord["before"] = {
    ...(active?.before ?? {}),
    countryIsoCode: present(current.countryIsoCode)?.toUpperCase() ?? "",
  }
  for (const k of shown.changed) {
    if (!(ADDRESS_FIX_FIELDS as readonly string[]).includes(k)) continue
    const v = present(shown.after?.[k])
    if (!v) continue
    if (fields[k] == null) {
      const was = present(current[k])
      if (was) before[k] = was
    }
    fields[k] = v
  }
  const record: AddressFixRecord = {
    fields,
    before,
    reason: shown.refusal,
    fixed_at: new Date().toISOString(),
    // The approver of an agent's call, else the person whose own click ran it.
    fixed_by: ctx.approval?.approvalDeciderId ?? (await callingUserId(ctx)),
  }
  await upsertPrepOrderState(
    ctx,
    state.orderKey,
    { address_fix: record },
    {
      anchorRef: documentRef,
      ...(state.shopifyOrderId ? { shopifyOrderId: state.shopifyOrderId } : {}),
    },
  )

  // Rebuild with the correction, patch the row's cached recipient, and quote the row again.
  const after = await shipmentDraftCreate(ctx, { document_ref: documentRef })
  await patchCachedRecipient(ctx, documentRef, after)
  const quoted = await requotePrepRow(ctx, documentRef, {
    destination_country: after.recipient_country ?? null,
    parcels: after.parcels,
    category: after.category,
  })
  return {
    ok: true,
    order_key: state.orderKey,
    changed: shown.changed.filter((k) => (ADDRESS_FIX_FIELDS as readonly string[]).includes(k)),
    recipient_address: after.recipient_address ?? null,
    address_check: after.address_check ?? null,
    quote: quoted,
  }
}
