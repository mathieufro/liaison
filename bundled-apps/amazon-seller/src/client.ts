// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Selling Partner API over `ctx.fetch`. No secret enters the app: every call
// names the `amazon` connection and the host exchanges its refresh token for a
// Login with Amazon access token (the RFC 6749 refresh-token grant posted to
// api.amazon.com, cached until 60 s before `expires_in`, dropped on a 401) and
// sends it as the `x-amz-access-token` header, only towards the connection's own
// allowedDomains. No AWS SigV4: SP-API stopped requiring it in October 2023.
//
// Throttling: a 429 or 503 is retried, at most MAX_TRIES calls in all, after an
// exponential backoff with jitter whose base honours the operation's rate
// (`x-amzn-RateLimit-Limit`, requests per second). The sandbox has no timers, so
// the wait is the connection limiter's pause (`ctx.limiter.pause`), which every
// later call of the connection honours; a wait longer than the limiter allows
// comes back as a typed rate-limit error naming the delay.
//
// Errors fail loud and actionable: Amazon's own `errors[].code` and `message`
// plus the `x-amzn-RequestId` Amazon support asks for. Tokens are never logged.

export const APP_VERSION = "0.1.0"
export const USER_AGENT = `Liaison/${APP_VERSION} (Language=TypeScript)`
export const CONNECTION = "amazon"
export const LWA_TOKEN_URL = "https://api.amazon.com/auth/o2/token"
export const MAX_TRIES = 4
/** The limiter holds a pause at most this long. */
const MAX_PAUSE_MS = 60_000
const BASE_BACKOFF_MS = 1_000

export type Region = "eu" | "na" | "fe"
export type Environment = "production" | "sandbox"

export const REGIONS: readonly Region[] = ["eu", "na", "fe"]
export const ENVIRONMENTS: readonly Environment[] = ["production", "sandbox"]

/** The SP-API host of a region, live or static sandbox. */
export function hostFor(region: Region, environment: Environment): string {
  const host = `sellingpartnerapi-${region}.amazon.com`
  return `https://${environment === "sandbox" ? `sandbox.${host}` : host}`
}

export interface FetchAnswer {
  status: number
  headers: Record<string, string>
  body: string
}

export interface SpApiAuth {
  connection: string
  scheme: `header:${string}`
  exchange: {
    url: string
    grant: "refresh_token"
    fields: [string, string, string]
  }
}

export type SpApiFetch = (
  url: string,
  opts?: {
    method?: string
    headers?: Record<string, string>
    timeoutMs?: number
    auth?: SpApiAuth
  },
) => Promise<FetchAnswer>

/** The credential the host adds to every SP-API call. */
export const SPAPI_AUTH: SpApiAuth = {
  connection: CONNECTION,
  scheme: "header:x-amz-access-token",
  exchange: {
    url: LWA_TOKEN_URL,
    grant: "refresh_token",
    fields: ["clientId", "clientSecret", "refreshToken"],
  },
}

/** A typed SP-API failure. `code` is stable for the agent; `message` is Amazon's. */
export class SpApiError extends Error {
  readonly status: number
  readonly code: string
  readonly amazonCode?: string
  readonly requestId?: string
  constructor(
    status: number,
    code: string,
    message: string,
    extra: { amazonCode?: string; requestId?: string } = {},
  ) {
    super(message)
    this.name = "SpApiError"
    this.status = status
    this.code = code
    if (extra.amazonCode !== undefined) this.amazonCode = extra.amazonCode
    if (extra.requestId !== undefined) this.requestId = extra.requestId
  }
}

export function header(headers: Record<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase()
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() === wanted) return v
  }
  return undefined
}

interface AmazonErrorBody {
  errors?: Array<{ code?: unknown; message?: unknown; details?: unknown }>
  /** The LWA token endpoint answers OAuth-style. */
  error?: unknown
  error_description?: unknown
}

const DETAIL_MAX = 400

/** Amazon's own error code and text from an error body (SP-API `errors[]` or LWA `error`). */
export function amazonErrorDetail(body: string): { code?: string; message?: string } {
  let parsed: AmazonErrorBody
  try {
    parsed = JSON.parse(body) as AmazonErrorBody
  } catch {
    const text = body.replace(/\s+/g, " ").trim()
    return text ? { message: text.slice(0, DETAIL_MAX) } : {}
  }
  const first = Array.isArray(parsed?.errors) ? parsed.errors[0] : undefined
  if (first) {
    const parts = [first.message, first.details].filter(
      (p): p is string => typeof p === "string" && p.length > 0,
    )
    return {
      ...(typeof first.code === "string" ? { code: first.code } : {}),
      ...(parts.length ? { message: parts.join(" ").slice(0, DETAIL_MAX) } : {}),
    }
  }
  if (typeof parsed?.error === "string") {
    return {
      code: parsed.error,
      ...(typeof parsed.error_description === "string"
        ? { message: parsed.error_description.slice(0, DETAIL_MAX) }
        : {}),
    }
  }
  return {}
}

