// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express backend (MyDHL API 3.3.1) behind the carrier seam. Synchronous label (the
// label comes back with the create), no push tracking, no upstream cancel (a local void), and a
// courier pickup booked with the create. Every call goes through `client.ts` (host basic auth,
// quota meter); the account number is read from the connection and never printed.

import type {
  CarrierAddress,
  CarrierBackend,
  CarrierCtx,
  NeutralCarrierError,
  QuoteRequest,
  Result,
} from "../types"
import { createDhlClient, type DhlClient, type DhlConnection, readDhlConnection } from "./client"
import { dhlCreate } from "./create"
import { dhlFetchDocuments } from "./documents"
import { classifyDhlError } from "./errors"
import { DhlNoAccountPriceError } from "./local-errors"
import { dhlCancelPickup } from "./pickup"
import { dhlCreatePreflight } from "./preflight"
import { type QuotaMeter, quotaMeterFor } from "./quota-meter"
import { dhlRates } from "./rates"
import { readDhlDdpMarkets, readDhlInsurance, readDhlQuotaPerDay } from "./settings"
import {
  DhlAmbiguousReferenceError,
  dhlShipmentsByReference,
  dhlTrackChunk,
  dhlTrackMany,
  untracked,
} from "./tracking"

/** The app version sent in DHL's 3PV headers (kept equal to the manifest's, a test pins it). */
export const DHL_PLUGIN_VERSION = "0.30.0"

/** Test seam: the clock the DHL backend plans shipping times with. */
let clock: () => number = () => Date.now()
export const DhlBackendTestAccess = {
  setNow(now: () => number): void {
    clock = now
  },
  reset(): void {
    clock = () => Date.now()
  },
}

export function dhlNow(): number {
  return clock()
}

/** The connection and a client for one logical call. */
export async function dhlSession(
  ctx: CarrierCtx,
  opts: { sourcePlatform?: "shopify" | null } = {},
): Promise<{ client: DhlClient; connection: DhlConnection }> {
  const read = await readDhlConnection(ctx.connections)
  if (!read.ok) throw new DhlNotConnectedError(read.error.message)
  const perDay = await readDhlQuotaPerDay(ctx)
  const client = createDhlClient({
    fetch: ctx.fetch,
    environment: read.value.environment,
    accountNumber: read.value.accountNumber,
    meter: quotaMeterFor(ctx, "dhl_express", perDay, clock),
    appVersion: DHL_PLUGIN_VERSION,
    sourcePlatform: opts.sourcePlatform ?? null,
    now: clock,
  })
  return { client, connection: read.value }
}

/** No daily gate: the connect check's own call. */
const UNMETERED: QuotaMeter = {
  before: async () => ({ allowed: true }),
  exhausted: async () => {},
}

/**
 * The connect check's rates call on a CANDIDATE key: outside the stored daily meter, so a
 * new or replacement key is checked even when today's share of the stored key is spent (the
 * candidate may be another DHL app with its own allowance). DHL's own 429 still answers, and is
 * not recorded against the stored key.
 */
export async function dhlProbeQuote(ctx: CarrierCtx, req: QuoteRequest) {
  const read = await readDhlConnection(ctx.connections)
  if (!read.ok) throw new DhlNotConnectedError(read.error.message)
  const client = createDhlClient({
    fetch: ctx.fetch,
    environment: read.value.environment,
    accountNumber: read.value.accountNumber,
    meter: UNMETERED,
    appVersion: DHL_PLUGIN_VERSION,
    sourcePlatform: null,
    now: clock,
  })
  return dhlRates(client, req, {
    accountNumber: read.value.accountNumber,
    nowMs: clock(),
    logger: ctx.logger,
  })
}

/** The connection is missing or incomplete (the registry's `ready` says the same first). */
export class DhlNotConnectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DhlNotConnectedError"
  }
}

class DhlUnsupportedError extends Error {
  constructor(what: string) {
    super(`DHL Express: ${what} is not available for DHL Express shipments yet`)
    this.name = "DhlUnsupportedError"
  }
}

function unsupported(what: string): never {
  throw new DhlUnsupportedError(what)
}

function classify(err: unknown, op: Parameters<CarrierBackend["classifyError"]>[1]) {
  if (err instanceof DhlNotConnectedError) {
    return { kind: "not_ready" as const, code: "dhl_not_connected", message: err.message }
  }
  if (err instanceof DhlAmbiguousReferenceError) {
    return {
      kind: "validation" as const,
      code: "carrier_reference_ambiguous",
      message: err.message,
    }
  }
  if (err instanceof DhlUnsupportedError) {
    return { kind: "validation" as const, code: "not_supported_by_backend", message: err.message }
  }
  return classifyDhlError(err, op)
}

