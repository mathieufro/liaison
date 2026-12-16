// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The carrier seam: the neutral types every backend (Boxtal, DHL Express, ...) speaks and the
// `CarrierBackend` contract. Type declarations only, no runtime import: neutral modules and
// backends both import from here, never the other way round. The Boxtal client modules alias
// these under their historical names, so their importers compile unchanged.

import type { FetchAuth, UpstreamProbeResult } from "@liaison/app-sdk"
import type { CustomsBasis } from "../customs"

export type BackendId = "boxtal" | "dhl_express"

export interface BackendCapabilities {
  /** The label arrives after create (Boxtal true, DHL false). */
  asyncLabel: boolean
  /** Upstream pushes tracking webhooks (Boxtal true, DHL false). */
  pushTracking: boolean
  /** Upstream can cancel a bought shipment (Boxtal true, DHL false -> local void). */
  cancel: boolean
  /** The backend books carrier pickups itself (Boxtal false, DHL true). */
  pickup: boolean
  /** Can transmit our invoice electronically (Boxtal false, DHL true, per lane). */
  paperlessTrade: boolean
  /** Can bill duties to the shipper (Boxtal false, DHL true). */
  ddp: boolean
  /** Can buy cover on create. */
  insurance: boolean
  /** Can buy a return label. */
  returns: boolean
}

/** The host fetch (`ctx.fetch`): `(url, opts) -> {status, headers, body}`. */
export type HostFetch = (
  url: string,
  opts?: {
    method?: string
    headers?: Record<string, string>
    body?: string
    /** Per-request abort hints added by the client's own time budget
     *  (http-budget.ts). A fetch implementation that ignores them is still
     *  correct: the client also refuses to start a request past its deadline. */
    signal?: unknown
    timeoutMs?: number
    /** The credential the host adds (`@liaison/app-sdk` FetchAuth). */
    auth?: FetchAuth
    /** `{ placeholder: configKey }`: a config secret the host writes into the body. */
    configSecrets?: Record<string, string>
  },
) => Promise<{ status: number; headers: Record<string, string>; body: string }>

// — quote —

export interface QuoteParty {
  country: string
  postalCode: string
  city: string
  /** Boxtal `type`: "entreprise" | "particulier". */
  type: string
  /** State/region code — required for US/AU destinations. */
  state?: string
}

export interface QuoteParcel {
  weight: number
  length: number
  width: number
  height: number
  /** N identical parcels in one entry — the natural way a model expresses "5
   *  cartons of 19 kg". Expanded into N colis before the cotation call (cap 20
   *  total); absent or 1 means a single parcel. */
  quantity?: number
}

