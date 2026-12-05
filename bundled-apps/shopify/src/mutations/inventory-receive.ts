// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `inventory_receive` and `inventory_receive_prepare`: receiving stock with a request the caller can
// keep and send again without ever applying it twice.
//
// Why two steps. Admin API 2026-04 `inventoryAdjustQuantities` takes a `changeFromQuantity` per change
// (compare-and-set against the stored quantity) and an `@idempotent(key:)` directive. Shopify keeps a
// key for 24 hours from the first request and answers a repeat of the SAME key and SAME parameters with
// the first answer, without applying anything again; the same key with other parameters is refused
// (IDEMPOTENCY_KEY_PARAMETER_MISMATCH). Nothing here assumes a key lives longer than 24 hours.
// A caller that must survive a crash (the kernel's table sync job) therefore:
//   1. prepares the request (`inventory_receive_prepare`, read only: resolves the item and location,
//      reads the live quantities, builds the exact input and keys),
//   2. stores it, then sends it (`inventory_receive {request}`),
//   3. after a crash or a lost answer sends the SAME stored request again (`{request, replay:true}`).
// Within 24 hours the replay is answered from Shopify's idempotency cache. Later, the stored
// changeFromQuantity is the second guard: if the first send landed, the quantity has moved and the
// replay is refused as stale. Either way a replay never applies twice. A replay that Shopify refuses as
// stale or as an idempotency mismatch is reported as OUTCOME_UNKNOWN: the first send may have landed,
// so the caller asks a person to check Shopify's inventory history; it never re-reads and re-applies.
// A FIRST send refused as stale applied nothing (QUANTITY_MOVED): prepare again.
//
// Quantities. `delta` is the change of units delivered, `defects` the change of defective units among
// them. One call moves `available` by delta - defects and `damaged` by defects, so on_hand moves by
// delta. Shopify adjusts one quantity name per adjustment, so a call with defects sends two aliased
// `inventoryAdjustQuantities` fields in ONE GraphQL request, each with its own key (`<key>:available`,
// `<key>:damaged`); a replay sends both again and each part dedupes on its own key. A negative delta
// (a reversal) may take available below zero: Shopify allows it and so does this tool.
//
// Never done here: turning tracking on for an untracked item, or stocking an item at a location. Both
// are refused with the fix, for a person to decide.
//
// Sync correlation (table sync rules). A call carrying `syncCorrelation` asks the kernel, right before
// sending, whether the ledger entry it was made for is still current (`kernel:table_sync_check`, see
// SYNC_CHECK_TARGET). A stale one is a no-op (`outcome: "stale"`): the row changed since, and the sync
// job computes the new difference itself.

import { type AppContext, ToolError } from "@liaison/app-sdk"
import { getShopifyClient } from "../lib/get-client"
import { isNotExecutedError } from "../lib/shopify-client"
import {
  emitMutationEvent,
  isRec,
  markExternalEffect,
  type PreflightResult,
  preflightRefusal,
  type ShopClient,
} from "./shared"

// ── Contract ────────────────────────────────────────────────────────────────

/** The kernel tool a call with `syncCorrelation` asks before sending. Contract (implemented by the
 *  kernel's table sync rules): params `SyncCorrelation`, answer `{ current: boolean }`, read only.
 *  `current` is true only when the ledger entry (ruleId, rowId, itemRef) is still `entryId` (the
 *  same entry, not one re-created by a removed or rebaselined rule) at `ledgerVersion`. */
export const SYNC_CHECK_TARGET = "kernel:table_sync_check"

export interface SyncCorrelation {
  /** The ledger entry's own id: a new one once the rule is removed, rebaselined or skipped. */
  entryId: string
  ruleId: string
  rowId: string
  /** `receiveItemRef(inventoryItemId, locationId)`: the item and location the ledger entry moves. */
  itemRef: string
  ledgerVersion: number
}

export type ReceivePartName = "available" | "damaged"

