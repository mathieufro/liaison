// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The error half of the native contract check (lib/native-contract.ts). A
// refusal reaches the client through many paths (an HTTPException and
// errorHandler, the validator's hook, a handler's own `c.json({ error })`, a
// raw `Response.json`), so it is checked once, on the way out, rather than in
// each: every non-2xx answer of a route with a native contract must be the
// `{ error: { message, code? } }` envelope. Mounted in tests only (app.ts):
// production never runs it.
import { createMiddleware } from "hono/factory"
import { assertNativeErrorResponse, nativeRouteContract } from "~/lib/native-contract"

export const nativeContractErrorCheck = createMiddleware(async (c, next) => {
  await next()
  const status = c.res.status
  if (status < 400) return
  // After next(), routePath is the matched handler's path, as success() sees it.
  const routePath = c.req.routePath
  if (!nativeRouteContract(c.req.method, routePath)) return
  const type = c.res.headers.get("content-type") ?? ""
  const body: unknown = type.includes("application/json")
    ? await c.res
        .clone()
        .json()
        .catch(() => undefined)
    : undefined
  assertNativeErrorResponse(c.req.method, routePath, status, body)
})
