// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Express create (`POST /shipments`, MyDHL 3.3.1): the body, and the synchronous answer as a
// neutral outcome. The document set is decided here and nothing is fetched later inside the
// create (A31): the label, and the waybill copy only for a customs-declarable shipment (account
// number hidden); DHL's own invoice and receipt are never asked (ours is uploaded or printed).
// The reference DHL stores (`customerReferences` CU) is unique per reservation (A33).

import type {
  CarrierLogger,
  CreatedDocument,
  CreatedLabel,
  CreateOutcome,
  CreateRequest,
  ShippingDocumentFormat,
} from "../types"
import { type DhlParty, dhlParty } from "./address"
import { type DhlClient, DhlTransportError } from "./client"
import {
  type DhlExportDeclaration,
  type DhlRegistrationNumber,
  exportDeclarationOf,
  registrationNumbersOf,
} from "./customs"
import { classifyDhlError } from "./errors"
import { DhlCreateBudgetError, DhlFieldError } from "./local-errors"
import { DHL_MIN_CREATE_MS, withoutPaperlessTrade, withPaperlessTrade } from "./plt"
import { contentDescriptionOf } from "./preflight"
import type { DhlInsurance } from "./settings"
import { plannedShippingDateAndTime } from "./time"
import { termsOf } from "./vas"

/** Label templates per neutral label format (A6 is close to, not exactly, 10x15: OPEN-6). */
export const LABEL_TEMPLATES: Readonly<Record<ShippingDocumentFormat, string>> = {
  PDF_A4: "ECOM26_84_A4_001",
  PDF_10x15: "ECOM26_A6_002",
}

type ImageOption =
  | { typeCode: "label"; templateName: string }
  | { typeCode: "waybillDoc"; isRequested: boolean; hideAccountNumber: true }
  | { typeCode: "invoice" | "shipmentReceipt"; isRequested: false }

export interface DhlCreateBody {
  plannedShippingDateAndTime: string
  pickup: { isRequested: boolean; closeTime?: string; location?: string }
  productCode: string
  localProductCode?: string
  getRateEstimates: true
  accounts: Array<{ typeCode: "shipper" | "duties-taxes"; number: string }>
  valueAddedServices?: Array<{ serviceCode: string; value?: number; currency?: string }>
  outputImageProperties: {
    encodingFormat: "pdf"
    splitTransportAndWaybillDocLabels: true
    imageOptions: ImageOption[]
  }
  customerReferences?: Array<{ typeCode: "CU"; value: string }>
  customerDetails: { shipperDetails: DhlBodyParty; receiverDetails: DhlBodyParty }
  documentImages?: Array<{ typeCode: "INV" | "PNV"; imageFormat: "PDF"; content: string }>
  content: {
    packages: Array<{
      weight: number
      dimensions: { length: number; width: number; height: number }
    }>
    isCustomsDeclarable: boolean
    declaredValue: number
    declaredValueCurrency: string
    exportDeclaration?: DhlExportDeclaration
    description: string
    incoterm: "DAP" | "DDP"
    unitOfMeasurement: "metric"
  }
}

export type DhlBodyParty = DhlParty & { registrationNumbers?: DhlRegistrationNumber[] }