export interface ReceivePart {
  name: ReceivePartName
  delta: number
  /** The quantity of `name` read when the request was prepared (Shopify compare-and-set). */
  changeFromQuantity: number
  /** The part's @idempotent key: `<idempotencyKey>:<name>`. */
  key: string
}

/** A prepared receive: everything the send carries, so a stored copy is resent identically. */
export interface PreparedReceive {
  v: 1
  inventoryItemId: string
  locationId: string
  itemRef: string
  reason: "received"
  referenceDocumentUri: string
  /** The caller's idempotency key the part keys derive from. */
  idempotencyKey: string
  /** The change of units delivered and of defective units it was built from. */
  delta: number
  defects: number
  /** In this order: available first, then damaged; a part whose delta is 0 is left out. */
  parts: ReceivePart[]
}

export interface ReceiveTarget {
  inventoryItemId: string
  locationId: string
  /** The live quantities of the item at the location. */
  current: Record<ReceivePartName, number>
}

export interface ReceiveChange {
  delta: number
  defects: number
  idempotencyKey: string
  referenceDocumentUri: string
}

export type ReceiveResult =
  | {
      outcome: "applied"
      request: PreparedReceive
      /** One adjustment group per part sent. */
      adjustmentGroupIds: string[]
      applied: { available: number; damaged: number; onHand: number }
    }
  | { outcome: "noop"; request: PreparedReceive }
  | { outcome: "stale"; syncCorrelation: SyncCorrelation }

export const MAX_IDEMPOTENCY_KEY = 200

export const receiveItemRef = (inventoryItemId: string, locationId: string): string =>
  `${inventoryItemId}@${locationId}`

// ── Pure builders ───────────────────────────────────────────────────────────

/**
 * PURE. The exact request for receiving `change` on `target`: the parts with their live
 * changeFromQuantity and keys. Parts with a zero delta are left out.
 */
export function buildReceiveRequest(target: ReceiveTarget, change: ReceiveChange): PreparedReceive {
  const parts: ReceivePart[] = []
  const available = change.delta - change.defects
  if (available !== 0) {
    parts.push({
      name: "available",
      delta: available,
      changeFromQuantity: target.current.available,
      key: `${change.idempotencyKey}:available`,
    })
  }
  if (change.defects !== 0) {
    parts.push({
      name: "damaged",
      delta: change.defects,
      changeFromQuantity: target.current.damaged,
      key: `${change.idempotencyKey}:damaged`,
    })
  }
  return {
    v: 1,
    inventoryItemId: target.inventoryItemId,
    locationId: target.locationId,
    itemRef: receiveItemRef(target.inventoryItemId, target.locationId),
    reason: "received",
    referenceDocumentUri: change.referenceDocumentUri,
    idempotencyKey: change.idempotencyKey,
    delta: change.delta,
    defects: change.defects,
    parts,
  }
}

const ADJUST_SELECTION = `inventoryAdjustmentGroup { id reason changes { delta name location { id } } }
    userErrors { field message code }`

const varSuffix = (name: ReceivePartName): string =>
  name === "available" ? "Available" : "Damaged"

/**
 * PURE. The GraphQL document and variables a prepared request sends, built field by field in a fixed
 * order, so a stored copy (whatever key order its storage kept) sends the same bytes every time.
 */
