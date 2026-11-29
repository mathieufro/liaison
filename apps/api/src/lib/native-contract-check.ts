// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test-time check of every answer of a route with a native contract
// (lib/native-contract.ts), at the app level, after the handler ran. success()
// checks the answers it builds; this also covers the ones that do not go
// through it (`c.json`, `paginated()`, `c.body(null, 204)`). app.ts mounts it
// under NODE_ENV=test only.
import type { MiddlewareHandler } from "hono"
import { matchedRoutes } from "hono/route"
import { assertNativeHttpResponse, nativeRouteContract } from "~/lib/native-contract"

export const nativeContractCheck: MiddlewareHandler = async (c, next) => {
  await next()
  const method = c.req.method
  // The handler's own route (its full mounted path), not a middleware's.
  const route = matchedRoutes(c).find(
    (r) => r.method === method && nativeRouteContract(method, r.path) !== undefined,
  )
  if (route) await assertNativeHttpResponse(method, route.path, c.res)
}