export interface QuoteRequest {
  /**
   * Optional invoice/draft reference. When present, `quote` resolves the draft
   * (same compute as `shipment_draft_create`) and DEFAULTS `to` (recipient
   * country/postal/city), `parcels`, and `content_code` from it — the agent
   * does not have to re-key the destination it already has on the draft. Any
   * field the caller supplies explicitly still wins. This is what makes a
   * route-correct (e.g. JP) quote happen without the agent hand-building the
   * recipient country (the common weak-model miss that fell back to a domestic
   * quote). `from` still defaults to the org's configured ship-from.
   */
  draft_id?: string
  /**
   * Quote the REVERSE (return) leg: after enrichment resolves the outbound
   * route (from = org ship-from, to = the customer/draft recipient), the two
   * parties are SWAPPED so the cotation prices customer→us — the leg a
   * warranty/RMA return label actually ships. Mirrors `create_shipment`'s
   * `is_return`; a return staged there validates its offer_code against THIS
   * swapped quote, so quote and create must carry the same flag. Never sent to
   * the Boxtal API (the v1 cotation has no direction field — direction IS the
   * from/to order).
   */
  is_return?: boolean
  /**
   * A PARTIAL batch of the draft's invoice (create_shipment `lines`): with `draft_id`, the default
   * parcels and declared value derive from these lines at these quantities only, so the quote
   * prices the batch, not the whole invoice. An explicit package on the draft
   * (shipment_draft_set_package) still wins. Ignored on a return (`is_return`), as create_shipment
   * ignores it there. Never sent to the Boxtal API.
   */
  lines?: Array<{ line_id: string; quantity: number }>
  /**
   * Bypass the org's relay / pickup-point exclusion policy for THIS quote only:
   * when the org excludes pickup-point services (the default), set true to include
   * them anyway (the "customer explicitly wants a relay" case). Has no effect when
   * the policy is off (relay offers already survive). Never sent to the Boxtal API
   * (it is applied to the returned offers, not part of the cotation query).
   */
  include_pickup_point?: boolean
  /**
   * Bypass the org's carrier allowlist for THIS quote only: when the org restricts
   * quotes to an allowlisted set of brands (e.g. UPS/FedEx/DHL), set true to quote
   * the FULL carrier market anyway (the ad-hoc "what else is out there / is there a
   * cheaper non-allowlisted carrier" case). The allowlist is an advisory GUIDELINE
   * that shapes ROUTINE quoting (the prep-dashboard cheapest defaults to an
   * allowlisted carrier); it is NOT a hard gate. This flag lets an operator explore
   * the whole market without mutating the org allowlist setting, and create_shipment
   * sets it on its own pre-buy re-quotes so a gated, human-approved buy is never
   * refused merely for shipping a non-allowlisted carrier (the human approval is the
   * guardrail; the genuine route-validity + price-drift checks still run). Never sent
   * to the Boxtal API (it is applied to the returned offers, not the cotation query).
   */
  ignore_allowlist?: boolean
  // Optional on the public input: when `draft_id` is supplied (or for `from`, the
  // org ship-from), these are resolved during enrichment (`enrichFromDraft` /
  // `enrichCotation`) before the Boxtal cotation call. The caller's explicit
  // fields always win; only absent ones are filled.
  from?: QuoteParty
  to?: QuoteParty
  parcels?: QuoteParcel[]
  /** Single dominant content-category numeric code (`code_contenu`). May be
   *  defaulted from the resolved draft when `draft_id` is supplied. */
  content_code?: string
  /** Desired collection date (YYYY-MM-DD). */
  collection_date?: string
  /** Declared goods value (optional). */
  value?: number
  /** Filter by carrier operator code. */
  operator?: string
  /** Filter by service code. */
  service?: string
  /** Request insurance. */
  insured?: boolean
  /** Whether the route needs a customs declaration (DHL `isCustomsDeclarable`). Never sent to Boxtal. */
  customs_declarable?: boolean
  /** The declared value in the invoice currency (D11), for backends that declare in it. Never sent
   *  to Boxtal (its cotation takes `value`). */
  declared_invoice?: Money
}

export interface NeutralOffer {
  offer_code: string
  carrier: string
  carrier_code: string
  service: string
  service_code: string
  price_ht: number
  price_ttc: number
  currency: string
  collection_date: string | null
  delivery_date: string | null
  insurance_ht: number | null
  needs_relay_point: boolean
  /**
   * Raw Boxtal v1 collection `<type><code>` (live prod codes: "COMPANY"/"HOME"/"PICKUP" = carrier
   * collects at the sender's premises; "POST_OFFICE"/"DROPOFF_POINT"/"PICKUP_POINT" = the sender
   * must drop the parcel at a relay/post point). `null`
   * when the offer's `<collection>`/`<type>` block is absent from the XML (seen on some routes) —
   * a genuinely UNKNOWN pickup mode, not a known dropoff, so callers must not treat `null` as
   * "not at sender".
   */
  collection_type: string | null
  /**
   * Derived: true when the collection type code is a known on-premise (carrier-collects-at-sender)
   * code, false when it is a known relay/dropoff-point code. `null` when `collection_type` is
   * `null` (block absent) — the pickup mode is UNKNOWN, not "false". Never coerce this to `false`
   * when filtering: a `null` here must be surfaced with a caveat, not silently excluded from an
   * "on-premise pickup" match (that would drop a possibly-valid offer instead of flagging it as
   * unknown).
   */
  pickup_at_sender: boolean | null
  /** The backend that priced this offer. Absent = boxtal (legacy rows and every P1 offer). */
  backend?: BackendId
  /** The backend's own product code when it differs from `offer_code` (DHL `localProductCode`). */
  local_offer_code?: string | null
  /** Value-added service codes the backend offers on this product (DHL `WY`, `DD`, `II`, ...). */
  vas_available?: string[]
  /** Transit time in days, when the backend gives it. */
  transit_days?: number | null
  /** The local pickup cutoff time (HH:MM) for the collection date, when the backend gives it. */
  pickup_cutoff?: string | null
  /** Who sells the label (DHL Express direct, Boxtal). */
  seller_label?: string
  /** How the parcel reaches the carrier, when the backend knows (absent on Boxtal offers). */
  pickup_mode?: "pickup" | "dropoff"
}