export function receiveMutation(request: PreparedReceive): {
  query: string
  variables: Record<string, unknown>
} {
  const decls: string[] = []
  const fields: string[] = []
  const variables: Record<string, unknown> = {}
  for (const part of request.parts) {
    const s = varSuffix(part.name)
    decls.push(`$input${s}: InventoryAdjustQuantitiesInput!`, `$key${s}: String!`)
    fields.push(
      `${part.name}: inventoryAdjustQuantities(input: $input${s}) @idempotent(key: $key${s}) {\n    ${ADJUST_SELECTION}\n  }`,
    )
    const change: Record<string, unknown> = {
      inventoryItemId: request.inventoryItemId,
      locationId: request.locationId,
      delta: part.delta,
      changeFromQuantity: part.changeFromQuantity,
    }
    // Shopify wants a ledger document for every quantity name but `available`, and refuses one there.
    if (part.name !== "available") change.ledgerDocumentUri = request.referenceDocumentUri
    variables[`input${s}`] = {
      name: part.name,
      reason: request.reason,
      referenceDocumentUri: request.referenceDocumentUri,
      changes: [change],
    }
    variables[`key${s}`] = part.key
  }
  return {
    query: `mutation InventoryReceive(${decls.join(", ")}) {\n  ${fields.join("\n  ")}\n}`,
    variables,
  }
}

// ── Param validation (pure) ─────────────────────────────────────────────────

const fail = (code: string, message: string, retryable = false): ToolError =>
  new ToolError(message, { code, retryable })

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v)
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== ""

function idempotencyKeyOf(v: unknown): string {
  if (!nonEmpty(v)) throw fail("BAD_PARAM", "inventory_receive needs an idempotencyKey.")
  if (v.length > MAX_IDEMPOTENCY_KEY || !/^[\x21-\x7e]+$/.test(v)) {
    throw fail(
      "BAD_PARAM",
      `idempotencyKey must be 1 to ${MAX_IDEMPOTENCY_KEY} printable characters without spaces.`,
    )
  }
  return v
}

/** PURE. The syncCorrelation param, or undefined when absent; throws on a malformed one. */
export function parseSyncCorrelation(v: unknown): SyncCorrelation | undefined {
  if (v === undefined || v === null) return undefined
  if (
    !isRec(v) ||
    !nonEmpty(v.entryId) ||
    !nonEmpty(v.ruleId) ||
    !nonEmpty(v.rowId) ||
    !nonEmpty(v.itemRef) ||
    !isInt(v.ledgerVersion)
  ) {
    throw fail(
      "BAD_PARAM",
      "syncCorrelation must be {entryId, ruleId, rowId, itemRef, ledgerVersion (integer)}.",
    )
  }
  return {
    entryId: v.entryId,
    ruleId: v.ruleId,
    rowId: v.rowId,
    itemRef: v.itemRef,
    ledgerVersion: v.ledgerVersion,
  }
}

/** PURE. A stored request, checked field by field and rebuilt in canonical form. */
export function parsePreparedReceive(v: unknown): PreparedReceive {
  const bad = (why: string): ToolError =>
    fail("BAD_PARAM", `request is not a prepared inventory receive (${why}).`)
  if (!isRec(v) || v.v !== 1) throw bad("version")
  if (!nonEmpty(v.inventoryItemId) || !nonEmpty(v.locationId)) throw bad("item or location")
  if (v.reason !== "received") throw bad("reason")
  if (!nonEmpty(v.referenceDocumentUri)) throw bad("referenceDocumentUri")
  if (!isInt(v.delta) || !isInt(v.defects)) throw bad("delta or defects")
  const idempotencyKey = idempotencyKeyOf(v.idempotencyKey)
  if (!Array.isArray(v.parts)) throw bad("parts")
  const parts: ReceivePart[] = v.parts.map((p: unknown) => {
    if (!isRec(p) || (p.name !== "available" && p.name !== "damaged")) throw bad("part name")
    if (!isInt(p.delta) || !isInt(p.changeFromQuantity) || !nonEmpty(p.key)) throw bad("part")
    return { name: p.name, delta: p.delta, changeFromQuantity: p.changeFromQuantity, key: p.key }
  })
  const request: PreparedReceive = {
    v: 1,
    inventoryItemId: v.inventoryItemId,
    locationId: v.locationId,
    itemRef: receiveItemRef(v.inventoryItemId, v.locationId),
    reason: "received",
    referenceDocumentUri: v.referenceDocumentUri,
    idempotencyKey,
    delta: v.delta,
    defects: v.defects,
    parts,
  }
  // The parts must be exactly what the change builds from their own baselines: a stored request
  // whose parts were edited by hand (or a delta that does not match them) is refused, never sent.
  const current = { available: 0, damaged: 0 }
  for (const p of parts) current[p.name] = p.changeFromQuantity
  const rebuilt = buildReceiveRequest(
    { inventoryItemId: request.inventoryItemId, locationId: request.locationId, current },
    {
      delta: request.delta,
      defects: request.defects,
      idempotencyKey,
      referenceDocumentUri: request.referenceDocumentUri,
    },
  )
  if (JSON.stringify(rebuilt.parts) !== JSON.stringify(parts)) throw bad("parts do not match")
  return request
}

