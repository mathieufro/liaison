// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The one HTTP client every DHL Express (MyDHL API 3.3.1) call goes through.
//
// Credentials: the app never sees the API key or secret. Every request carries the host's
// basic-auth object for the `dhl_express` connection, and the host writes the Authorization
// header itself. The account number is a readable connection setting (it is printed on every
// waybill) but it never goes into a message: every error below redacts it from its text, its
// URL, its details and its cause, so `String(err)` anywhere prints `***` instead.
//
// Budgets: QuickJS has no timers, so a request in flight cannot be interrupted from here. Each
// request carries a `timeoutMs` hint per operation, and a caller's deadline both lowers the hint
// and refuses to start a request once spent.
//
// Quota: the meter is asked before each request (`rates` for POST /rates, `other` otherwise). A
// refusal or a meter failure sends nothing; a 429 tells the meter, then throws.

import { readConnectionSettings } from "@liaison/app-sdk/connection-credentials"
import type { Deadline } from "../../lib/http-budget"
import type { HostFetch, Result } from "../types"
import type { DhlCallKind, QuotaMeter } from "./quota-meter"

/** The interface version DHL expects in `x-version`. */
export const DHL_API_VERSION = "3.3.1"
export const DHL_CONNECTION = "dhl_express"

export type DhlEnvironment = "test" | "production"

export const DHL_BASE_URLS: Readonly<Record<DhlEnvironment, string>> = {
  test: "https://express.api.dhl.com/mydhlapi/test",
  production: "https://express.api.dhl.com/mydhlapi",
}

/** Per-request time hints (ms). Rates are interactive; a shipment POST may use the write ceiling. */
export const DHL_TIMEOUTS = {
  rates: 15_000,
  write: 30_000,
  read: 10_000,
} as const

const DETAIL_MAX = 300

/**
 * Replace the account number in `text` with `***`, wherever it stands as a whole number (in a
 * URL query too): never inside a longer digit run, so a short account mangles no other number.
 */
export function redactAccount(text: string, accountNumber: string): string {
  if (!accountNumber) return text
  const escaped = accountNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return text.replace(new RegExp(`(?<!\\d)${escaped}(?!\\d)`, "g"), "***")
}

/**
 * When a 429's `Retry-After` (seconds, or an HTTP date) says to resume, as epoch ms; undefined
 * when absent or unreadable (the meter then waits for the next UTC midnight).
 */
export function retryAfterMs(headers: Record<string, string>, nowMs: number): number | undefined {
  const entry = Object.entries(headers).find(([k]) => k.toLowerCase() === "retry-after")
  const value = entry?.[1]?.trim() ?? ""
  if (value === "") return undefined
  if (/^\d+$/.test(value)) return nowMs + Number(value) * 1000
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : at
}

/** DHL answered with a non-2xx status (problem+json when it could be parsed). */
export class DhlApiError extends Error {
  readonly status: number
  readonly title: string | null
  readonly detail: string
  /** The problem's own `status` or `code` string (the 500 examples use `code`). */
  readonly code: string | null
  readonly additionalDetails: string[]
  readonly instance: string | null
  readonly invocationId: string | null
  readonly messageReference: string
  readonly url: string
  constructor(
    init: {
      status: number
      title: string | null
      detail: string
      code: string | null
      additionalDetails: string[]
      instance: string | null
      invocationId: string | null
      messageReference: string
      method: string
      url: string
    },
    accountNumber: string,
  ) {
    const r = (s: string) => redactAccount(s, accountNumber)
    const url = r(init.url)
    // Redacted first, cut after: an account straddling the cut leaves no prefix behind.
    const detail = r(init.detail).slice(0, DETAIL_MAX)
    super(r(`DHL Express ${init.method} ${pathOf(init.url)} failed (${init.status}): `) + detail)
    this.name = "DhlApiError"
    this.status = init.status
    this.title = init.title === null ? null : r(init.title)
    this.detail = detail
    this.code = init.code
    this.additionalDetails = init.additionalDetails.map(r)
    this.instance = init.instance === null ? null : r(init.instance)
    this.invocationId = init.invocationId
    this.messageReference = init.messageReference
    this.url = url
  }
}