// — orders, tracking, documents —

export type ShippingOrderStatus = "PENDING" | "REQUESTED" | "CONFIRMED" | "CANCELLED"
export type PackageTrackingStatus =
  | "ANNOUNCED"
  | "SHIPPED"
  | "IN_TRANSIT"
  | "OUT_FOR_DELIVERY"
  | "FAILED_ATTEMPT"
  | "REACHED_DELIVERY_PICKUP_POINT"
  | "DELIVERED"
  | "RETURNED"
  | "EXCEPTION"
export type ShippingDocumentType = "LABEL" | "PROFORMA" | "CN23" | "VOUCHER"
export type ShippingDocumentFormat = "PDF_A4" | "PDF_10x15"

export interface Money {
  value: number
  currency: string
}

export interface CarrierAddress {
  type: "RESIDENTIAL" | "BUSINESS"
  contact: {
    email: string
    phone: string
    company?: string
    lastName: string
    firstName: string
  }
  location: {
    city: string
    state?: string
    number?: string
    street: string
    postalCode: string
    countryIsoCode: string
  }
  additionalInformation?: string
}

export interface NormalizedOrder {
  id: string
  order_status: ShippingOrderStatus
  deliveryPriceExclTax: number | null
  insurancePriceExclTax: number | null
  expectedTakingOverDate: string | null
  estimatedDeliveryDate: string | null
  /** The first parcel's carrier tracking number when the order response carries one, else null. */
  tracking_number: string | null
  /** The carrier's own shipment reference when the backend returns one (absent for Boxtal). */
  carrier_shipment_ref?: string | null
  /** An import by reference: the documents the carrier still serves (DHL: the waybill copy). */
  documents?: CreatedDocument[]
  /** An import by reference: what could not be imported and why (DHL: the label, A8). */
  import_note?: string
  /** An import by reference: the tracking read it made (DHL: all checkpoints), so the import
   *  writes status and events without asking again. */
  tracking?: NormalizedTracking
  /** An import by reference: the shipper's and receiver's countries when the carrier says them
   *  (DHL: from the tracking read), so an imported return keeps its direction. */
  route?: { from_country: string | null; to_country: string | null }
}

export interface NormalizedTracking {
  tracking_number: string | null
  tracking_status: PackageTrackingStatus | null
  events: Array<{ status: PackageTrackingStatus; at: string | null; label: string | null }>
  // ISO date the parcel must be collected by before it returns to sender — present
  // ONLY for a parcel awaiting collection at a pickup point (else null). This is the
  // authoritative, carrier-reported collection deadline; an agent must use THIS to
  // decide which pickup-point parcels are "about to expire" rather than guessing a
  // deadline from the arrival date.
  pickup_deadline: string | null
}

export interface ShippingDocument {
  url: string
  type: ShippingDocumentType
  format: ShippingDocumentFormat
}

export interface ContentCategory {
  id: string
  label: string
}

/** Neutral label paper size. */
export type LabelFormat = "A4" | "10x15"

/** The document a customs declaration rests on (DHL Paperless Trade uploads its PDF). */
export interface CustomsAnchor {
  kind: "invoice" | "proforma"
  number: string | null
  date: string | null
  /** The PDF as base64, read on demand (null = not available). */
  pdfBase64: () => Promise<string | null>
}