/** A quote of one 1 kg parcel on a lane, for the connection check. */
function probeRequest(from: CarrierAddress, toCountry: string, to?: CarrierAddress): QuoteRequest {
  const party = (a: CarrierAddress) => ({
    country: a.location.countryIsoCode,
    postalCode: a.location.postalCode,
    city: a.location.city,
    type: "entreprise",
    ...(a.location.state ? { state: a.location.state } : {}),
  })
  const exportTo =
    toCountry === "US"
      ? { country: "US", postalCode: "10001", city: "New York", type: "entreprise", state: "NY" }
      : { country: "GB", postalCode: "EC1A 1BB", city: "London", type: "entreprise" }
  return {
    from: party(from),
    to: to ? party(to) : exportTo,
    parcels: [{ weight: 1, length: 10, width: 10, height: 10 }],
    customs_declarable: !to,
  }
}

/**
 * The connect check (A9, A34): one rates call on the sender's own lane carrying the account;
 * an account with no price there (export-only) is asked once more on an export lane. Without
 * a sender address the check is deferred: the connection activates, the first quote reports.
 */
async function validateConnection(
  ctx: CarrierCtx,
  opts?: { sender: CarrierAddress | null },
): Promise<Result<void, NeutralCarrierError>> {
  const sender = opts?.sender ?? null
  if (!sender) {
    ctx.logger?.info?.("dhl connect check deferred", { deferred: "sender_address_missing" })
    return { ok: true, value: undefined }
  }
  const fail = (err: unknown): Result<void, NeutralCarrierError> | null => {
    const c = classify(err, "connect")
    if (!c) return null
    if (c.kind === "auth") return { ok: false, error: { ...c, code: "carrier_auth" } }
    if (c.kind === "account") return { ok: false, error: c }
    return null
  }
  const noPrice: NeutralCarrierError = {
    kind: "account",
    code: "carrier_account_invalid",
    message: "DHL Express: DHL priced no product for this account number; check the account number",
  }
  let session: Awaited<ReturnType<typeof dhlSession>>
  try {
    session = await dhlSession(ctx)
  } catch (err) {
    return { ok: false, error: classify(err, "connect") ?? noPrice }
  }
  const lanes = [
    probeRequest(sender, sender.location.countryIsoCode, sender),
    probeRequest(sender, sender.location.countryIsoCode === "US" ? "GB" : "US"),
  ]
  for (const lane of lanes) {
    try {
      const offers = await dhlRates(session.client, lane, {
        accountNumber: session.connection.accountNumber,
        nowMs: clock(),
        logger: ctx.logger,
      })
      if (offers.length > 0) return { ok: true, value: undefined }
    } catch (err) {
      if (err instanceof DhlNoAccountPriceError) continue
      const refused = fail(err)
      if (refused) return refused
      // Anything else (quota, DHL down, a lane DHL cannot price) does not prove the account bad.
      return { ok: true, value: undefined }
    }
  }
  return { ok: false, error: noPrice }
}

/** A DHL shipment as a neutral order: it exists once DHL answered, so it is CONFIRMED. */
function confirmed(awb: string) {
  return {
    id: awb,
    order_status: "CONFIRMED" as const,
    deliveryPriceExclTax: null,
    insurancePriceExclTax: null,
    expectedTakingOverDate: null,
    estimatedDeliveryDate: null,
    tracking_number: awb,
  }
}

/** The connection read, for neutral code (which never imports the DHL client itself). */
export { readDhlConnection }

