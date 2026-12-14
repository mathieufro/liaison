// SPDX-License-Identifier: FSL-1.1-ALv2
//
// ONE ID PER REQUEST, ON BOTH SIDES (S31).
//
// The native apps send `X-Request-Id: <trace id>` on every call and log it with
// the operation; the server logs the same id on the request's access line and
// answers it back, so a bug report's id finds the server side of that call.
// A client value is kept only when it is a plain token (`[A-Za-z0-9-]`, 8 to
// 64 characters): anything else (a log-injection attempt, a huge header) is
// replaced by a minted UUID. Every request gets one, answer included, success
// or failure.
//
// Mounted before the request logger: hono-pino reads `c.var.requestId` into
// the `reqId` of the request's log lines.
import type { MiddlewareHandler } from "hono"
import type { AppEnv } from "~/app-env"

export const REQUEST_ID_HEADER = "X-Request-Id"

const ACCEPTED = /^[A-Za-z0-9-]{8,64}$/

/** PURE: the client's id when it is acceptable, else a fresh one. */
export function requestIdFor(presented: string | undefined, mint: () => string): string {
  return presented !== undefined && ACCEPTED.test(presented) ? presented : mint()
}

export const requestIdMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = requestIdFor(c.req.header(REQUEST_ID_HEADER), () => crypto.randomUUID())
  c.set("requestId", id)
  c.header(REQUEST_ID_HEADER, id)
  await next()
  // A handler that built its own Response (a stream, a redirect) skipped the
  // header set above; immutable headers (a proxied fetch) are left as they are.
  if (!c.res.headers.has(REQUEST_ID_HEADER)) {
    try {
      c.res.headers.set(REQUEST_ID_HEADER, id)
    } catch {}
  }
}