/** Whether to book a carrier pickup with this create, and where the courier finds the parcels. */
export interface PickupPlan {
  requested: boolean
  /** Latest collection time (HH:MM, local). */
  close_time: string
  location: string | null
}

/** A reference to one upstream order/shipment: the backend's own order id. */
export interface CarrierRef {
  id: string
}

/** Everything a backend needs to buy one shipment, already resolved by the caller. */
export interface CreateRequest {
  offer_code: string
  from: CarrierAddress
  to: CarrierAddress
  parcels: Array<{ weight: number; length: number; width: number; height: number }>
  /** The declared goods value of the whole shipment (split across parcels by the backend). */
  declared: { total: number; currency: string }
  customs: {
    /** Whether the route needs a customs declaration (and there are articles to declare). */
    attach: boolean
    reason: CustomsBasis
    articles: Array<{
      description: string
      quantity: number
      unitWeight: number
      unitValue: Money
      originCountry: string
      tariffNumber?: string
      /** The invoice line's unit price in the invoice currency, never converted (A30). */
      invoiceUnitValue?: Money
    }>
    /** The invoice or proforma the declaration rests on (DHL Paperless Trade). */
    anchor?: CustomsAnchor
  }
  /** Boxtal content category numeric code, or null when none. */
  content_code: string | null
  /** The order reference the carrier echoes back. */
  external_id: string
  label_format: ShippingDocumentFormat
  /** Desired collection date (YYYY-MM-DD); absent = the carrier's proposal. */
  collection_date?: string
  // Optional fields read by backends other than Boxtal (A27); the Boxtal body ignores them.
  /** The reference the carrier stores, unique per reservation (A33). */
  carrier_reference?: string
  /** The time budget (ms) the app grants the create POST (A31). */
  deadline_ms?: number
  is_return?: boolean
  /** Buy cover; null = the backend's settings decide. */
  insured?: boolean | null
  /** The offer as re-quoted before the buy. */
  offer?: NeutralOffer
  /** Where the order came from, when the carrier wants to know. */
  source_platform?: "shopify" | null
  pickup?: PickupPlan
  /** Registration numbers for the customs declaration. */
  registration?: {
    shipper_vat: string | null
    shipper_eori: string | null
    sdt: string | null
    receiver_vat: string | null
  }
}

/** A label the backend returns at create (synchronous-label backends only). */
export interface CreatedLabel {
  bytesBase64: string
  filename: string
  mimeType: string
}

export interface CreateOutcome {
  carrier_order_id: string
  order_status: ShippingOrderStatus
  tracking_number: string | null
  carrier_shipment_ref: string | null
  /** Null for async-label backends (the label arrives later). */
  label: CreatedLabel[] | null
  // Optional results of synchronous backends (A27, A31); absent for Boxtal.
  tracking_status?: PackageTrackingStatus
  /** The carrier's id of each parcel, in parcel order. */
  piece_ids?: string[]
  /** The other documents the create returned (waybill, invoice, receipt). */
  documents?: CreatedDocument[]
  /** The optional documents the create asked for, so a missing one is known (A31). */
  requested_documents?: Array<"waybill">
  /** Carrier warnings on an accepted create. */
  warnings?: string[]
  pickup?: { requested: boolean; dispatch_confirmation_number: string | null }
  paperless_trade?: { requested: boolean; accepted: boolean }
  /** What the carrier charged, when it says. */
  charges?: Money | null
  /** The terms bought: incoterm and insured value, when the backend decides them. */
  terms?: { incoterm: "DAP" | "DDP"; insured_value: Money | null }
}

/** A non-label document returned at create. */
export type CreatedDocument = CreatedLabel & { kind: "waybill" | "invoice" | "receipt" }

export interface CancelOutcome {
  kind: "carrier_cancelled" | "local_void"
  pickupCancelled: boolean
}

/** The operation an upstream error came from: the classification is per operation. */
export type CarrierOp =
  | "quote"
  | "create"
  | "get_order"
  | "track"
  | "documents"
  | "cancel"
  | "connect"
  | "import_order"
  | "settle_order"
  | "pickup_cancel"

