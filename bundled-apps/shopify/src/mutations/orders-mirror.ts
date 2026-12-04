// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The sales channel contract (docs/apps/store.md, "Sales channel contract"): Shopify is the one
// stock every channel drains. An app that sells on another channel (a marketplace) records each of
// its orders here as a Shopify order on the canonical variant of each product code, so the stock
// goes down where every other read counts it, and cancels it here when the channel cancels.
//
// - `orders_mirror_external`: idempotent on (channel, externalOrderId). The order carries the tags
//   `liaison-mirror`, `channel:<channel>`, `external:<externalOrderId>` and is looked up by them
//   before any create: mirroring again answers the existing order.
// - fulfilledBy "merchant": a plain open order, stock committed at the shop's own locations.
//   fulfilledBy "marketplace": recorded as already fulfilled from the location the app setting
//   `channelLocations` maps the channel to (e.g. "amazon=gid://shopify/Location/123"); refused,
//   with the fix, when the channel has none.
// - Refused when the shop already receives that channel's orders through another connector: an
//   order whose source name is the channel, or an order carrying the external id that this tool
//   did not make. Two connectors would draw the stock twice.
// - Race-proof by construction: before the create, the call takes a claim document in the app's
//   own store (collection `channel_mirrors`, id `<channel>:<externalOrderId>`, written with
//   ifVersion 0, so exactly one caller wins). A second concurrent call finds the claim and is told
//   to retry (MIRROR_IN_PROGRESS); once the order exists the claim records it and every later call
//   answers it. A claim left by a call that crashed is taken over after MIRROR_CLAIM_STALE_MS, and
//   only after Shopify was searched by tag again and holds no such order.
// - `orders_mirror_external_cancel`: cancels the mirrored order with restock, no refund, no email.

import { type AppContext, type StoreClient, ToolError } from "@liaison/app-sdk"
import { loadCodeCatalog, resolveVariantInput, type ShopIo, shopIo } from "../canonical"
import { markExternalEffect } from "./shared"

export const MIRROR_TAG = "liaison-mirror"
/** Who ships a mirrored order: `fulfilled-by:merchant` or `fulfilled-by:marketplace`. Read by
 *  Invoicing (a marketplace invoices its buyer) and Boxtal (only merchant orders are shipping work)
 *  through `salesChannel` on the order events (webhooks.ts salesChannelOf). */
export const FULFILLED_BY_TAG_PREFIX = "fulfilled-by:"
export const CHANNEL_LOCATIONS_CONFIG_KEY = "channelLocations"
export const MIRROR_CLAIMS_COLLECTION = "channel_mirrors"
/** A claim older than this, with no order behind it in Shopify, belongs to a call that died. */
export const MIRROR_CLAIM_STALE_MS = 10 * 60 * 1000

/** The part of ctx.store the claim uses. */
export type MirrorClaimStore = Pick<StoreClient, "get" | "set" | "delete">

interface ClaimDoc {
  state: "claimed" | "done"
  claimedAt: string
  orderId?: string
  name?: string | null
}

const CHANNEL_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
// Kept to characters that are safe inside a Shopify search term and a tag.
const EXTERNAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const AMOUNT_RE = /^\d{1,12}(\.\d{1,4})?$/

const FIND_QUERY = `
  query MirrorFind($query: String!) {
    orders(first: 10, query: $query) {
      nodes { id name cancelledAt tags sourceName sourceIdentifier }
    }
  }`

const LOCATION_QUERY = `
  query MirrorLocation($id: ID!) {
    location(id: $id) { id name isActive }
  }`

const CREATE = `
  mutation MirrorCreate($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
    orderCreate(order: $order, options: $options) {
      order { id name }
      userErrors { field message }
    }
  }`

const CANCEL = `
  mutation MirrorCancel($orderId: ID!) {
    orderCancel(orderId: $orderId, reason: OTHER, refund: false, restock: true, notifyCustomer: false,
                staffNote: "Cancelled on its sales channel") {
      job { id }
      orderCancelUserErrors { field message code }
    }
  }`