export const dhlBackend: CarrierBackend = {
  id: "dhl_express",
  sellerLabel: "DHL Express",
  connection: "dhl_express",
  capabilities: {
    asyncLabel: false,
    pushTracking: false,
    cancel: false,
    pickup: true,
    paperlessTrade: true,
    ddp: true,
    insurance: true,
    returns: true,
  },
  async ready(ctx) {
    const read = await readDhlConnection(ctx.connections)
    return read.ok ? { ok: true, value: undefined } : { ok: false, error: read.error }
  },
  async quote(ctx, req) {
    const { client, connection } = await dhlSession(ctx)
    return dhlRates(client, req, {
      accountNumber: connection.accountNumber,
      nowMs: clock(),
      logger: ctx.logger,
    })
  },
  async create(ctx, req) {
    const { client, connection } = await dhlSession(ctx, {
      sourcePlatform: req.source_platform ?? null,
    })
    const [ddpMarkets, insurance] = await Promise.all([
      readDhlDdpMarkets(ctx),
      readDhlInsurance(ctx),
    ])
    return dhlCreate(client, req, {
      accountNumber: connection.accountNumber,
      nowMs: clock(),
      now: clock,
      logger: ctx.logger,
      ddpMarkets,
      insurance,
    })
  },
  // A DHL shipment exists once its create answered: the order is CONFIRMED (a void is local, the
  // row says CANCELLED); one tracking read gives its latest status.
  async getShipment(ctx, ref) {
    const { client } = await dhlSession(ctx)
    const [read] = await dhlTrackChunk(client, [ref.id], {
      view: "last-checkpoint",
      logger: ctx.logger,
      notFoundAsUntracked: true,
    })
    return {
      id: ref.id,
      order_status: "CONFIRMED",
      deliveryPriceExclTax: null,
      insurancePriceExclTax: null,
      expectedTakingOverDate: null,
      estimatedDeliveryDate: null,
      tracking_number: read?.tracking_number ?? ref.id,
    }
  },
  async trackMany(ctx, refs) {
    if (refs.length === 0) return []
    const { client } = await dhlSession(ctx)
    return dhlTrackMany(
      client,
      refs.map((r) => r.id),
      { logger: ctx.logger },
    )
  },
  /**
   * The shipment an uncertain create bought, found by its unique reference (A33) around the day
   * it was made; AWBs another shipment row already holds are not candidates. One left = adopted;
   * several = never adopted (M3: `carrier_reference_ambiguous`); none = null.
   */
  async findByExternalRef(ctx, reference, since) {
    const { client, connection } = await dhlSession(ctx)
    const found = await dhlShipmentsByReference(client, reference, {
      accountNumber: connection.accountNumber,
      since: since ?? new Date(clock()).toISOString(),
      logger: ctx.logger,
    })
    if (found.length === 0) return null
    const held = new Set<string>()
    if (ctx.db) {
      const rows = await ctx.db.findMany("shipment", {
        where: { carrier_order_id: { in: found } },
        limit: found.length,
      })
      for (const r of rows) {
        const awb =
          typeof r === "object" && r !== null && "carrier_order_id" in r ? r.carrier_order_id : null
        if (typeof awb === "string") held.add(awb)
      }
    }
    const free = found.filter((awb) => !held.has(awb))
    if (free.length > 1) throw new DhlAmbiguousReferenceError()
    const [awb] = free
    if (!awb) return null
    return confirmed(awb)
  },
  /**
   * A shipment made outside Liaison, by AWB (parity row 32): its tracking (all checkpoints: the
   * first event dates the waybill) and the waybill copy. The label is never served again (A8).
   */
  async importByRef(ctx, ref) {
    const { client, connection } = await dhlSession(ctx)
    const [read] = await dhlTrackChunk(client, [ref.id], {
      view: "all-checkpoints",
      logger: ctx.logger,
    })
    const month = (read?.first_event_at ?? new Date(clock()).toISOString()).slice(0, 7)
    const documents = await dhlFetchDocuments(client, ref.id, ["waybill"], {
      accountNumber: connection.accountNumber,
      pickupYearAndMonth: month,
      logger: ctx.logger,
    })
    const tracking = read ?? untracked(ref.id)
    return {
      ...confirmed(ref.id),
      documents,
      tracking: {
        tracking_number: tracking.tracking_number,
        tracking_status: tracking.tracking_status,
        events: tracking.events,
        pickup_deadline: tracking.pickup_deadline,
      },
      route: { from_country: tracking.shipper_country, to_country: tracking.receiver_country },
      import_note:
        "DHL Express does not serve a shipment's label again: the label is not retrievable, print it from MyDHL+",
    }
  },
  // A8: the label stored at create is the only label source.
  listDocuments: async () => [],
  fetchDocument: async () => unsupported("fetching a document"),
  cancel: async () => unsupported("cancel"),
  classifyError: classify,
  carrierFamilyOf: () => "dhl",
  labelFormats: () => ["A4", "10x15"],
  validateConnection,
  async fetchMissingDocuments(ctx, ref, kinds, pickupYearAndMonth) {
    const { client, connection } = await dhlSession(ctx)
    return dhlFetchDocuments(client, ref.id, kinds, {
      accountNumber: connection.accountNumber,
      pickupYearAndMonth,
      logger: ctx.logger,
    })
  },
  // Async (A34) so the backend can read its own settings for setting-driven checks.
  preflight: (ctx, req) => dhlCreatePreflight(ctx, req),
  async cancelPickup(ctx, dcn, requestorName) {
    const { client } = await dhlSession(ctx)
    await dhlCancelPickup(client, dcn, requestorName)
  },
}