export type CarrierErrorKind =
  | "uncertain"
  | "validation"
  | "address"
  | "auth"
  | "account"
  | "quota"
  | "not_ready"
  | "not_found"
  | "upstream"

/** A carrier answer in neutral terms; `code` and `message` are the tool-facing texts. */
export interface NeutralCarrierError {
  kind: CarrierErrorKind
  code: string
  message: string
  status?: number
}

export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E }

/**
 * The slice of the tool context a backend uses. Declared structurally (no import of `ctx.ts`,
 * which imports from here); the app's tool context is assignable to it.
 */
export interface CarrierCtx {
  fetch: HostFetch
  connections: unknown
  // Optional (A27): the app rows, config and logger, for backends that count quota or read their
  // own settings. Every real call-site ctx carries them; Boxtal reads none.
  db?: CarrierAdminCtx["db"]
  config?: CarrierAdminCtx["config"]
  orgId?: string
  logger?: CarrierLogger
}

export interface CarrierLogger {
  info?(m: string, d?: unknown): void
  warn?(m: string, d?: unknown): void
  error?(m: string, d?: unknown): void
  debug?(m: string, d?: unknown): void
}

/**
 * The context of connection lifecycle and webhook administration: the tool context's app rows,
 * config and logger besides the carrier slice. Declared structurally, like `CarrierCtx`.
 */
export interface CarrierAdminCtx extends CarrierCtx {
  orgId: string
  db: {
    findMany(
      entity: string,
      opts?: { where?: Record<string, unknown>; limit?: number },
    ): Promise<unknown[]>
    insert(entity: string, data: Record<string, unknown>): Promise<{ id: string }>
    update(entity: string, id: string, data: Record<string, unknown>): Promise<void>
    delete(entity: string, id: string): Promise<void>
  }
  config: { get(key: string): Promise<unknown>; has(key: string): Promise<boolean> }
  // Methods OPTIONAL to match the tool context's logger (methods `... | undefined`).
  logger?: CarrierLogger
}

/** The kernel's serialized webhook request, as a manifest verifier receives it. */
export interface WebhookRequest {
  headers: Record<string, string>
  body: string
  method: string
  query: Record<string, string>
}

/** The host bridge a webhook verifier signs and checks with (the secret never leaves the host). */
export interface WebhookVerifyBridge {
  config_has: (key: string) => Promise<boolean>
  crypto_verifyHmacForConfig: (
    key: string,
    data: string,
    signature: string,
    encoding: "base64" | "hex",
  ) => Promise<boolean>
  crypto_hmacSha256Base64: (secret: string, body: string) => Promise<string>
}

export interface WebhookVerdict {
  ok: boolean
  replayKey?: string
  replayTtlSeconds?: number
  reason?: string
  sigShape?: string
}

/** A tracking webhook delivery body: the flat shape and the nested `payload.trackings` one. */
export interface TrackingWebhookBody {
  eventType?: string
  orderId?: string
  status?: string
  trackingNumber?: string | null
  trackingDateTime?: string
  id?: string
  type?: string
  shippingOrderId?: string
  payload?: {
    trackings?: Array<{
      status?: string
      trackingNumber?: string | null
      trackingDateTime?: string
    }>
    documents?: unknown[]
  }
}

/** A tracking delivery in the flat fields the handlers consume. */
export interface TrackingWebhookEvent {
  eventType: string
  orderId: string
  status?: string
  trackingNumber?: string | null
  trackingDateTime?: string
}

export interface WebhookRepairResult {
  repaired: Array<{ event_type: string; subscription_id: string }>
  failed: Array<{ event_type: string; reason: string }>
  webhook_status: "active" | "degraded"
}