interface RawReceive {
  variantId?: string
  /** A product with exactly one variant (a table row's product link). */
  productId?: string
  inventoryItemId?: string
  locationId?: string
  change: ReceiveChange
}

/** PURE. `receiveItemRef` read back: the item and location, or null when malformed. */
export function parseItemRef(v: string): { inventoryItemId: string; locationId: string } | null {
  const at = v.lastIndexOf("@")
  if (at <= 0 || at === v.length - 1) return null
  return { inventoryItemId: v.slice(0, at), locationId: v.slice(at + 1) }
}

/** PURE. The item the raw params name: an itemRef (item and location), a variant, a product or an
 *  inventory item; exactly one of them. */
function rawItem(
  params: Record<string, unknown>,
): Pick<RawReceive, "variantId" | "productId" | "inventoryItemId" | "locationId"> {
  const given = (["itemRef", "variantId", "productId", "inventoryItemId"] as const).filter((k) =>
    nonEmpty(params[k]),
  )
  if (given.length === 0) {
    throw fail(
      "BAD_PARAM",
      "inventory_receive needs a variantId, a productId (a product with one variant), an inventoryItemId or an itemRef.",
    )
  }
  if (given.length > 1) {
    throw fail("BAD_PARAM", `inventory_receive takes one of ${given.join(", ")}, not several.`)
  }
  const locationId = nonEmpty(params.locationId) ? params.locationId : undefined
  if (nonEmpty(params.itemRef)) {
    const ref = parseItemRef(params.itemRef)
    if (!ref) throw fail("BAD_PARAM", "itemRef must be <inventoryItemId>@<locationId>.")
    if (locationId && locationId !== ref.locationId) {
      throw fail("BAD_PARAM", "locationId is not the itemRef's location.")
    }
    return { inventoryItemId: ref.inventoryItemId, locationId: ref.locationId }
  }
  return {
    ...(nonEmpty(params.variantId) ? { variantId: params.variantId } : {}),
    ...(nonEmpty(params.productId) ? { productId: params.productId } : {}),
    ...(nonEmpty(params.inventoryItemId) ? { inventoryItemId: params.inventoryItemId } : {}),
    ...(locationId ? { locationId } : {}),
  }
}

/** PURE. The raw receive params (no prepared request). */
export function parseRawReceive(params: Record<string, unknown>): RawReceive {
  const item = rawItem(params)
  if (!isInt(params.delta)) {
    throw fail("BAD_PARAM", "delta must be an integer: the change of units delivered (+ or -).")
  }
  const defects = params.defects === undefined || params.defects === null ? 0 : params.defects
  if (!isInt(defects)) throw fail("BAD_PARAM", "defects must be an integer when given.")
  if (!nonEmpty(params.referenceDocumentUri)) {
    throw fail(
      "BAD_PARAM",
      "referenceDocumentUri is required: the URL of the receipt (row, purchase order) this comes from.",
    )
  }
  if (params.reason !== undefined && params.reason !== "received") {
    throw fail(
      "BAD_PARAM",
      "inventory_receive only records receipts (reason 'received'); use inventory_adjust for any other reason.",
    )
  }
  return {
    ...item,
    change: {
      delta: params.delta,
      defects,
      idempotencyKey: idempotencyKeyOf(params.idempotencyKey),
      referenceDocumentUri: params.referenceDocumentUri,
    },
  }
}

