// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Boxtal backend: `CarrierBackend` over the existing v1/v3 client facade
// (`lib/get-client.ts`). Every method makes exactly the upstream call the app made before the
// seam, with the same arguments, and lets the upstream error through unchanged: the call site
// classifies it (`classifyError`) where it caught it before.
//
// The facade is read from the org's Boxtal connection once per run: a resolved facade is
// remembered per (connections, fetch) pair, the objects a run's context carries. A failed read
// (not connected, transient bridge failure) is never remembered, so the next call reads again,
// as each call did before.

import type { BoxtalEnvironment, BoxtalV3Client } from "../../lib/boxtal-v3-client"
import { BoxtalConnectionError, getClientOrError } from "../../lib/get-client"
import type {
  BackendCapabilities,
  CarrierBackend,
  CarrierCtx,
  CarrierWebhooks,
  NeutralOffer,
  NormalizedOrder,
  NormalizedTracking,
  QuoteRequest,
} from "../types"
import { buildBoxtalCreateDraft } from "./create-body"
import { classifyBoxtalError } from "./errors"
import { boxtalCarrierFamilyOf } from "./family"
import { shipmentRefFromLabelUrl } from "./refs"
import { createBoxtalWebhooks } from "./webhooks"

/** The client surface the backend uses; tests and injected seams pass a partial one. */
export interface FacadeLike {
  v1?: { quote(q: QuoteRequest): Promise<NeutralOffer[]> }
  v3: Partial<
    Pick<
      BoxtalV3Client,
      | "createShippingOrder"
      | "getShippingOrder"
      | "getTracking"
      | "getDocuments"
      | "cancel"
      | "listContentCategories"
      | "createSubscription"
      | "setSubscriptionWebhookSecret"
      | "deleteSubscription"
    >
  > & {
    findShippingOrderByExternalId?(externalId: string): Promise<NormalizedOrder | null>
  }
  environment?: BoxtalEnvironment
}

export interface FacadeSourceError {
  error: { code: string; message: string }
}

/** Where the backend gets its client for a run: the facade, or the not-connected envelope. */
export type FacadeSource = (ctx: CarrierCtx) => Promise<FacadeLike | FacadeSourceError>

const resolved = new WeakMap<object, WeakMap<object, FacadeLike>>()

function isObject(v: unknown): v is object {
  return (typeof v === "object" && v !== null) || typeof v === "function"
}

/** `getClientOrError`, remembering only a resolved facade per (connections, fetch). */
const defaultSource: FacadeSource = async (ctx) => {
  const conns = ctx.connections
  const byFetch = isObject(conns) ? resolved.get(conns) : undefined
  const hit = byFetch?.get(ctx.fetch)
  if (hit) return hit
  const result = await getClientOrError(ctx)
  if ("error" in result) return result
  if (isObject(conns)) {
    const map = byFetch ?? new WeakMap<object, FacadeLike>()
    map.set(ctx.fetch, result)
    if (!byFetch) resolved.set(conns, map)
  }
  return result
}

const CAPABILITIES: BackendCapabilities = {
  asyncLabel: true,
  pushTracking: true,
  cancel: true,
  pickup: false,
  paperlessTrade: false,
  ddp: false,
  insurance: true,
  returns: true,
}

function missing(method: string): Error {
  return new Error(`Boxtal client has no ${method}`)
}

/** The Boxtal backend: always pushes tracking, so its webhooks and connection check are present. */
export type BoxtalBackend = CarrierBackend & {
  webhooks: CarrierWebhooks
  validateConnection: NonNullable<CarrierBackend["validateConnection"]>
}

export function createBoxtalBackend(source: FacadeSource = defaultSource): BoxtalBackend {
  /** The run's facade; throws the same error `getClient` throws when Boxtal is not usable. */
  async function facade(ctx: CarrierCtx): Promise<FacadeLike> {
    const f = await source(ctx)
    if ("error" in f) throw new BoxtalConnectionError(f.error.message)
    return f
  }

  async function getShipment(ctx: CarrierCtx, ref: { id: string }): Promise<NormalizedOrder> {
    const f = await facade(ctx)
    if (!f.v3.getShippingOrder) throw missing("getShippingOrder")
    return f.v3.getShippingOrder(ref.id)
  }

  const { validateConnection, webhooks } = createBoxtalWebhooks(source)

  return {
    id: "boxtal",
    sellerLabel: "Boxtal",
    connection: "boxtal",
    capabilities: CAPABILITIES,

    async ready(ctx) {
      const f = await source(ctx)
      if ("error" in f) return { ok: false, error: f.error }
      return { ok: true, value: undefined }
    },

    async quote(ctx, req) {
      const f = await facade(ctx)
      if (!f.v1) throw missing("v1.quote")
      return f.v1.quote(req)
    },

    async create(ctx, req) {
      const draft = buildBoxtalCreateDraft(req)
      const f = await facade(ctx)
      if (!f.v3.createShippingOrder) throw missing("createShippingOrder")
      const order = await f.v3.createShippingOrder(draft)
      return {
        carrier_order_id: order.id,
        order_status: order.order_status,
        tracking_number: order.tracking_number,
        carrier_shipment_ref: null,
        label: null,
      }
    },

    getShipment,

    async trackMany(ctx, refs) {
      const f = await facade(ctx)
      const out: NormalizedTracking[] = []
      for (const ref of refs) {
        if (!f.v3.getTracking) throw missing("getTracking")
        out.push(await f.v3.getTracking(ref.id))
      }
      return out
    },

    async listDocuments(ctx, ref) {
      const f = await facade(ctx)
      if (!f.v3.getDocuments) throw missing("getDocuments")
      return f.v3.getDocuments(ref.id)
    },

    async fetchDocument(ctx, doc) {
      const res = await ctx.fetch(doc.url)
      return { status: res.status, body: res.body }
    },

    async cancel(ctx, ref) {
      const f = await facade(ctx)
      if (!f.v3.cancel) throw missing("cancel")
      await f.v3.cancel(ref.id)
      return { kind: "carrier_cancelled", pickupCancelled: false }
    },

    classifyError: classifyBoxtalError,

    carrierFamilyOf(offer) {
      return boxtalCarrierFamilyOf(offer.offer_code, offer.carrier_name)
    },

    labelFormats() {
      return ["A4", "10x15"]
    },

    async contentCategories(ctx) {
      const f = await facade(ctx)
      if (!f.v3.listContentCategories) throw missing("listContentCategories")
      return f.v3.listContentCategories()
    },

    /** Null when the client cannot look an order up by external id (nothing to ask with). */
    async findByExternalRef(ctx, externalId) {
      const f = await facade(ctx)
      if (!f.v3.findShippingOrderByExternalId) return null
      return f.v3.findShippingOrderByExternalId(externalId)
    },

    importByRef: getShipment,

    validateConnection,
    webhooks,
    shipmentRefOfDocument: shipmentRefFromLabelUrl,
  }
}

/** The app's Boxtal backend over the org's Boxtal connection. */
export const boxtalBackend: BoxtalBackend = createBoxtalBackend()
