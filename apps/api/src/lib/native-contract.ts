// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE NATIVE APPS' HTTP CONTRACT.
//
// The iOS and Android apps are not served by this server: they are compiled
// against a description of the routes they call, and an old build keeps
// calling them long after the server moved on. Handlers here return inferred
// objects (`success(c, obj)`), so nothing told anyone when a field the apps
// read changed shape. This module is the missing half: a route the apps use
// registers its request and response schemas, colocated with the route
// (`modules/<x>/native-contract.ts`, imported by the route file), and:
//
//  - `scripts/native-contract.ts` turns the registered schemas for the routes
//    listed in `apps/native/contract/routes.json` into
//    `apps/native/contract/openapi.json` (`bun run native:contract`), with a
//    `--check` that fails when the committed document drifts;
//  - under NODE_ENV=test, `success()` (lib/response.ts) checks every answer of
//    a registered route against its declared response and throws on a missing
//    or mistyped field AND on a field the contract does not declare, so a
//    handler change that the apps would see fails the route's own tests.
//    Production never runs the check (response.ts decides that once, at load).
//  - under NODE_ENV=test, an app-level middleware (native-contract-check.ts)
//    checks the finished response of every registered route as well, so an
//    answer that bypasses `success()` (`c.json`, `paginated()`, a 204 with
//    `c.body`) is checked too, and a 204 must carry no body;
//  - `unservedNativeContracts(app.routes)` names a registered path no mounted
//    route serves (a typo checks nothing), which a unit test asserts empty.
//
// PURE: zod only, no env, no database, so the generator can load the
// registrations without booting the server.
import { z } from "zod"

export type NativeMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

/**
 * A request body the route reads as raw bytes instead of JSON (an upload): the
 * media types it accepts and, when it caps the size, the largest body in bytes.
 */
export interface NativeRawRequestBody {
  contentType: readonly string[]
  maxBytes?: number
}

/** True when a contract's `requestBody` is raw bytes, not a JSON schema. */
export function isRawRequestBody(
  body: NativeRouteContract["requestBody"],
): body is NativeRawRequestBody {
  return body !== undefined && !("_zod" in body) && "contentType" in body
}

export interface NativeRouteContract {
  method: NativeMethod
  /** The full mounted path in Hono syntax (`/api/users/:id`), as `c.req.routePath` reports it. */
  path: string
  /** A stable camelCase name the generated clients use for the call. */
  operationId: string
  summary: string
  /**
   * `bearer`: needs `Authorization: Bearer <access token>`. `receipt`: needs
   * `Authorization: Bearer <receipt credential>` (the `lnr_` device credential
   * push registration answers), never a session.
   */
  auth: "none" | "bearer" | "receipt"
  /**
   * The body the route reads, when it reads one: a zod schema for a JSON body,
   * or the accepted media types (and size cap) of a raw byte body.
   */
  requestBody?: z.ZodType | NativeRawRequestBody
  /** The request headers the route reads, one string-valued schema per header name. */
  headers?: z.ZodObject
  /**
   * The query parameters the route reads, one string-valued schema per name
   * (published only; the route parses its own query).
   */
  query?: z.ZodObject
  /** The `:params` of `path`, when they are more than plain strings (a uuid, an index). */
  pathParams?: z.ZodObject
  /**
   * The success status the route answers (default 200). A list when it answers
   * more than one (`POST /api/threads/dm`: 201 created, 200 already there).
   */
  status?: number | readonly number[]
  /**
   * The schema of `data` in the `{data}` envelope; null when the answer has no
   * JSON body (a 204, a `text/event-stream` route that declares `events`, or a
   * route that answers raw bytes and declares `binaryResponse`).
   */
  response: z.ZodType | null
  /**
   * A route that answers its success body bare, without the `{data}` envelope:
   * `response` is then the schema of the whole JSON body. Opt-in, for a protocol
   * older than the envelope (the token-bound Read and sign steps).
   */
  bareResponse?: true
  /**
   * Success answers that are raw bytes (a file, a page picture) rather than
   * JSON: the media types they may carry, `type/*` for any subtype. With a JSON
   * `response` as well, the Content-Type says which one an answer is; alone,
   * `response` is null. In tests, a success answer with another non-JSON media
   * type is a contract violation; the bytes themselves are not read.
   */
  binaryResponse?: { contentType: readonly string[] }
  /**
   * Refusals that do not use the `{error: {message, code?}}` envelope: per
   * status, the schema of the JSON body answered. In tests, a declared status is
   * checked strictly against its schema instead of the envelope (and `errors`
   * does not apply to it); any other status still answers the envelope.
   */
  errorBodies?: Readonly<Record<number, z.ZodType>>
  /**
   * The schema of `meta` in the envelope (a list's cursor), checked as strictly
   * as `data`. Undeclared, any `meta` passes.
   */
  meta?: z.ZodType
  /**
   * A `text/event-stream` route: each SSE event name and the schema of its
   * JSON `data` line. Checked per event in tests (`assertNativeStreamEvent`).
   */
  events?: Record<string, z.ZodType>
  /**
   * Refusals the apps act on, by status: the `error.code` values that status
   * answers with (`409: ["REFRESH_RACE"]`: wait and retry with the same
   * token). In tests, a declared status answered with another code is a
   * contract violation. Undeclared statuses are checked against the envelope only.
   */
  errors?: Readonly<Record<number, readonly string[]>>
}