// ── Shopify reads ───────────────────────────────────────────────────────────

const VARIANT_ITEM = `
  query ReceiveVariantItem($id: ID!) {
    productVariant(id: $id) { id inventoryItem { id } }
  }
`
const PRODUCT_ITEM = `
  query ReceiveProductItem($id: ID!) {
    product(id: $id) { id title variants(first: 2) { nodes { id inventoryItem { id } } } }
  }
`
const LOCATIONS = `
  query ReceiveLocations {
    locations(first: 2) { nodes { id name } }
  }
`
const ITEM_AND_LOCATIONS = `
  query ReceiveItem($id: ID!) {
    inventoryItem(id: $id) { id tracked }
    locations(first: 2) { nodes { id name } }
  }
`
const ITEM_LEVEL = `
  query ReceiveLevel($id: ID!, $loc: ID!) {
    inventoryItem(id: $id) {
      inventoryLevel(locationId: $loc) { quantities(names: ["available", "damaged"]) { name quantity } }
    }
  }
`

/** READ ONLY. Resolve the item and location a raw receive targets and read its live quantities. */
export async function resolveReceiveTarget(
  client: ShopClient,
  raw: Pick<RawReceive, "variantId" | "productId" | "inventoryItemId" | "locationId">,
): Promise<ReceiveTarget> {
  let inventoryItemId = raw.inventoryItemId
  if (!inventoryItemId && raw.productId) {
    const data = await client.query<{
      product: {
        id: string
        title: string
        variants: { nodes: Array<{ id: string; inventoryItem: { id: string } | null }> } | null
      } | null
    }>(PRODUCT_ITEM, { id: raw.productId })
    if (!data.product) {
      throw fail("NOT_FOUND", `inventory_receive: no product ${raw.productId} in this shop.`)
    }
    const variants = data.product.variants?.nodes ?? []
    if (variants.length !== 1) {
      throw fail(
        "PRODUCT_HAS_VARIANTS",
        `inventory_receive: the product "${data.product.title}" has ${variants.length === 0 ? "no variant" : "several variants"}, so it does not say which one was received. Fix: link the variant's own record (or receive with variantId).`,
      )
    }
    inventoryItemId = variants[0]?.inventoryItem?.id
    if (!inventoryItemId) {
      throw fail(
        "NOT_FOUND",
        `inventory_receive: the product ${raw.productId} has no inventory item.`,
      )
    }
  }
  if (!inventoryItemId && raw.variantId) {
    const data = await client.query<{
      productVariant: { id: string; inventoryItem: { id: string } | null } | null
    }>(VARIANT_ITEM, { id: raw.variantId })
    inventoryItemId = data.productVariant?.inventoryItem?.id
    if (!inventoryItemId) {
      throw fail("NOT_FOUND", `inventory_receive: no variant ${raw.variantId} in this shop.`)
    }
  }
  if (!inventoryItemId) throw fail("BAD_PARAM", "inventory_receive needs an inventory item.")
  const item = await client.query<{
    inventoryItem: { id: string; tracked: boolean } | null
    locations: { nodes: Array<{ id: string; name: string }> } | null
  }>(ITEM_AND_LOCATIONS, { id: inventoryItemId })
  if (!item.inventoryItem) {
    throw fail("NOT_FOUND", `inventory_receive: no inventory item ${inventoryItemId} in this shop.`)
  }
  if (item.inventoryItem.tracked !== true) {
    throw fail(
      "UNTRACKED_ITEM",
      `inventory_receive: Shopify does not track the quantity of inventory item ${inventoryItemId}, so a receipt cannot be recorded. Fix: in Shopify, open the variant and turn on "Track quantity" (or variants_update with inventoryItem.tracked = true, approved by a person), then receive again. Liaison never turns tracking on by itself.`,
    )
  }
  let locationId = raw.locationId
  if (!locationId) {
    const locations = item.locations?.nodes ?? []
    if (locations.length === 0) {
      throw fail("NO_LOCATION", "inventory_receive: the shop has no active location.")
    }
    if (locations.length > 1) {
      throw fail(
        "LOCATION_REQUIRED",
        `inventory_receive: the shop has several locations (${locations.map((l) => l.name).join(", ")}, ...); say which one received the goods with locationId (locations_list gives the ids).`,
      )
    }
    locationId = (locations[0] as { id: string }).id
  }
  const level = await client.query<{
    inventoryItem: {
      inventoryLevel: { quantities: Array<{ name: string; quantity: number }> } | null
    } | null
  }>(ITEM_LEVEL, { id: inventoryItemId, loc: locationId })
  const quantities = level.inventoryItem?.inventoryLevel?.quantities
  if (!quantities) {
    throw fail(
      "NOT_STOCKED_AT_LOCATION",
      `inventory_receive: inventory item ${inventoryItemId} is not stocked at location ${locationId}. Fix: stock the product at that location in Shopify (or pick the location it is stocked at), then receive again.`,
    )
  }
  const q = (name: ReceivePartName): number => {
    const hit = quantities.find((x) => x.name === name)
    if (typeof hit?.quantity !== "number") {
      throw fail("INCOMPLETE_READ", `inventory_receive: Shopify gave no ${name} quantity.`, true)
    }
    return hit.quantity
  }
  return {
    inventoryItemId,
    locationId,
    current: { available: q("available"), damaged: q("damaged") },
  }
}