/** The request may have reached DHL but no usable answer came back: the outcome is unknown. */
export class DhlTransportError extends Error {
  /** The host cut the answer at its size cap (the label may still have been bought). */
  readonly responseTooLarge: boolean
  readonly url: string
  override readonly cause: Error
  constructor(init: { what: string; url: string; cause: unknown }, accountNumber: string) {
    const r = (s: string) => redactAccount(s, accountNumber)
    const causeText = r(errorText(init.cause))
    super(r(`DHL Express ${init.what} failed: ${causeText}`))
    this.name = "DhlTransportError"
    this.url = r(init.url)
    this.cause = new Error(causeText)
    this.responseTooLarge = /Response body exceeds \d+ bytes/.test(causeText)
  }
}

/** The daily quota refused the call: nothing was sent. */
export class DhlQuotaError extends Error {
  readonly kind: DhlCallKind
  constructor(kind: DhlCallKind, message: string, accountNumber: string) {
    super(redactAccount(message, accountNumber))
    this.name = "DhlQuotaError"
    this.kind = kind
  }
}

/** Nothing was sent (the quota could not be read, or the caller's budget is spent). */
export class DhlNotSentError extends Error {
  override readonly cause: Error
  constructor(what: string, cause: unknown, accountNumber: string) {
    const causeText = redactAccount(errorText(cause), accountNumber)
    super(redactAccount(`DHL Express ${what} not sent: ${causeText}`, accountNumber))
    this.name = "DhlNotSentError"
    this.cause = new Error(causeText)
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message || err.name
  return String(err)
}

function pathOf(url: string): string {
  const q = url.indexOf("?")
  const noQuery = q === -1 ? url : url.slice(0, q)
  const i = noQuery.indexOf("/mydhlapi")
  if (i === -1) return noQuery
  return noQuery.slice(i + "/mydhlapi".length).replace(/^\/test(?=\/)/, "")
}

/** A UUIDv4 from Math.random (QuickJS has no `crypto`): a message reference, not a secret. */
function uuidV4(): string {
  const hex = (n: number) =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("")
  const variant = "89ab"[Math.floor(Math.random() * 4)] ?? "8"
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(12)}`
}

type QueryValue = string | number | boolean | undefined | null | Array<string | number>

export interface DhlRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE"
  /** Path under the API base, starting with `/` (e.g. `/rates`). */
  path: string
  query?: Record<string, QueryValue>
  /** JSON body (POST/PATCH). */
  body?: unknown
  /** The caller's deadline for this logical call (a create with its retry shares one). */
  deadline?: Pick<Deadline, "atMs">
}

export interface DhlResponse {
  status: number
  /** The parsed body; null when the body was empty. */
  json: unknown
}

export interface DhlClientOptions {
  fetch: HostFetch
  environment: DhlEnvironment
  accountNumber: string
  meter: QuotaMeter
  /** The app version (cut to 15 for the 3PV version headers). */
  appVersion: string
  /** Where the order came from: `shopify` adds the webstore header. */
  sourcePlatform: "shopify" | null
  now?: () => number
}

export interface DhlClient {
  readonly environment: DhlEnvironment
  request(req: DhlRequest): Promise<DhlResponse>
}

function buildQuery(query: Record<string, QueryValue> | undefined): string {
  if (!query) return ""
  const parts: string[] = []
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    const values = Array.isArray(value) ? value : [value]
    for (const v of values)
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`)
  }
  return parts.length > 0 ? `?${parts.join("&")}` : ""
}

function callKindOf(req: DhlRequest): DhlCallKind {
  return req.method === "POST" && req.path === "/rates" ? "rates" : "other"
}

function timeoutOf(req: DhlRequest): number {
  if (req.method === "POST" && req.path === "/rates") return DHL_TIMEOUTS.rates
  if (req.method === "POST" || req.method === "PATCH") return DHL_TIMEOUTS.write
  return DHL_TIMEOUTS.read
}

function stringOr(v: unknown): string | null {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : null
}

/** Read a problem+json body; tolerant of missing keys and of `code` in place of `status`. */
function readProblem(body: string): {
  title: string | null
  detail: string | null
  code: string | null
  additionalDetails: string[]
  instance: string | null
  invocationId: string | null
} | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
  const o: Record<string, unknown> = { ...parsed }
  const details = Array.isArray(o.additionalDetails)
    ? o.additionalDetails.filter((d): d is string => typeof d === "string")
    : []
  return {
    title: stringOr(o.title),
    detail: stringOr(o.detail) ?? stringOr(o.message),
    code: stringOr(o.status) ?? stringOr(o.code),
    additionalDetails: details,
    instance: stringOr(o.instance),
    invocationId: stringOr(o.invocationId),
  }
}