interface OrderHit {
  id?: string | null
  name?: string | null
  cancelledAt?: string | null
  tags?: string[] | null
  sourceName?: string | null
  sourceIdentifier?: string | null
}
interface UserErr {
  field?: string[] | null
  message: string
}

function refuse(code: string, message: string): ToolError {
  return new ToolError(message, { code, retryable: false })
}

function assertOk(step: string, errs: UserErr[] | null | undefined): void {
  if (errs && errs.length > 0) {
    throw refuse(
      "SHOPIFY_USER_ERROR",
      `${step}: ${errs.map((e) => `${(e.field ?? []).join(".")}: ${e.message}`).join("; ")}`,
    )
  }
}

function channelOf(params: Record<string, unknown>): string {
  const c = params.channel
  if (typeof c !== "string" || !CHANNEL_RE.test(c)) {
    throw refuse("BAD_PARAM", "channel must be a lower-case name (a-z, 0-9, -), e.g. amazon")
  }
  return c
}

function externalIdOf(params: Record<string, unknown>): string {
  const id = params.externalOrderId
  if (typeof id !== "string" || !EXTERNAL_ID_RE.test(id)) {
    throw refuse(
      "BAD_PARAM",
      "externalOrderId must be 1-100 characters of letters, digits, '.', '_' or '-'",
    )
  }
  return id
}

function tagsFor(channel: string, externalId: string): string[] {
  return [MIRROR_TAG, `channel:${channel}`, `external:${externalId}`]
}

async function find(io: ShopIo, query: string): Promise<OrderHit[]> {
  const data = await io.query<{ orders?: { nodes?: OrderHit[] | null } | null }>(FIND_QUERY, {
    query,
  })
  if (!data.orders || !Array.isArray(data.orders.nodes)) {
    throw new ToolError("Shopify answered no order list: try again", {
      code: "INCOMPLETE_READ",
      retryable: true,
    })
  }
  return data.orders.nodes
}

/** The order this tool made for (channel, externalId), if any (exact tags, not a token match). */
async function findMirror(
  io: ShopIo,
  channel: string,
  externalId: string,
): Promise<OrderHit | null> {
  const hits = await find(io, `tag:"channel:${channel}" AND tag:"external:${externalId}"`)
  const want = tagsFor(channel, externalId)
  return hits.find((h) => want.every((t) => (h.tags ?? []).includes(t)) && h.id) ?? null
}

function isOurs(h: OrderHit): boolean {
  return (h.tags ?? []).includes(MIRROR_TAG)
}

/** Refuses when another connector already brings this channel's orders into the shop. */
async function assertSingleConnector(
  io: ShopIo,
  channel: string,
  externalId: string,
): Promise<void> {
  const bySource = (await find(io, `source_name:"${channel}"`)).filter(
    (h) => !isOurs(h) && (h.sourceName ?? "").toLowerCase() === channel,
  )
  if (bySource.length > 0) {
    throw refuse(
      "CHANNEL_ALREADY_CONNECTED",
      `The shop already receives ${channel} orders through another connector (order ${bySource[0]?.name ?? bySource[0]?.id} has source ${channel}). Mirroring them too would take the stock twice: use one connector.`,
    )
  }
  const byId = (await find(io, `"${externalId}"`)).filter(
    (h) =>
      !isOurs(h) &&
      (h.sourceIdentifier === externalId ||
        (h.name ?? "").includes(externalId) ||
        (h.tags ?? []).some((t) => t.includes(externalId))),
  )
  if (byId.length > 0) {
    throw refuse(
      "CHANNEL_ALREADY_CONNECTED",
      `Order ${byId[0]?.name ?? byId[0]?.id} already carries ${channel} order ${externalId}, made by another connector. Mirroring it too would take the stock twice.`,
    )
  }
}

/** "amazon=gid://shopify/Location/1, ebay=2" -> the location gid of `channel`, or null. */
export function mappedLocation(setting: unknown, channel: string): string | null {
  if (typeof setting !== "string") return null
  for (const part of setting.split(/[,\n;]/)) {
    const [name, value] = part.split("=").map((x) => x.trim())
    if (name?.toLowerCase() !== channel || !value) continue
    if (/^\d+$/.test(value)) return `gid://shopify/Location/${value}`
    if (value.startsWith("gid://shopify/Location/")) return value
  }
  return null
}