/**
 * A write sent again with its `Idempotency-Key` (lib/client-request-key.ts) answers the
 * first request's status with a MINIMAL replay, flagged by this header: the created
 * item's `id`, a `state`, or a parked call's `{ blocked: { approvalRequestId } }`,
 * never the answer itself (it can carry a secret or personal data). The apps read the
 * item again by its id. This is the same for every route that takes a key, so it is
 * checked here once rather than declared per route.
 */
export const IDEMPOTENT_REPLAY_HEADER = "Idempotent-Replay"

const idempotentReplaySchema = z.object({
  id: z.string().max(64).optional(),
  state: z.string().max(32).optional(),
  blocked: z.object({ approvalRequestId: z.string() }).optional(),
})

/**
 * The refusals the `Idempotency-Key` layer answers before a route runs, by status, in
 * the `{ error: { message, code } }` envelope, on any route that takes a key
 * (lib/client-request-key.ts): a key that is not a uuid or a key on a read (400), the
 * first request still running or the caller's access changed since (409), the key
 * already used for another body (422).
 */
export const IDEMPOTENCY_REFUSAL_CODES: Readonly<Record<number, readonly string[]>> = {
  400: ["invalid_idempotency_key", "idempotency_not_supported"],
  409: ["idempotency_in_flight", "idempotency_permissions_changed"],
  422: ["idempotency_conflict"],
}

/** True when `body` is one of the `Idempotency-Key` layer's refusals for `status`. */
function isIdempotencyRefusal(status: number, body: unknown): boolean {
  const codes = IDEMPOTENCY_REFUSAL_CODES[status]
  if (!codes) return false
  const parsed = nativeErrorEnvelopeSchema.safeParse(body)
  return parsed.success && codes.includes(parsed.data.error.code ?? "")
}

/** The statuses a contract declares for success. */
export function declaredStatuses(contract: NativeRouteContract): number[] {
  const s = contract.status ?? 200
  return typeof s === "number" ? [s] : [...s]
}

const registry = new Map<string, NativeRouteContract>()

const keyOf = (method: string, path: string) => `${method.toUpperCase()} ${path}`

/** Registers a route's contract. A second registration of the same route replaces the first. */
export function registerNativeRoute(contract: NativeRouteContract): NativeRouteContract {
  registry.set(keyOf(contract.method, contract.path), contract)
  return contract
}

export function nativeRouteContract(method: string, path: string): NativeRouteContract | undefined {
  return registry.get(keyOf(method, path))
}

export function nativeRouteContracts(): NativeRouteContract[] {
  return [...registry.values()]
}

/**
 * A message shape the native apps receive outside an HTTP route (a push
 * payload), published in the contract's `components.schemas` under `name`
 * with `x-liaison-push: <transport>`. The builder's tests parse what it builds
 * with the same schema, so the published shape and the sent one are one.
 */
