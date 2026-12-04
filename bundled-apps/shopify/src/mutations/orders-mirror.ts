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
//   It honours the claim: while a mirror is being created it records the cancellation on the claim
//   and answers MIRROR_IN_PROGRESS (retryable), and the mirror cancels the order it then makes (or
//   makes none); once the claim knows the order it cancels that order even when Shopify's search
//   lags; with no mirror and no claim it leaves a tombstone, so a late mirror creates nothing.
// - Money: line prices are in the channel's currency (presentment). In another currency than the
//   shop's, each line needs its shop-currency price (`shopUnitPrice`) or the call an
//   `exchangeRate`, else it is refused: Shopify records both. `taxesIncluded` and each line's
//   `taxLines` are recorded as the channel reports them (EU marketplaces price VAT-inclusive).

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
  /** `cancelled`: the channel cancelled the order before any mirror existed (a tombstone). */
  state: "claimed" | "done" | "cancelled"
  claimedAt: string
  orderId?: string
  name?: string | null
  /** The channel cancelled the order while its mirror was being created. */
  cancelRequested?: boolean
  cancelledAt?: string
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

const SHOP_QUERY = `
  query MirrorShop {
    shop { currencyCode }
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

interface MirrorTaxLine {
  title: string
  /** A fraction: 0.2 for 20%. */
  rate: number
  /** The line's tax, in the line currency. */
  amount: string
}

interface MirrorLineInput {
  sku?: string
  code?: string
  qty: number
  unitPrice: string
  currency: string
  /** The unit price in the shop's currency, when the line is in another one. */
  shopUnitPrice?: string
  taxLines: MirrorTaxLine[]
}

function taxLinesOf(v: unknown, where: string): MirrorTaxLine[] {
  if (v == null) return []
  if (!Array.isArray(v) || v.length > 5)
    throw refuse("BAD_PARAM", `${where}: taxLines holds 0-5 lines`)
  return v.map((t, j) => {
    const r = (typeof t === "object" && t !== null ? t : {}) as Record<string, unknown>
    const at = `${where} tax ${j + 1}`
    if (typeof r.title !== "string" || r.title.trim() === "")
      throw refuse("BAD_PARAM", `${at}: title is required (e.g. "VAT")`)
    if (typeof r.rate !== "number" || !(r.rate >= 0 && r.rate <= 1))
      throw refuse("BAD_PARAM", `${at}: rate is a fraction between 0 and 1 (0.2 for 20%)`)
    if (typeof r.amount !== "string" || !AMOUNT_RE.test(r.amount))
      throw refuse("BAD_PARAM", `${at}: amount must be a decimal string such as '19.92'`)
    return { title: r.title.trim(), rate: r.rate, amount: r.amount }
  })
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
    if (
      r.shopUnitPrice != null &&
      (typeof r.shopUnitPrice !== "string" || !AMOUNT_RE.test(r.shopUnitPrice))
    ) {
      throw refuse("BAD_PARAM", `${where}: shopUnitPrice must be a decimal string such as '101.20'`)
    }
    return {
      ...(sku ? { sku } : { code }),
      qty: r.qty,
      unitPrice: r.unitPrice,
      currency: r.currency,
      ...(typeof r.shopUnitPrice === "string" ? { shopUnitPrice: r.shopUnitPrice } : {}),
      taxLines: taxLinesOf(r.taxLines, where),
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

/** An amount in the line currency, in the shop currency at `rate`, to the cent. */
function convert(amount: string, rate: number): string {
  return (Math.round(Number(amount) * rate * 100) / 100).toFixed(2)
}

type MoneyBagInput =
  | { shopMoney: { amount: string; currencyCode: string } }
  | {
      shopMoney: { amount: string; currencyCode: string }
      presentmentMoney: { amount: string; currencyCode: string }
    }

/**
 * The basis every amount of the order is recorded on: the shop's currency, plus the channel's
 * (presentment) currency when it differs. Refused, with the fix, when a foreign-currency amount has
 * no shop-currency price and no rate.
 */
function moneyBasis(
  shopCurrency: string,
  currency: string,
  exchangeRate: number | null,
): (amount: string, shopAmount: string | undefined, what: string) => MoneyBagInput {
  return (amount, shopAmount, what) => {
    if (currency === shopCurrency) return { shopMoney: { amount, currencyCode: currency } }
    const shop = shopAmount ?? (exchangeRate !== null ? convert(amount, exchangeRate) : null)
    if (shop === null) {
      throw refuse(
        "CURRENCY_RATE_NEEDED",
        `${what} is in ${currency} but the shop keeps its books in ${shopCurrency}: give each line's shopUnitPrice (in ${shopCurrency}) or the call's exchangeRate (${shopCurrency} per 1 ${currency}, as the channel settled it). Nothing was created.`,
      )
    }
    return {
      shopMoney: { amount: shop, currencyCode: shopCurrency },
      presentmentMoney: { amount, currencyCode: currency },
    }
  }
}

function exchangeRateOf(params: Record<string, unknown>): number | null {
  const r = params.exchangeRate
  if (r == null) return null
  const n = typeof r === "string" ? Number(r) : r
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) {
    throw refuse(
      "BAD_PARAM",
      "exchangeRate must be a positive number (shop currency per 1 unit of the order's)",
    )
  }
  return n
}

function isVersionConflict(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null
  return e?.code === "version_conflict" || e?.status === 409
}

function cancelledOnChannel(channel: string, externalId: string): ToolError {
  return refuse(
    "CANCELLED_ON_CHANNEL",
    `${channel} order ${externalId} was cancelled on ${channel} before it was mirrored: no Shopify order was made.`,
  )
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
  if (current?.data.state === "cancelled") throw cancelledOnChannel(channel, externalId)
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
  /** True when the channel cancelled the order while it was being mirrored: it was cancelled at once. */
  cancelled?: boolean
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
  if (typeof params.taxesIncluded !== "boolean") {
    throw refuse(
      "BAD_PARAM",
      "taxesIncluded is required: true when the channel's prices include tax (EU marketplaces), false when tax comes on top",
    )
  }
  const taxesIncluded = params.taxesIncluded
  const exchangeRate = exchangeRateOf(params)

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
  if (recorded?.data.state === "cancelled") throw cancelledOnChannel(channel, externalOrderId)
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

  const shop = await io.query<{ shop?: { currencyCode?: string | null } | null }>(SHOP_QUERY, {})
  const shopCurrency = shop.shop?.currencyCode
  if (!shopCurrency) {
    throw new ToolError("Shopify answered no shop currency: try again", {
      code: "INCOMPLETE_READ",
      retryable: true,
    })
  }
  const bag = moneyBasis(shopCurrency, currency, exchangeRate)
  const lineItems = resolved.map(({ line, variant }, i) => ({
    variantId: variant.variantId,
    quantity: line.qty,
    priceSet: bag(line.unitPrice, line.shopUnitPrice, `line ${i + 1}`),
    ...(line.taxLines.length > 0
      ? {
          taxLines: line.taxLines.map((t) => ({
            title: t.title,
            rate: t.rate,
            priceSet: bag(
              t.amount,
              line.shopUnitPrice !== undefined && Number(line.unitPrice) > 0
                ? convert(t.amount, Number(line.shopUnitPrice) / Number(line.unitPrice))
                : undefined,
              `line ${i + 1} tax`,
            ),
          })),
        }
      : {}),
  }))

  const customer =
    typeof params.customer === "object" && params.customer !== null
      ? (params.customer as Record<string, unknown>)
      : {}
  const email = textOf(customer.email)
  const shippingAddress = addressOf(params.shippingAddress)
  const order: Record<string, unknown> = {
    currency: shopCurrency,
    ...(currency !== shopCurrency ? { presentmentCurrency: currency } : {}),
    taxesIncluded,
    financialStatus: "PAID",
    tags: [...tagsFor(channel, externalOrderId), `${FULFILLED_BY_TAG_PREFIX}${fulfilledBy}`],
    note: `${channel} order ${externalOrderId}`,
    lineItems,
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
  // A cancellation recorded between the claim and now: make nothing.
  const fresh = await claims.get<ClaimDoc>(MIRROR_CLAIMS_COLLECTION, claimId)
  if (fresh?.data.cancelRequested) {
    await claims.set<ClaimDoc>(
      MIRROR_CLAIMS_COLLECTION,
      claimId,
      { state: "cancelled", claimedAt: new Date(now()).toISOString() },
      { ifVersion: fresh.version },
    )
    throw cancelledOnChannel(channel, externalOrderId)
  }
  const claimVersion = fresh?.version ?? claim.version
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
    await claims.delete(MIRROR_CLAIMS_COLLECTION, claimId, { ifVersion: claimVersion })
    assertOk("orderCreate", refused)
  }
  const made = data.orderCreate?.order
  if (!made?.id) {
    throw new ToolError("orderCreate answered no order: look the order up before mirroring again", {
      code: "SHOPIFY_EMPTY_PAYLOAD",
      retryable: false,
    })
  }
  const doneDoc: ClaimDoc = {
    state: "done",
    claimedAt: new Date(now()).toISOString(),
    orderId: made.id,
    name: made.name ?? null,
  }
  let cancelled = false
  try {
    await claims.set<ClaimDoc>(MIRROR_CLAIMS_COLLECTION, claimId, doneDoc, {
      ifVersion: claimVersion,
    })
  } catch (err) {
    // The order exists and carries its tags: a later call finds it by tag. Never fail a create
    // that happened. A conflict is the channel's cancellation landing meanwhile: honour it.
    const now2 = isVersionConflict(err)
      ? await claims.get<ClaimDoc>(MIRROR_CLAIMS_COLLECTION, claimId)
      : null
    if (now2?.data.cancelRequested) {
      await cancelOrder(io, made.id)
      cancelled = true
      try {
        await claims.set<ClaimDoc>(
          MIRROR_CLAIMS_COLLECTION,
          claimId,
          { ...doneDoc, cancelledAt: new Date(now()).toISOString() },
          { ifVersion: now2.version },
        )
      } catch {
        // The order is cancelled in Shopify; its tags find it.
      }
    }
  }
  return {
    created: true,
    ...(cancelled ? { cancelled: true } : {}),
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

async function cancelOrder(io: ShopIo, orderId: string): Promise<void> {
  const data = await io.query<{
    orderCancel?: { orderCancelUserErrors?: UserErr[] | null } | null
  }>(CANCEL, { orderId })
  assertOk("orderCancel", data.orderCancel?.orderCancelUserErrors)
  if (!data.orderCancel) {
    throw new ToolError("orderCancel answered nothing: check the order in Shopify", {
      code: "SHOPIFY_EMPTY_PAYLOAD",
      retryable: false,
    })
  }
}

export async function cancelExternalOrder(
  io: ShopIo,
  params: Record<string, unknown>,
  onSent: () => void,
  claims: MirrorClaimStore,
  now: () => number = Date.now,
): Promise<MirrorCancelResult> {
  const channel = channelOf(params)
  const externalOrderId = externalIdOf(params)
  const claimId = `${channel}:${externalOrderId}`
  let order: OrderHit | null = await findMirror(io, channel, externalOrderId)
  const claim = await claims.get<ClaimDoc>(MIRROR_CLAIMS_COLLECTION, claimId)
  if (!order?.id && claim?.data.state === "done" && claim.data.orderId) {
    // Shopify's search lags behind the create: the claim knows the order.
    order = {
      id: claim.data.orderId,
      name: claim.data.name ?? null,
      cancelledAt: claim.data.cancelledAt ?? null,
    }
  }
  if (!order?.id) {
    const fresh =
      claim?.data.state === "claimed" &&
      !(now() - Date.parse(claim.data.claimedAt) > MIRROR_CLAIM_STALE_MS)
    try {
      if (fresh && claim) {
        // A mirror is being created right now: it reads this and cancels what it makes.
        await claims.set<ClaimDoc>(
          MIRROR_CLAIMS_COLLECTION,
          claimId,
          { ...claim.data, cancelRequested: true },
          { ifVersion: claim.version },
        )
      } else if (claim?.data.state !== "cancelled") {
        // Nothing was mirrored (or a dead call's claim, Shopify searched again above): a mirror
        // arriving later makes nothing.
        await claims.set<ClaimDoc>(
          MIRROR_CLAIMS_COLLECTION,
          claimId,
          { state: "cancelled", claimedAt: new Date(now()).toISOString() },
          { ifVersion: claim ? claim.version : 0 },
        )
      }
    } catch (err) {
      if (!isVersionConflict(err)) throw err
      throw inProgress(channel, externalOrderId)
    }
    if (fresh) {
      throw new ToolError(
        `${channel} order ${externalOrderId} is being mirrored right now: its cancellation is recorded and the mirror will be cancelled as soon as it exists. Call again in a minute to confirm.`,
        { code: "MIRROR_IN_PROGRESS", retryable: true },
      )
    }
    throw refuse(
      "NOT_MIRRORED",
      `No Shopify order mirrors ${channel} order ${externalOrderId}: nothing to cancel. The cancellation is recorded, so a later mirror of it makes no order.`,
    )
  }
  if (order.cancelledAt) {
    return { cancelled: false, alreadyCancelled: true, orderId: order.id, name: order.name ?? null }
  }
  onSent()
  await cancelOrder(io, order.id)
  if (claim?.data.state === "done") {
    try {
      await claims.set<ClaimDoc>(
        MIRROR_CLAIMS_COLLECTION,
        claimId,
        { ...claim.data, cancelledAt: new Date(now()).toISOString() },
        { ifVersion: claim.version },
      )
    } catch {
      // Shopify holds the cancellation; the claim note is a convenience for a lagging search.
    }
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
  return cancelExternalOrder(await shopIo(ctx), params, () => markExternalEffect(ctx), ctx.store)
}