interface MirrorLineInput {
  sku?: string
  code?: string
  qty: number
  unitPrice: string
  currency: string
}

function linesOf(params: Record<string, unknown>): MirrorLineInput[] {
  const raw = params.lines
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) {
    throw refuse("BAD_PARAM", "lines must hold 1-100 lines")
  }
  return raw.map((l, i) => {
    const r = (typeof l === "object" && l !== null ? l : {}) as Record<string, unknown>
    const where = `line ${i + 1}`
    const sku = typeof r.sku === "string" && r.sku.trim() !== "" ? r.sku : undefined
    const code = typeof r.code === "string" && r.code.trim() !== "" ? r.code : undefined
    if ((sku === undefined) === (code === undefined)) {
      throw refuse("BAD_PARAM", `${where}: give exactly one of sku or code`)
    }
    if (typeof r.qty !== "number" || !Number.isInteger(r.qty) || r.qty < 1) {
      throw refuse("BAD_PARAM", `${where}: qty must be a whole number of at least 1`)
    }
    if (typeof r.unitPrice !== "string" || !AMOUNT_RE.test(r.unitPrice)) {
      throw refuse("BAD_PARAM", `${where}: unitPrice must be a decimal string such as '119.00'`)
    }
    if (typeof r.currency !== "string" || !/^[A-Z]{3}$/.test(r.currency)) {
      throw refuse("BAD_PARAM", `${where}: currency must be an ISO code such as EUR`)
    }
    return {
      ...(sku ? { sku } : { code }),
      qty: r.qty,
      unitPrice: r.unitPrice,
      currency: r.currency,
    }
  })
}

function textOf(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined
}