export interface NativeMessageSchema {
  name: string
  transport: "apns" | "fcm"
  description: string
  schema: z.ZodType
}

const messageRegistry = new Map<string, NativeMessageSchema>()

/** Registers a message schema. A second registration of the same name replaces the first. */
export function registerNativeMessage(message: NativeMessageSchema): z.ZodType {
  messageRegistry.set(message.name, message)
  return message.schema
}

export function nativeMessageSchemas(): NativeMessageSchema[] {
  return [...messageRegistry.values()]
}

/** A registered route answered something its contract does not allow. */
/**
 * A point in time in a native answer: ISO 8601 with a zone ("2026-12-02T14:03:11.123Z",
 * "+01:00"), published as `format: date-time`. Never Postgres' own text
 * ("2026-12-02 14:03:11.123+00"), which strict ISO readers refuse.
 */
export const nativeTimestamp = z.iso.datetime({ offset: true })

/** Postgres' text output of a timestamp, the form no native answer may carry. */
const PG_TIMESTAMP_TEXT =
  /^\d{4,}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[+-]\d{2}(?::?\d{2})?)?$/

/**
 * Every string in `value` that is a timestamp in Postgres' text form, wherever it
 * sits (a field typed as a plain string, an opaque record, a nested list), as an
 * issue: a raw SQL value that reached the wire without going through ISO.
 */
export function postgresTimestampTexts(value: unknown, path: string[] = []): string[] {
  if (typeof value === "string") {
    return PG_TIMESTAMP_TEXT.test(value)
      ? [`${pathLabel(path)}: Postgres timestamp text "${value}", expected ISO 8601`]
      : []
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => postgresTimestampTexts(item, [...path, String(i)]))
  }
  if (!isPlainObject(value)) return []
  return Object.entries(value).flatMap(([k, v]) => postgresTimestampTexts(v, [...path, k]))
}

export class NativeContractViolation extends Error {
  constructor(
    readonly route: string,
    readonly issues: string[],
  ) {
    super(`native contract: ${route} broke its declared response: ${issues.join("; ")}`)
    this.name = "NativeContractViolation"
  }
}

const pathLabel = (path: PropertyKey[]) => (path.length === 0 ? "(root)" : path.join("."))

/**
 * The keys `value` carries that `parsed` (zod's output, which strips what the
 * schema does not declare) lost: fields a handler returns and the contract
 * never declared. Walks unions too, since zod keeps the branch that matched.
 */
function undeclaredKeys(value: unknown, parsed: unknown, path: string[] = []): string[] {
  if (Array.isArray(value) && Array.isArray(parsed)) {
    return value.flatMap((item, i) => undeclaredKeys(item, parsed[i], [...path, String(i)]))
  }
  if (!isPlainObject(value) || !isPlainObject(parsed)) return []
  const out: string[] = []
  for (const key of Object.keys(value)) {
    if (!(key in parsed)) out.push(`${pathLabel([...path, key])}: not declared in the contract`)
    else out.push(...undeclaredKeys(value[key], parsed[key], [...path, key]))
  }
  return out
}

