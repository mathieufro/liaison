// SPDX-License-Identifier: FSL-1.1-ALv2
//
// 403 FOR THE NATIVE APPS' MARKER ON /api/apps/* (S29).
//
// `/api/apps/*` is an app's own surface: its tools, routes, pages and `ui.js`,
// called by the app's frame. The native apps reach everything they need outside
// it (`/api/app-catalog`, `/api/app-settings`, `/api/app-tools`, `/api/mcp-manager`),
// and their one caller of `/api/apps/*` is the frame client, which holds only the
// current access token and never sends `X-Liaison-Native` (lib/response.ts). So a
// request that carries the marker there (native, or refused native mode alike) is
// never the frame's: it is answered 403 `native_mode_refused` before any auth
// runs, and a session in native mode can never be led into an app's routes by
// a frame's request.
//
// Mounted on /api/* next to the 426 gate. The path test is the router's own path
// (decoded once by Hono), with repeated slashes folded and any case, so no
// spelling the router would route to /api/apps escapes it.
import type { MiddlewareHandler } from "hono"
import type { AppEnv } from "~/app-env"
import { requestNativeMode } from "~/lib/response"

export const NATIVE_MODE_REFUSED = "native_mode_refused"

/** PURE: whether `path` is `/api/apps` or under it (any case, repeated slashes folded). */
export function isAppsSurfacePath(path: string): boolean {
  return /^\/+api\/+apps(?:\/|$)/i.test(path)
}

export const nativeAppsRefusalMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!isAppsSurfacePath(c.req.path) || requestNativeMode(c) === "absent") return next()
  return c.json(
    {
      error: {
        code: NATIVE_MODE_REFUSED,
        message: "The native apps do not call an app's own routes; only its frame does.",
      },
    },
    403,
  )
}
