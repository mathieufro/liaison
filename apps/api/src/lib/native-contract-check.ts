// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test-time check of every answer of a route with a native contract
// (lib/native-contract.ts), at the app level, after the handler ran. success()
// checks the answers it builds; this also covers the ones that do not go
// through it (`c.json`, `paginated()`, `c.body(null, 204)`). app.ts mounts it
// under NODE_ENV=test only.
import type { MiddlewareHandler } from "hono"
import { assertNativeHttpResponse, nativeRouteContract } from "~/lib/native-contract"

export const nativeContractCheck: MiddlewareHandler = async (c, next) => {
  await next()
  const method = c.req.method
  // After next(), routePath is the route of the handler that answered (its
  // full mounted path). Not any route that merely matched the URL: a literal
  // `/api/threads/discoverable` also matches `/api/threads/:threadId`, whose
  // contract does not describe it.
  const routePath = c.req.routePath
  if (nativeRouteContract(method, routePath))
    await assertNativeHttpResponse(method, routePath, c.res)
}