// ── Kernel correlation check ────────────────────────────────────────────────

type CrossAppEnvelope =
  | { status: "completed"; result: unknown }
  | { status: "pending_approval"; approval_id: string }
  | { status: "error"; error: { code: string; message: string } }

type CrossAppCtx = AppContext & {
  executeTool: (target: string, args: Record<string, unknown>) => Promise<CrossAppEnvelope>
}

async function correlationIsCurrent(ctx: AppContext, c: SyncCorrelation): Promise<boolean> {
  let env: CrossAppEnvelope
  try {
    env = await (ctx as CrossAppCtx).executeTool(SYNC_CHECK_TARGET, { ...c })
  } catch (err) {
    throw fail(
      "SYNC_CHECK_FAILED",
      `inventory_receive: the sync check could not run (${err instanceof Error ? err.message : String(err)}); nothing was sent.`,
      true,
    )
  }
  if (env.status !== "completed" || !isRec(env.result) || typeof env.result.current !== "boolean") {
    const why = env.status === "error" ? `${env.error.code}: ${env.error.message}` : env.status
    throw fail(
      "SYNC_CHECK_FAILED",
      `inventory_receive: the sync check gave no answer (${why}); nothing was sent.`,
      true,
    )
  }
  return env.result.current
}

// ── Send ────────────────────────────────────────────────────────────────────

interface PartAnswer {
  inventoryAdjustmentGroup?: { id?: string } | null
  userErrors?: Array<{ field?: string[] | null; message: string; code?: string | null }>
}

const IDEMPOTENCY_REFUSALS = new Set([
  "IDEMPOTENCY_KEY_PARAMETER_MISMATCH",
  "IDEMPOTENCY_PREVIOUS_ATTEMPT_FAILED",
])

/**
 * Send a prepared request as is. `replay` = this exact request may have been sent before (its answer
 * was lost): a stale or idempotency refusal then reads as OUTCOME_UNKNOWN, never as "not applied".
 */