function addressOf(v: unknown): Record<string, string> | undefined {
  if (typeof v !== "object" || v === null) return undefined
  const r = v as Record<string, unknown>
  const out: Record<string, string> = {}
  for (const k of [
    "firstName",
    "lastName",
    "company",
    "address1",
    "address2",
    "city",
    "zip",
    "provinceCode",
    "countryCode",
    "phone",
  ]) {
    const t = textOf(r[k])
    if (t) out[k] = t
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function isVersionConflict(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null
  return e?.code === "version_conflict" || e?.status === 409
}

function inProgress(channel: string, externalId: string): ToolError {
  return new ToolError(
    `${channel} order ${externalId} is being mirrored by another call right now: try again in a minute (it will answer the order that call made).`,
    { code: "MIRROR_IN_PROGRESS", retryable: true },
  )
}

/**
 * Takes the claim for (channel, externalId), or answers the order an earlier call recorded.
 * Called only after Shopify was searched by tag and holds no mirror of this order.
 */
async function takeClaim(
  claims: MirrorClaimStore,
  id: string,
  channel: string,
  externalId: string,
  now: () => number,
): Promise<{ version: number } | { done: ClaimDoc & { orderId: string } }> {
  const current = await claims.get<ClaimDoc>(MIRROR_CLAIMS_COLLECTION, id)
  if (current?.data.state === "done" && current.data.orderId) {
    return { done: { ...current.data, orderId: current.data.orderId } }
  }
  if (current) {
    const age = now() - Date.parse(current.data.claimedAt)
    if (!(age > MIRROR_CLAIM_STALE_MS)) throw inProgress(channel, externalId)
  }
  const doc: ClaimDoc = { state: "claimed", claimedAt: new Date(now()).toISOString() }
  try {
    const written = await claims.set<ClaimDoc>(MIRROR_CLAIMS_COLLECTION, id, doc, {
      ifVersion: current ? current.version : 0,
    })
    return { version: written.version }
  } catch (err) {
    if (!isVersionConflict(err)) throw err
    const winner = await claims.get<ClaimDoc>(MIRROR_CLAIMS_COLLECTION, id)
    if (winner?.data.state === "done" && winner.data.orderId) {
      return { done: { ...winner.data, orderId: winner.data.orderId } }
    }
    throw inProgress(channel, externalId)
  }
}

export interface MirrorResult {
  created: boolean
  orderId: string
  name: string | null
  channel: string
  externalOrderId: string
  lines?: Array<{ input: string; variantId: string; sku: string | null; qty: number }>
}

export async function mirrorExternalOrder(
  io: ShopIo,
  params: Record<string, unknown>,
  channelLocations: unknown,
  onSent: () => void,
  claims: MirrorClaimStore,
  now: () => number = Date.now,
): Promise<MirrorResult> {
  const channel = channelOf(params)
  const externalOrderId = externalIdOf(params)
  const lines = linesOf(params)
  const fulfilledBy = params.fulfilledBy
  if (fulfilledBy !== "merchant" && fulfilledBy !== "marketplace") {
    throw refuse("BAD_PARAM", "fulfilledBy must be merchant or marketplace")
  }
  const currencies = new Set(lines.map((l) => l.currency))
  if (currencies.size !== 1) throw refuse("BAD_PARAM", "every line must be in the same currency")
  const currency = lines[0]?.currency ?? ""

  const existing = await findMirror(io, channel, externalOrderId)
  if (existing?.id) {
    return {
      created: false,
      orderId: existing.id,
      name: existing.name ?? null,
      channel,
      externalOrderId,
    }
  }
  const claimId = `${channel}:${externalOrderId}`
  const recorded = await claims.get<ClaimDoc>(MIRROR_CLAIMS_COLLECTION, claimId)
  if (recorded?.data.state === "done" && recorded.data.orderId) {
    // Shopify's search can lag behind a create: the claim already knows the order.
    return {
      created: false,
      orderId: recorded.data.orderId,
      name: recorded.data.name ?? null,
      channel,
      externalOrderId,
    }
  }
  await assertSingleConnector(io, channel, externalOrderId)

  let locationId: string | null = null
  if (fulfilledBy === "marketplace") {
    locationId = mappedLocation(channelLocations, channel)
    if (!locationId) {
      throw refuse(
        "NO_CHANNEL_LOCATION",
        `No Shopify location holds ${channel}'s stock, so a ${channel}-fulfilled order cannot be taken from it. Create a location for it in Shopify (Settings > Locations), then set the Shopify app setting channelLocations to "${channel}=<location id>" (locations_list shows the ids).`,
      )
    }
    const loc = await io.query<{
      location?: { id?: string | null; isActive?: boolean | null } | null
    }>(LOCATION_QUERY, { id: locationId })
    if (!loc.location?.id || loc.location.isActive === false) {
      throw refuse(
        "NO_CHANNEL_LOCATION",
        `channelLocations maps ${channel} to ${locationId}, which is not an active location of this shop: fix the setting.`,
      )
    }
  }

  const catalog = await loadCodeCatalog(io)
  const resolved = []
  for (const [i, l] of lines.entries()) {
    const v = await resolveVariantInput(
      io,
      catalog,
      l.sku !== undefined ? { sku: l.sku } : { code: l.code ?? "" },
      `line ${i + 1}`,
    )
    resolved.push({ line: l, variant: v })
  }

  const customer =
    typeof params.customer === "object" && params.customer !== null
      ? (params.customer as Record<string, unknown>)
      : {}
  const email = textOf(customer.email)
  const shippingAddress = addressOf(params.shippingAddress)
  const order: Record<string, unknown> = {
    currency,
    financialStatus: "PAID",
    tags: [...tagsFor(channel, externalOrderId), `${FULFILLED_BY_TAG_PREFIX}${fulfilledBy}`],
    note: `${channel} order ${externalOrderId}`,
    lineItems: resolved.map(({ line, variant }) => ({
      variantId: variant.variantId,
      quantity: line.qty,
      priceSet: { shopMoney: { amount: line.unitPrice, currencyCode: line.currency } },
    })),
    ...(shippingAddress ? { shippingAddress } : {}),
    ...(email
      ? {
          email,
          customer: {
            toUpsert: {
              email,
              ...(textOf(customer.firstName) ? { firstName: textOf(customer.firstName) } : {}),
              ...(textOf(customer.lastName) ? { lastName: textOf(customer.lastName) } : {}),
            },
          },
        }
      : {}),
    ...(locationId ? { fulfillment: { locationId, notifyCustomer: false } } : {}),
  }
  const claim = await takeClaim(claims, claimId, channel, externalOrderId, now)
  if ("done" in claim) {
    return {
      created: false,
      orderId: claim.done.orderId,
      name: claim.done.name ?? null,
      channel,
      externalOrderId,
    }
  }
  onSent()
  const data = await io.query<{
    orderCreate?: {
      order?: { id?: string | null; name?: string | null } | null
      userErrors?: UserErr[] | null
    } | null
  }>(CREATE, {
    order,
    options: {
      // The sale already happened on the channel: record it even when the shop shows no stock.
      inventoryBehaviour: "DECREMENT_IGNORING_POLICY",
      sendReceipt: false,
      sendFulfillmentReceipt: false,
    },
  })
  const refused = data.orderCreate?.userErrors
  if (refused && refused.length > 0) {
    // Shopify refused the create outright: nothing exists, so the claim goes and a corrected
    // call may claim again at once. (A call that dies without an answer keeps its claim: the
    // next call after MIRROR_CLAIM_STALE_MS re-checks Shopify by tag before it creates.)
    await claims.delete(MIRROR_CLAIMS_COLLECTION, claimId, { ifVersion: claim.version })
    assertOk("orderCreate", refused)
  }
  const made = data.orderCreate?.order
  if (!made?.id) {
    throw new ToolError("orderCreate answered no order: look the order up before mirroring again", {
      code: "SHOPIFY_EMPTY_PAYLOAD",
      retryable: false,
    })
  }
  try {
    await claims.set<ClaimDoc>(
      MIRROR_CLAIMS_COLLECTION,
      claimId,
      {
        state: "done",
        claimedAt: new Date(now()).toISOString(),
        orderId: made.id,
        name: made.name ?? null,
      },
      { ifVersion: claim.version },
    )
  } catch {
    // The order exists and carries its tags: a later call finds it by tag. Never fail a create
    // that happened.
  }
  return {
    created: true,
    orderId: made.id,
    name: made.name ?? null,
    channel,
    externalOrderId,
    lines: resolved.map(({ line, variant }) => ({
      input: line.sku ?? line.code ?? "",
      variantId: variant.variantId,
      sku: variant.sku,
      qty: line.qty,
    })),
  }
}

export interface MirrorCancelResult {
  cancelled: boolean
  alreadyCancelled: boolean
  orderId: string
  name: string | null
}

export async function cancelExternalOrder(
  io: ShopIo,
  params: Record<string, unknown>,
  onSent: () => void,
): Promise<MirrorCancelResult> {
  const channel = channelOf(params)
  const externalOrderId = externalIdOf(params)
  const order = await findMirror(io, channel, externalOrderId)
  if (!order?.id) {
    throw refuse(
      "NOT_MIRRORED",
      `No Shopify order mirrors ${channel} order ${externalOrderId}: nothing to cancel.`,
    )
  }
  if (order.cancelledAt) {
    return { cancelled: false, alreadyCancelled: true, orderId: order.id, name: order.name ?? null }
  }
  onSent()
  const data = await io.query<{
    orderCancel?: { orderCancelUserErrors?: UserErr[] | null } | null
  }>(CANCEL, { orderId: order.id })
  assertOk("orderCancel", data.orderCancel?.orderCancelUserErrors)
  if (!data.orderCancel) {
    throw new ToolError("orderCancel answered nothing: check the order in Shopify", {
      code: "SHOPIFY_EMPTY_PAYLOAD",
      retryable: false,
    })
  }
  return { cancelled: true, alreadyCancelled: false, orderId: order.id, name: order.name ?? null }
}

// ── Tool handlers ────────────────────────────────────────────────────────────

export async function orders_mirror_external(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<MirrorResult> {
  const setting = await ctx.config.get(CHANNEL_LOCATIONS_CONFIG_KEY)
  return mirrorExternalOrder(
    await shopIo(ctx),
    params,
    setting,
    () => markExternalEffect(ctx),
    ctx.store,
  )
}

export async function orders_mirror_external_cancel(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<MirrorCancelResult> {
  return cancelExternalOrder(await shopIo(ctx), params, () => markExternalEffect(ctx))
}