function withNumbers(party: DhlParty, numbers: DhlRegistrationNumber[]): DhlBodyParty {
  return numbers.length > 0 ? { ...party, registrationNumbers: numbers } : party
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

/** The declared value of a create: the export declaration's total, else the request's. */
function declaredOf(
  req: Pick<CreateRequest, "declared">,
  declaration: { total: number; currency: string } | null,
): { value: number; currency: string } {
  return declaration
    ? { value: declaration.total, currency: declaration.currency }
    : { value: round3(req.declared.total), currency: req.declared.currency }
}

/** The terms a create would buy, as an approval card shows them: the same inputs and
 *  rules as the create body, no carrier call. */
export function dhlTermsPreview(
  req: Pick<CreateRequest, "to" | "insured" | "customs" | "declared">,
  opts: { ddpMarkets?: readonly string[]; insurance?: DhlInsurance },
): NonNullable<CreateOutcome["terms"]> & { duties_account: boolean } {
  const terms = termsOf(req, declaredOf(req, exportDeclarationOf(req)), opts)
  const cover = terms.vas.find((v) => v.serviceCode === "II")
  return {
    incoterm: terms.incoterm,
    duties_account: terms.dutiesAccount,
    insured_value:
      cover?.value !== undefined && cover.currency
        ? { value: cover.value, currency: cover.currency }
        : null,
  }
}

/** The terms a posted body bought. */
function boughtTermsOf(body: DhlCreateBody): NonNullable<CreateOutcome["terms"]> {
  const cover = (body.valueAddedServices ?? []).find((v) => v.serviceCode === "II")
  return {
    incoterm: body.content.incoterm,
    insured_value:
      cover?.value !== undefined && cover.currency
        ? { value: cover.value, currency: cover.currency }
        : null,
  }
}

/** The create body for a request the preflight accepted. */
export function createBody(
  req: CreateRequest,
  opts: {
    accountNumber: string
    nowMs: number
    /** Destinations shipped DDP (`dhl_ddp_markets`). */
    ddpMarkets?: readonly string[]
    /** The cover policy (`dhl_insurance`). */
    insurance?: DhlInsurance
    logger?: CarrierLogger
  },
): DhlCreateBody {
  const planned = plannedShippingDateAndTime(opts.nowMs, req.from.location.countryIsoCode, {
    cutoff: req.offer?.pickup_cutoff ?? null,
    closeTime: req.pickup?.close_time ?? null,
    isReturn: req.is_return === true,
  })
  if (planned === null) {
    throw new DhlFieldError(
      "shipper.countryCode",
      `DHL Express: no planned shipping time can be computed for the sender country ${req.from.location.countryIsoCode}`,
    )
  }
  const declarable = req.customs.attach
  // S27: a declaration is in the invoice currency and its value is the sum of its lines.
  const declaration = exportDeclarationOf(req)
  const numbers = registrationNumbersOf(req)
  const declared = declaredOf(req, declaration)
  const terms = termsOf(req, declared, opts)
  const localProductCode = req.offer?.local_offer_code
  // A return is collected from the customer, never by the org's pickup (S24, T12).
  const pickup = req.is_return === true ? undefined : req.pickup
  return {
    plannedShippingDateAndTime: planned,
    pickup: pickup?.requested
      ? {
          isRequested: true,
          closeTime: pickup.close_time,
          ...(pickup.location ? { location: pickup.location } : {}),
        }
      : { isRequested: false },
    productCode: req.offer?.offer_code ?? req.offer_code,
    ...(localProductCode ? { localProductCode } : {}),
    getRateEstimates: true,
    accounts: [
      { typeCode: "shipper", number: opts.accountNumber },
      ...(terms.dutiesAccount
        ? [{ typeCode: "duties-taxes" as const, number: opts.accountNumber }]
        : []),
    ],
    ...(terms.vas.length > 0 ? { valueAddedServices: terms.vas } : {}),
    outputImageProperties: {
      encodingFormat: "pdf",
      splitTransportAndWaybillDocLabels: true,
      imageOptions: [
        { typeCode: "label", templateName: LABEL_TEMPLATES[req.label_format] },
        { typeCode: "waybillDoc", isRequested: declarable, hideAccountNumber: true },
        { typeCode: "invoice", isRequested: false },
        { typeCode: "shipmentReceipt", isRequested: false },
      ],
    },
    ...(req.carrier_reference
      ? { customerReferences: [{ typeCode: "CU", value: req.carrier_reference }] }
      : {}),
    customerDetails: {
      shipperDetails: withNumbers(dhlParty(req.from), numbers.shipper),
      receiverDetails: withNumbers(dhlParty(req.to), numbers.receiver),
    },
    content: {
      packages: req.parcels.map((p) => ({
        weight: Math.max(0.001, round3(p.weight)),
        dimensions: {
          length: Math.max(1, round3(p.length)),
          width: Math.max(1, round3(p.width)),
          height: Math.max(1, round3(p.height)),
        },
      })),
      isCustomsDeclarable: declarable,
      declaredValue: declared.value,
      declaredValueCurrency: declared.currency,
      ...(declaration
        ? {
            exportDeclaration: {
              lineItems: declaration.lineItems,
              ...(declaration.invoice ? { invoice: declaration.invoice } : {}),
              exportReasonType: declaration.exportReasonType,
            },
          }
        : {}),
      description: contentDescriptionOf(req),
      incoterm: terms.incoterm,
      unitOfMeasurement: "metric",
    },
  }
}

// — answer readers —

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? { ...v } : null
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null
}

function mimeOf(imageFormat: string | null): string {
  switch ((imageFormat ?? "PDF").toUpperCase()) {
    case "PDF":
      return "application/pdf"
    case "PNG":
      return "image/png"
    case "JPEG":
    case "JPG":
      return "image/jpeg"
    default:
      return "application/octet-stream"
  }
}

function extOf(mimeType: string): string {
  if (mimeType === "application/pdf") return "pdf"
  if (mimeType === "image/png") return "png"
  if (mimeType === "image/jpeg") return "jpg"
  return "bin"
}

/**
 * The neutral outcome of a 2xx create answer. No AWB in it = the outcome is unknown (a
 * `DhlTransportError`, classified uncertain: the label may have been bought).
 */
