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

export interface NativeRouteContract {
  method: NativeMethod
  /** The full mounted path in Hono syntax (`/api/users/:id`), as `c.req.routePath` reports it. */
  path: string
  /** A stable camelCase name the generated clients use for the call. */
  operationId: string
  summary: string
  /** `bearer`: needs `Authorization: Bearer <access token>`. */
  auth: "none" | "bearer"
  /** The JSON body the route reads, when it reads one. */
  requestBody?: z.ZodType
  /** The success status the route answers (default 200). */
  status?: number
  /** The schema of `data` in the `{data}` envelope; null when the answer has no body (204). */
  response: z.ZodType | null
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

/** A registered route answered something its contract does not allow. */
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
  const declared = contract.status ?? 200
  if (status !== declared) {
    throw new NativeContractViolation(route, [`status ${status}, declared ${declared}`])
  }
  if (contract.response === null) {
    throw new NativeContractViolation(route, ["answered a body, declared none"])
  }
  const wire: unknown = JSON.parse(JSON.stringify(body))
  const envelope = z.object({
    data: contract.response,
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  const result = envelope.safeParse(wire)
  if (!result.success) {
    throw new NativeContractViolation(
      route,
      result.error.issues.flatMap((i) => describeIssue(i, [])),
    )
  }
  const extra = undeclaredKeys(wire, result.data)
  if (extra.length > 0) throw new NativeContractViolation(route, extra)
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
  const declared = contract.status ?? 200
  if (res.status !== declared) {
    throw new NativeContractViolation(route, [`status ${res.status}, declared ${declared}`])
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
  assertNativeResponse(method, routePath, res.status, body)
}