/** Push-tracking backends: their subscriptions, the delivery check and parse, the upstream health. */
export interface CarrierWebhooks {
  /** Subscribe the org's callback URLs (degrades without a base URL or secret). */
  register(
    ctx: CarrierAdminCtx,
    opts: { orgId: string; baseUrl: string | undefined },
  ): Promise<void>
  /** Delete the subscriptions upstream (best effort) and locally. */
  unregister(ctx: CarrierAdminCtx): Promise<void>
  /** Re-point the stored subscriptions at the current signing secret. */
  repair(ctx: CarrierAdminCtx): Promise<WebhookRepairResult>
  verify(params: WebhookRequest, bridge: WebhookVerifyBridge): Promise<WebhookVerdict>
  parse(body: TrackingWebhookBody): TrackingWebhookEvent
  /**
   * When the upstream last saw a parcel move, for the kernel's silent-webhook check. `loadRows`
   * reads the shipments to ask about; it is called only once the backend can be read.
   */
  health(
    ctx: CarrierCtx & { logger?: CarrierLogger },
    opts: { nowMs: number; limit: number; loadRows: () => Promise<unknown[]> },
  ): Promise<UpstreamProbeResult>
}

/**
 * One carrier backend. I/O methods return the upstream answer and THROW the upstream error
 * unchanged; the call site classifies it with `classifyError(err, op)` where it catches today
 * (`null` = not a carrier answer: rethrow).
 */
export interface CarrierBackend {
  id: BackendId
  /** Who sells the label (not displayed yet). */
  sellerLabel: string
  /** The connection name in the manifest. */
  connection: string
  capabilities: BackendCapabilities
  /** Whether the backend can run for this org (connected, credentials complete). */
  ready(ctx: CarrierCtx): Promise<Result<void, { code: string; message: string }>>
  quote(ctx: CarrierCtx, req: QuoteRequest): Promise<NeutralOffer[]>
  create(ctx: CarrierCtx, req: CreateRequest): Promise<CreateOutcome>
  getShipment(ctx: CarrierCtx, ref: CarrierRef): Promise<NormalizedOrder>
  /** One tracking read per ref, in order (the batch size is the backend's). */
  trackMany(ctx: CarrierCtx, refs: CarrierRef[]): Promise<NormalizedTracking[]>
  listDocuments(ctx: CarrierCtx, ref: CarrierRef): Promise<ShippingDocument[]>
  fetchDocument(ctx: CarrierCtx, doc: ShippingDocument): Promise<{ status: number; body: string }>
  cancel(ctx: CarrierCtx, ref: CarrierRef): Promise<CancelOutcome>
  classifyError(err: unknown, op: CarrierOp): NeutralCarrierError | null
  carrierFamilyOf(offer: {
    offer_code: string | null | undefined
    carrier_name?: string | null
  }): string | null
  labelFormats(): LabelFormat[]
  // optional, presence matches capabilities
  contentCategories?(ctx: CarrierCtx): Promise<ContentCategory[]>
  findByExternalRef?(
    ctx: CarrierCtx,
    externalId: string,
    since?: string,
  ): Promise<NormalizedOrder | null>
  importByRef?(ctx: CarrierCtx, ref: CarrierRef): Promise<NormalizedOrder>
  /** Check the credentials of a new connection (`auth` = refused); other failures pass. The
   *  sender address, when the caller has one, lets a backend price a real lane (A34). */
  validateConnection?(
    ctx: CarrierCtx,
    opts?: { sender: CarrierAddress | null },
  ): Promise<Result<void, NeutralCarrierError>>
  /** Refuse a create the backend cannot buy, before anything is reserved (A34). */
  preflight?(ctx: CarrierCtx, req: CreateRequest): Promise<Result<void, NeutralCarrierError>>
  /** Cancel a booked pickup by its dispatch confirmation number. */
  cancelPickup?(ctx: CarrierCtx, dcn: string, requestorName: string): Promise<void>
  /** Fetch requested documents a create did not return; never called inside a create (A31). */
  fetchMissingDocuments?(
    ctx: CarrierCtx,
    ref: CarrierRef,
    kinds: Array<"waybill">,
    pickupYearAndMonth: string,
  ): Promise<CreatedDocument[]>
  /** Present when `capabilities.pushTracking`. */
  webhooks?: CarrierWebhooks
  /** The operator-visible shipment reference in a document URL, when the backend has one. */
  shipmentRefOfDocument?(url: string | null | undefined): string | null
}