export async function sendPreparedReceive(
  ctx: AppContext,
  request: PreparedReceive,
  replay: boolean,
): Promise<ReceiveResult> {
  if (request.parts.length === 0) return { outcome: "noop", request }
  const client = await getShopifyClient(ctx)
  const { query, variables } = receiveMutation(request)
  let data: Record<string, PartAnswer | undefined>
  try {
    data = await client.query<Record<string, PartAnswer | undefined>>(query, variables)
  } catch (err) {
    // A refusal Shopify ran nothing for (token, scope, throttle, a document it rejected) is
    // passed on as is: nothing landed.
    if (isNotExecutedError(err)) throw err
    // Sent, and no answer to read (a lost connection, an HTTP or GraphQL execution error): it may
    // have landed. Always a retryable SEND_UNCERTAIN, never a plain failure a caller could read as
    // "not applied": the caller resends this same request (replay) to learn which.
    markExternalEffect(ctx)
    throw fail(
      "SEND_UNCERTAIN",
      `inventory_receive: the request was sent but its answer was lost (${err instanceof Error ? err.message : String(err)}); whether it was applied is not known yet. Send the same request again (replay) to find out; never prepare a new one.`,
      true,
    )
  }
  const groups: string[] = []
  const refusals: Array<{ part: ReceivePartName; code: string; message: string }> = []
  for (const part of request.parts) {
    const answer = data[part.name]
    const errors = answer?.userErrors ?? []
    const groupId = answer?.inventoryAdjustmentGroup?.id
    if (errors.length === 0 && typeof groupId === "string") {
      groups.push(groupId)
      continue
    }
    if (errors.length === 0) {
      refusals.push({ part: part.name, code: "EMPTY_PAYLOAD", message: "no adjustment group" })
      continue
    }
    for (const e of errors) {
      refusals.push({ part: part.name, code: e.code ?? "USER_ERROR", message: e.message })
    }
  }
  const described = refusals.map((r) => `${r.part}: ${r.code} (${r.message})`).join("; ")
  if (refusals.length === 0) {
    markExternalEffect(ctx)
    const applied = { available: 0, damaged: 0, onHand: request.delta }
    for (const p of request.parts) applied[p.name] = p.delta
    for (const id of groups) {
      await emitMutationEvent(ctx, "inventory", "adjusted", id, {
        inventoryAdjustmentGroup: { id },
        reason: request.reason,
        referenceDocumentUri: request.referenceDocumentUri,
      })
    }
    return { outcome: "applied", request, adjustmentGroupIds: groups, applied }
  }
  if (refusals.some((r) => r.code === "IDEMPOTENCY_CONCURRENT_REQUEST")) {
    // The same key is being processed right now: send the same request again shortly.
    markExternalEffect(ctx)
    throw fail(
      "IDEMPOTENCY_BUSY",
      `inventory_receive: Shopify is still processing this request (${described}); send the same request again shortly.`,
      true,
    )
  }
  const emptyPayload = refusals.some((r) => r.code === "EMPTY_PAYLOAD")
  const stale = refusals.some((r) => r.code === "CHANGE_FROM_QUANTITY_STALE")
  // A key Shopify already saw with other parameters, or whose earlier attempt failed, says an earlier
  // send with this key happened: what it did is not knowable from here.
  const keySeen = refusals.some((r) => IDEMPOTENCY_REFUSALS.has(r.code))
  if (replay || groups.length > 0 || emptyPayload || keySeen) {
    // A replay refused as stale may mean the first send landed; a part applied beside a refused one
    // is a half receipt. Either way only Shopify's history can tell.
    markExternalEffect(ctx)
    throw fail(
      "OUTCOME_UNKNOWN",
      `inventory_receive: whether this receipt was applied is unknown (${described}${groups.length ? `; applied groups: ${groups.join(", ")}` : ""}). Check the inventory history of item ${request.inventoryItemId} at location ${request.locationId} in Shopify for reference ${request.referenceDocumentUri}; do not send it again.`,
    )
  }
  if (stale) {
    throw fail(
      "QUANTITY_MOVED",
      `inventory_receive: the stock moved since the request was prepared (${described}); nothing was applied. Prepare it again.`,
      true,
    )
  }
  throw fail("SHOPIFY_USER_ERROR", `inventory_receive: Shopify refused it (${described}).`)
}