export function createDhlClient(opts: DhlClientOptions): DhlClient {
  const account = opts.accountNumber
  const now = opts.now ?? (() => Date.now())
  const version = opts.appVersion.slice(0, 15)
  const base = DHL_BASE_URLS[opts.environment]

  return {
    environment: opts.environment,
    async request(req) {
      const url = `${base}${req.path}${buildQuery(req.query)}`
      const what = `${req.method} ${req.path}`
      let timeoutMs: number = timeoutOf(req)
      if (req.deadline) {
        const left = req.deadline.atMs - now()
        if (left <= 0) throw new DhlNotSentError(what, "the call's time budget is spent", account)
        timeoutMs = Math.min(timeoutMs, left)
      }

      const kind = callKindOf(req)
      let decision: Awaited<ReturnType<QuotaMeter["before"]>>
      try {
        decision = await opts.meter.before(kind)
      } catch (err) {
        throw new DhlNotSentError(what, err, account)
      }
      if (!decision.allowed) throw new DhlQuotaError(kind, decision.message, account)

      const messageReference = uuidV4()
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Message-Reference": messageReference,
        "x-version": DHL_API_VERSION,
        "Plugin-Name": "Liaison",
        "Plugin-Version": version,
        "Shipping-System-Platform-Name": "Liaison",
        "Shipping-System-Platform-Version": version,
      }
      if (opts.sourcePlatform === "shopify") headers["Webstore-Platform-Name"] = "Shopify"

      let res: Awaited<ReturnType<HostFetch>>
      try {
        res = await opts.fetch(url, {
          method: req.method,
          headers,
          ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
          timeoutMs,
          auth: { connection: DHL_CONNECTION, scheme: "basic", fields: ["apiKey", "apiSecret"] },
        })
      } catch (err) {
        throw new DhlTransportError({ what, url, cause: err }, account)
      }

      if (res.status >= 200 && res.status < 300) {
        if (res.body.trim() === "") return { status: res.status, json: null }
        try {
          return { status: res.status, json: JSON.parse(res.body) }
        } catch {
          throw new DhlTransportError(
            { what, url, cause: `answer ${res.status} is not JSON` },
            account,
          )
        }
      }

      if (res.status === 429) {
        try {
          await opts.meter.exhausted(retryAfterMs(res.headers, now()))
        } catch {
          // The 429 itself is the hard stop; a meter that cannot record it changes nothing here.
        }
      }
      const problem = readProblem(res.body)
      throw new DhlApiError(
        {
          status: res.status,
          title: problem?.title ?? null,
          detail: problem?.detail ?? res.body,
          code: problem?.code ?? null,
          additionalDetails: problem?.additionalDetails ?? [],
          instance: problem?.instance ?? null,
          invocationId: problem?.invocationId ?? null,
          messageReference,
          method: req.method,
          url,
        },
        account,
      )
    },
  }
}

export interface DhlConnection {
  environment: DhlEnvironment
  accountNumber: string
}

const NOT_CONNECTED = { code: "dhl_not_connected", message: "DHL Express not connected" }

/**
 * The DHL connection's readable settings (`environment`, `accountNumber`); the key and secret
 * are checked for presence only. Empty = unset. The account number is never echoed back.
 */
export async function readDhlConnection(
  connections: unknown,
): Promise<Result<DhlConnection, { code: string; message: string }>> {
  const read = await readConnectionSettings(connections, DHL_CONNECTION, [
    "apiKey",
    "apiSecret",
    "accountNumber",
    "environment",
  ])
  if (!read.ok) {
    if (read.reason === "incomplete") {
      return {
        ok: false,
        error: {
          code: NOT_CONNECTED.code,
          message: `DHL Express connection incomplete, missing: ${read.missing.join(", ")}`,
        },
      }
    }
    return { ok: false, error: NOT_CONNECTED }
  }
  // "Test" or " production " as typed reads as the badge spells it.
  const environment = (read.values.environment ?? "").trim().toLowerCase()
  if (environment !== "test" && environment !== "production") {
    return {
      ok: false,
      error: {
        code: NOT_CONNECTED.code,
        message: `DHL Express environment must be 'test' or 'production', got '${environment}'`,
      },
    }
  }
  const accountNumber = (read.values.accountNumber ?? "").replace(/\s+/g, "")
  if (!/^\d{1,12}$/.test(accountNumber)) {
    return {
      ok: false,
      error: {
        code: NOT_CONNECTED.code,
        message: "DHL Express account number must be 1 to 12 digits",
      },
    }
  }
  return { ok: true, value: { environment, accountNumber } }
}