/** One issue as text; a union that matched no branch lists every branch's own issues. */
function describeIssue(issue: z.core.$ZodIssue, prefix: PropertyKey[]): string[] {
  const path = [...prefix, ...issue.path]
  if (issue.code === "invalid_union" && issue.errors.length > 0) {
    const branches = issue.errors.map(
      (branch, n) => `[${n + 1}] ${branch.flatMap((i) => describeIssue(i, path)).join(", ")}`,
    )
    return [`${pathLabel(path)}: no union branch matched: ${branches.join(" | ")}`]
  }
  return [`${pathLabel(path)}: ${issue.message}`]
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/**
 * Checks one answer of a route against its registered contract. `body` is the
 * envelope as handed to `c.json` (`{data, meta?}`); it is compared as the wire
 * sees it (a JSON round trip, so a Date is its ISO string). A route without a
 * contract, or a non-2xx answer, is not checked. Throws NativeContractViolation.
 */
export function assertNativeResponse(
  method: string,
  routePath: string,
  status: number,
  body: unknown,
): void {
  const contract = nativeRouteContract(method, routePath)
  if (!contract || status < 200 || status > 299) return
  const route = keyOf(method, routePath)
  const declared = declaredStatuses(contract)
  if (!declared.includes(status)) {
    throw new NativeContractViolation(route, [`status ${status}, declared ${declared.join("|")}`])
  }
  if (contract.response === null) {
    throw new NativeContractViolation(route, ["answered a body, declared none"])
  }
  const wire: unknown = JSON.parse(JSON.stringify(body))
  if (contract.bareResponse) {
    checkStrict(route, contract.response, wire)
    return
  }
  const envelope = z.object({
    data: contract.response,
    meta: contract.meta ? contract.meta.optional() : z.record(z.string(), z.unknown()).optional(),
  })
  checkStrict(route, envelope, wire)
}

/** Parses `wire` with `schema`; throws on an issue or on a key the schema does not declare. */
function checkStrict(route: string, schema: z.ZodType, wire: unknown): void {
  const result = schema.safeParse(wire)
  if (!result.success) {
    throw new NativeContractViolation(
      route,
      result.error.issues.flatMap((i) => describeIssue(i, [])),
    )
  }
  const extra = undeclaredKeys(wire, result.data)
  if (extra.length > 0) throw new NativeContractViolation(route, extra)
  const pgText = postgresTimestampTexts(wire)
  if (pgText.length > 0) throw new NativeContractViolation(route, pgText)
}

/**
 * The fields an error object may carry beyond `message` and `code` that the apps
 * read, published in the contract's error envelope (scripts/native-contract.ts) and,
 * when present, type-checked in tests like the rest of the envelope.
 */
export const nativeErrorFieldsSchema = z.object({
  /** 426 `client_update_required` only: the oldest supported version. */
  minimum: z.string().optional(),
  /**
   * 409 `SOLE_MEMBER` of POST /api/auth/account/delete only: when deleting the
   * workspace takes effect on this server. `deferred`: closed now, deleted with its
   * data `afterDays` later; `immediate`: deleted at once. The apps state it before
   * the person confirms.
   */
  workspaceDeletion: z
    .discriminatedUnion("timing", [
      z.object({ timing: z.literal("deferred"), afterDays: z.number().int().positive() }),
      z.object({ timing: z.literal("immediate") }),
    ])
    .optional(),
})

/**
 * The error envelope every route answers a refusal with:
 * `{ error: { message, code? } }`, nothing else at the top level. The error
 * object may carry fields of its own (a 426's `minimum`, a 500's `ref`), which
 * the apps read when they know them; `message`, `code` and the published
 * fields (nativeErrorFieldsSchema) are the contract.
 */
export const nativeErrorEnvelopeSchema = z.object({
  error: z.looseObject({
    message: z.string(),
    code: z.string().optional(),
    ...nativeErrorFieldsSchema.shape,
  }),
})

/**
 * Checks one non-2xx answer of a registered route against the error envelope.
 * `body` is the parsed JSON body, or undefined when the answer was not JSON.
 * A route without a contract, or a 2xx answer, is not checked.
 */
export function assertNativeErrorResponse(
  method: string,
  routePath: string,
  status: number,
  body: unknown,
): void {
  const contract = nativeRouteContract(method, routePath)
  if (status < 400 || !contract) return
  const route = keyOf(method, routePath)
  // The Idempotency-Key layer's own refusals, the same on every route that takes a key.
  if (isIdempotencyRefusal(status, body)) {
    checkStrict(`${route} status ${status}`, nativeErrorEnvelopeSchema, body)
    return
  }
  const declaredBody = contract.errorBodies?.[status]
  if (declaredBody) {
    if (body === undefined) {
      throw new NativeContractViolation(route, [`status ${status} answered no JSON body`])
    }
    checkStrict(`${route} status ${status}`, declaredBody, body)
    return
  }
  if (body === undefined) {
    throw new NativeContractViolation(route, [`status ${status} answered no JSON error envelope`])
  }
  checkStrict(route, nativeErrorEnvelopeSchema, body)
  const codes = contract.errors?.[status]
  const code = (body as { error: { code?: string } }).error.code
  if (codes && (code === undefined || !codes.includes(code))) {
    throw new NativeContractViolation(route, [
      `status ${status} answered code ${code ?? "(none)"}, declared ${codes.join(", ")}`,
    ])
  }
}

/**
 * Checks one event of a registered `text/event-stream` route: its name must be
 * declared and its data must match that event's schema, strictly.
 */
export function assertNativeStreamEvent(
  method: string,
  routePath: string,
  event: string,
  data: unknown,
): void {
  const contract = nativeRouteContract(method, routePath)
  if (!contract) return
  const route = keyOf(method, routePath)
  const schema = contract.events?.[event]
  if (!schema) throw new NativeContractViolation(route, [`event "${event}" is not declared`])
  checkStrict(`${route} event ${event}`, schema, JSON.parse(JSON.stringify(data)))
}

/**
 * The registered contracts that no mounted route serves, as `METHOD path`.
 * A registration whose path has a typo (or whose route was never mounted)
 * would otherwise check nothing and pass. `routes` is Hono's `app.routes`.
 */
export function unservedNativeContracts(
  routes: ReadonlyArray<{ method: string; path: string }>,
): string[] {
  const served = new Set(routes.map((r) => keyOf(r.method, r.path)))
  return nativeRouteContracts()
    .map((c) => keyOf(c.method, c.path))
    .filter((key) => !served.has(key))
}

/**
 * Checks a finished response of a registered route: the status, that a route
 * declared without a body (204) answers none, and otherwise the JSON body
 * against the declared envelope (assertNativeResponse). A route without a
 * contract, or a non-2xx answer, is not checked. Reads a clone, so the
 * response is still sent whole. Throws NativeContractViolation.
 */
export async function assertNativeHttpResponse(
  method: string,
  routePath: string,
  res: Response,
): Promise<void> {
  const contract = nativeRouteContract(method, routePath)
  if (!contract || res.status < 200 || res.status > 299) return
  const route = keyOf(method, routePath)
  const declared = declaredStatuses(contract)
  if (!declared.includes(res.status)) {
    throw new NativeContractViolation(route, [
      `status ${res.status}, declared ${declared.join(", ")}`,
    ])
  }
  // An event-stream route answers its events, each checked as it is written
  // (assertNativeStreamEvent); here only that it is a stream. Never read: the
  // body is open-ended and reading a clone would hold the stream.
  if (contract.events) {
    const type = res.headers.get("content-type") ?? ""
    if (!type.includes("text/event-stream")) {
      throw new NativeContractViolation(route, [
        `answered ${type || "no content type"}, declared an event stream`,
      ])
    }
    return
  }
  if (contract.binaryResponse) {
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase()
    const json = type === "application/json" && contract.response !== null
    if (!json && !contract.binaryResponse.contentType.some((t) => mediaTypeMatches(t, type))) {
      throw new NativeContractViolation(route, [
        `answered ${type || "no content type"}, declared ${contract.binaryResponse.contentType.join(", ")}`,
      ])
    }
    if (!json) return
  }
  const text = res.body === null ? "" : await res.clone().text()
  if (contract.response === null) {
    if (text.length > 0)
      throw new NativeContractViolation(route, ["answered a body, declared none"])
    return
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new NativeContractViolation(route, ["answered no JSON body"])
  }
  if (res.headers.get(IDEMPOTENT_REPLAY_HEADER) === "true") {
    // A replay (the same Idempotency-Key after a lost answer, lib/client-request-key.ts)
    // answers the first request's (declared) status with ids and a state only, never its
    // body: the app re-reads what it needs. Checked against that minimal shape, not skipped.
    checkStrict(
      `${route} replay`,
      contract.bareResponse ? idempotentReplaySchema : z.object({ data: idempotentReplaySchema }),
      body,
    )
    return
  }
  assertNativeResponse(method, routePath, res.status, body)
}

/** Whether `type` (`image/png`) is covered by the declared media `range` (`image/*`, `*\/*`). */
function mediaTypeMatches(range: string, type: string): boolean {
  if (type === "") return false
  if (range === "*/*") return true
  if (range.endsWith("/*")) return type.startsWith(range.slice(0, -1))
  return range.toLowerCase() === type
}