// ── Tools ───────────────────────────────────────────────────────────────────

/** `inventory_receive_prepare` (read only): the exact request `inventory_receive` would send now. */
export async function inventory_receive_prepare(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<{ request: PreparedReceive }> {
  const raw = parseRawReceive(params)
  const client = await getShopifyClient(ctx)
  const target = await resolveReceiveTarget(client, raw)
  return { request: buildReceiveRequest(target, raw.change) }
}

/**
 * `inventory_receive_check` (read only): would a receipt with this `locationId` (or none) find its
 * location? A table sync rule asks it when it is saved, so a shop with several locations refuses a
 * rule naming none at once, instead of every later receipt failing.
 */
export async function inventory_receive_check(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<{ ok: true; locationId: string }> {
  if (nonEmpty(params.locationId)) return { ok: true, locationId: params.locationId }
  const client = await getShopifyClient(ctx)
  const data = await client.query<{
    locations: { nodes: Array<{ id: string; name: string }> } | null
  }>(LOCATIONS, {})
  const locations = data.locations?.nodes ?? []
  if (locations.length === 0) {
    throw fail("NO_LOCATION", "inventory_receive: the shop has no active location.")
  }
  if (locations.length > 1) {
    throw fail(
      "LOCATION_REQUIRED",
      `inventory_receive: the shop has several locations (${locations.map((l) => l.name).join(", ")}, ...); say which one receives the goods (locations_list gives the ids).`,
    )
  }
  return { ok: true, locationId: (locations[0] as { id: string }).id }
}

/**
 * `inventory_receive` (gated). With `request`: send that prepared request as is (`replay: true` when it
 * may have been sent before). Without: resolve, read and send in one go (an explicit receipt, or an
 * approved one: the approval carries the change, the quantities are read when it runs).
 */
export async function inventory_receive(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<ReceiveResult> {
  const correlation = parseSyncCorrelation(params.syncCorrelation)
  const replay = params.replay === true
  let request: PreparedReceive | undefined
  let raw: RawReceive | undefined
  if (params.request !== undefined && params.request !== null) {
    request = parsePreparedReceive(params.request)
  } else {
    if (replay) throw fail("BAD_PARAM", "replay needs the stored request.")
    raw = parseRawReceive(params)
  }
  if (correlation && request && correlation.itemRef !== request.itemRef) {
    throw fail(
      "BAD_PARAM",
      `syncCorrelation.itemRef ${correlation.itemRef} is not the request's item ${request.itemRef}.`,
    )
  }
  if (correlation && !(await correlationIsCurrent(ctx, correlation))) {
    return { outcome: "stale", syncCorrelation: correlation }
  }
  if (!request && raw) {
    const client = await getShopifyClient(ctx)
    const target = await resolveReceiveTarget(client, raw)
    request = buildReceiveRequest(target, raw.change)
    if (correlation && correlation.itemRef !== request.itemRef) {
      throw fail(
        "BAD_PARAM",
        `syncCorrelation.itemRef ${correlation.itemRef} is not the resolved item ${request.itemRef}.`,
      )
    }
  }
  if (!request) throw fail("BAD_PARAM", "inventory_receive needs a request or a change.")
  return sendPreparedReceive(ctx, request, replay)
}

/**
 * STAGE-TIME preflight for the gated `inventory_receive`: the params are checked and, for a raw
 * receive, the item and location are resolved READ ONLY, so an untracked item or a missing location
 * is refused to the caller instead of parking a card a person cannot make work.
 */
export async function inventory_receive_preflight(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<PreflightResult> {
  try {
    parseSyncCorrelation(params.syncCorrelation)
    if (params.request !== undefined && params.request !== null) {
      parsePreparedReceive(params.request)
    } else {
      const raw = parseRawReceive(params)
      await resolveReceiveTarget(await getShopifyClient(ctx), raw)
    }
  } catch (err) {
    return preflightRefusal(err, "BAD_PARAM")
  }
  return { ok: true }
}