export function createOutcomeOf(
  json: unknown,
  req: Pick<CreateRequest, "customs" | "pickup">,
  opts: { accountNumber: string; url: string; logger?: CarrierLogger },
): CreateOutcome {
  const body = rec(json)
  const awb = str(body?.shipmentTrackingNumber)
  if (!body || awb === null) {
    throw new DhlTransportError(
      {
        what: "POST /shipments",
        url: opts.url,
        cause: "answer 2xx without a shipment tracking number",
      },
      opts.accountNumber,
    )
  }
  const labels: CreatedLabel[] = []
  const documents: CreatedDocument[] = []
  const dropped: string[] = []
  for (const entry of arr(body.documents)) {
    const d = rec(entry)
    const content = str(d?.content)
    const typeCode = str(d?.typeCode)
    if (!d || content === null || typeCode === null) continue
    const mimeType = mimeOf(str(d.imageFormat))
    if (typeCode === "label") {
      labels.push({
        bytesBase64: content,
        filename: `dhl-label-${awb}-${labels.length + 1}.${extOf(mimeType)}`,
        mimeType,
      })
    } else if (typeCode === "waybillDoc") {
      documents.push({
        kind: "waybill",
        bytesBase64: content,
        filename: `dhl-waybill-${awb}-${documents.length + 1}.${extOf(mimeType)}`,
        mimeType,
      })
    } else {
      dropped.push(typeCode)
    }
  }
  if (dropped.length > 0) {
    opts.logger?.warn?.("dhl create: unrequested documents dropped", { awb, documents: dropped })
  }
  let charges: CreateOutcome["charges"] = null
  for (const c of arr(body.shipmentCharges)) {
    const r = rec(c)
    if (r?.currencyType === "BILLC" && typeof r.price === "number" && str(r.priceCurrency)) {
      charges = { value: r.price, currency: String(r.priceCurrency) }
    }
  }
  const pieceIds = arr(body.packages)
    .map((p) => str(rec(p)?.trackingNumber))
    .filter((id): id is string => id !== null)
  const warnings = arr(body.warnings).filter((w): w is string => typeof w === "string")
  return {
    carrier_order_id: awb,
    order_status: "CONFIRMED",
    tracking_number: awb,
    carrier_shipment_ref: null,
    tracking_status: "ANNOUNCED",
    label: labels.length > 0 ? labels : null,
    piece_ids: pieceIds,
    documents,
    requested_documents: req.customs.attach ? ["waybill"] : [],
    warnings,
    pickup: {
      requested: req.pickup?.requested ?? false,
      dispatch_confirmation_number: str(body.dispatchConfirmationNumber),
    },
    charges,
  }
}

/**
 * Buy one shipment. `dryRun` asks DHL to validate only (live test runs). With Paperless Trade, a
 * lone WY-lane refusal (a 4xx: nothing was created) is retried once without WY, only while the
 * create's time budget still grants a create (DT-5); the quota meter counts both calls.
 */
export async function dhlCreate(
  client: DhlClient,
  req: CreateRequest,
  opts: {
    accountNumber: string
    nowMs: number
    /** The clock the retry's budget check reads (default: the start time never moves). */
    now?: () => number
    logger?: CarrierLogger
    dryRun?: boolean
    ddpMarkets?: readonly string[]
    insurance?: DhlInsurance
  },
): Promise<CreateOutcome> {
  const plt = await withPaperlessTrade(req, createBody(req, opts), opts.logger)
  const deadlineAt = req.deadline_ms !== undefined ? opts.nowMs + req.deadline_ms : undefined
  const post = (body: DhlCreateBody) =>
    client.request({
      method: "POST",
      path: "/shipments",
      ...(opts.dryRun ? { query: { validateDataOnly: true } } : {}),
      body,
      ...(deadlineAt !== undefined ? { deadline: { atMs: deadlineAt } } : {}),
    })
  let res: Awaited<ReturnType<typeof post>>
  let accepted = plt.requested
  try {
    res = await post(plt.body)
  } catch (err) {
    if (!plt.requested || classifyDhlError(err, "create")?.code !== "plt_lane_refused") throw err
    const now = opts.now ? opts.now() : opts.nowMs
    if (deadlineAt !== undefined && deadlineAt - now < DHL_MIN_CREATE_MS) {
      throw new DhlCreateBudgetError(
        "DHL Express: DHL refused Paperless Trade on this lane and too little time is left in this call to buy without it; nothing was bought. Run it again.",
      )
    }
    opts.logger?.info?.("dhl paperless trade refused on this lane: retrying without it")
    accepted = false
    res = await post(withoutPaperlessTrade(plt.body))
  }
  const outcome = createOutcomeOf(res.json, req, {
    accountNumber: opts.accountNumber,
    url: "/shipments",
    logger: opts.logger,
  })
  return {
    ...outcome,
    // Paperless Trade is a customs question: a shipment that declares no customs (within the EU,
    // domestic) records none, so nothing downstream reads it as paper copies owed.
    ...(req.customs.attach ? { paperless_trade: { requested: plt.requested, accepted } } : {}),
    terms: boughtTermsOf(plt.body),
  }
}