/** The typed error of a non-2xx answer. */
export function errorFor(answer: FetchAnswer): SpApiError {
  const { code: amazonCode, message: amazonMessage } = amazonErrorDetail(answer.body)
  const requestId = header(answer.headers, "x-amzn-requestid")
  const extra = {
    ...(amazonCode !== undefined ? { amazonCode } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
  }
  const tail = [
    amazonCode ? `${amazonCode}: ${amazonMessage ?? ""}`.trim() : amazonMessage,
    requestId ? `request id ${requestId}` : undefined,
  ]
    .filter(Boolean)
    .join("; ")
  const say = (what: string) => (tail ? `${what} (${tail})` : what)
  // The LWA token endpoint refusing the stored refresh token or client.
  if (amazonCode === "invalid_grant" || amazonCode === "invalid_client") {
    return new SpApiError(
      401,
      "auth_failed",
      say(
        "Login with Amazon refused the stored credentials: re-authorize the app in Seller Central and paste the new refresh token, or check the client id and secret",
      ),
      extra,
    )
  }
  switch (answer.status) {
    case 400:
      return new SpApiError(400, "invalid_request", say("Amazon refused the request"), extra)
    case 401:
      return new SpApiError(
        401,
        "auth_failed",
        say("Amazon refused the access token: reconnect the Amazon seller account"),
        extra,
      )
    case 403:
      return new SpApiError(
        403,
        "forbidden",
        say(
          "Amazon denied access: the app's roles in Seller Central do not cover this operation, or the region or marketplace is wrong",
        ),
        extra,
      )
    case 404:
      return new SpApiError(404, "not_found", say("Amazon found no such resource"), extra)
    case 429:
      return new SpApiError(
        429,
        "rate_limited",
        say(`Amazon throttled this operation after ${MAX_TRIES} tries: try again later`),
        extra,
      )
    default:
      return new SpApiError(
        answer.status,
        answer.status >= 500 ? "amazon_unavailable" : `http_${answer.status}`,
        say(`Amazon answered HTTP ${answer.status}`),
        extra,
      )
  }
}

/** Backoff before try `attempt + 1` (attempt counts from 1), jittered, in ms. */
export function backoffMs(attempt: number, rateLimitHeader: string | undefined, random: number) {
  const rate = Number(rateLimitHeader)
  // One request's worth of the operation's rate, at least the base backoff.
  const base =
    Number.isFinite(rate) && rate > 0 ? Math.max(BASE_BACKOFF_MS, 1000 / rate) : BASE_BACKOFF_MS
  const exp = Math.min(base * 2 ** (attempt - 1), MAX_PAUSE_MS)
  // Full jitter on the upper half: [exp/2, exp].
  return Math.round(exp / 2 + (exp / 2) * Math.min(Math.max(random, 0), 1))
}

export type Query = Record<string, string | number | readonly string[] | undefined>

/** `?a=1&b=x,y` from defined values; arrays are comma-joined, as SP-API takes them. */
export function queryString(query: Query): string {
  const parts: string[] = []
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue
    const value = Array.isArray(v) ? v.join(",") : String(v)
    if (value === "") continue
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(value)}`)
  }
  return parts.length ? `?${parts.join("&")}` : ""
}

export interface SpApiClientOptions {
  fetch: SpApiFetch
  baseUrl: string
  /** The connection limiter's pause (`ctx.limiter.pause` bound to the connection). */
  pause?: (ms: number) => Promise<unknown>
  random?: () => number
  timeoutMs?: number
}

export class SpApiClient {
  readonly baseUrl: string
  private readonly fetchImpl: SpApiFetch
  private readonly pause?: (ms: number) => Promise<unknown>
  private readonly random: () => number
  private readonly timeoutMs: number

  constructor(opts: SpApiClientOptions) {
    this.fetchImpl = opts.fetch
    this.baseUrl = opts.baseUrl
    if (opts.pause) this.pause = opts.pause
    this.random = opts.random ?? Math.random
    this.timeoutMs = opts.timeoutMs ?? 20_000
  }

  /** GET `path` (with `query`) and parse its JSON, retrying throttles. */
  async get<T>(path: string, query: Query = {}): Promise<T> {
    const url = `${this.baseUrl}${path}${queryString(query)}`
    for (let attempt = 1; ; attempt++) {
      let answer: FetchAnswer
      try {
        answer = await this.fetchImpl(url, {
          method: "GET",
          headers: { accept: "application/json", "user-agent": USER_AGENT },
          timeoutMs: this.timeoutMs,
          auth: SPAPI_AUTH,
        })
      } catch (err) {
        throw limiterError(err) ?? err
      }
      if (answer.status >= 200 && answer.status < 300) {
        try {
          return JSON.parse(answer.body) as T
        } catch {
          throw new SpApiError(502, "invalid_response", "Amazon answered with no JSON", {
            ...(header(answer.headers, "x-amzn-requestid")
              ? { requestId: header(answer.headers, "x-amzn-requestid")! }
              : {}),
          })
        }
      }
      const retryable = answer.status === 429 || answer.status === 503
      if (!retryable || attempt >= MAX_TRIES) throw errorFor(answer)
      const wait = backoffMs(
        attempt,
        header(answer.headers, "x-amzn-ratelimit-limit"),
        this.random(),
      )
      // Fail open: a limiter that cannot pause leaves the retry to Amazon's own 429.
      if (this.pause) await this.pause(wait).catch(() => null)
    }
  }
}

/** The host limiter refusing to wait any longer: a typed rate-limit error. */
function limiterError(err: unknown): SpApiError | null {
  const e = err as { code?: unknown; message?: unknown } | null
  if (e?.code !== "provider_rate_limited") return null
  return new SpApiError(
    429,
    "rate_limited",
    "Amazon throttled this operation: the connection is paused, try again in a minute",
  )
}
