// SPDX-License-Identifier: FSL-1.1-ALv2
//
// 426 FOR A NATIVE APP BELOW THIS SERVER'S MINIMUM (S10).
//
// GET /api/client-policy publishes the oldest supported version per platform
// and the wrapped shells compare it themselves. The native iOS and Android
// apps do too, but an old build that never learned a newer field would keep
// calling routes whose shape moved on, so the server also answers such a build
// `426 {error:{code:"client_update_required", message, minimum}}`, which the
// apps render as their "Update required" screen.
//
// Only in NATIVE MODE (lib/response.ts) with `X-Liaison-Client: ios|android/<v>`:
// the wrapped Capacitor and Tauri shells, the web app and every other caller
// are never refused here, whatever version header they send. One minimum per
// platform serves both apps: the native iOS app reports `ios/2.Y.Z`, above any
// Capacitor `1.0.<build>`. The header is forgeable and that is fine: lying
// about the version only buys an old build the right to break itself; this
// is an update prompt, never an access decision.
//
// Mounted on /api/* before every auth middleware, so a below-minimum build with
// an expired token is told to update rather than to sign in again. Exempt: the
// calls an outdated app still has to make (read the policy and the server's
// version, sign out, stop its pushes, post a notification receipt).
import type { MiddlewareHandler } from "hono"
import type { AppEnv } from "~/app-env"
import { env } from "~/lib/env"
import { isNativeMode } from "~/lib/response"
import { CLIENT_HEADER } from "~/modules/client-policy/routes"

export const CLIENT_UPDATE_REQUIRED = "client_update_required"

export type NativePlatform = "ios" | "android"

/** `ios/2.1.0` -> { platform, version }; anything else (desktop, malformed) -> null. */
export function parseNativeClient(
  value: string | undefined,
): { platform: NativePlatform; version: [number, number, number] } | null {
  if (value === undefined || value.length > 64) return null
  const m = /^(ios|android)\/(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(value.trim())
  if (!m) return null
  return {
    platform: m[1] as NativePlatform,
    version: [Number(m[2]), Number(m[3]), Number(m[4])],
  }
}

function parseSemver(value: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(value)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** PURE: whether `version` is older than `minimum` (an unreadable minimum refuses nothing). */
export function isBelowMinimum(version: [number, number, number], minimum: string): boolean {
  const min = parseSemver(minimum)
  if (!min) return false
  for (let i = 0; i < 3; i++) {
    if (version[i] !== min[i]) return version[i] < min[i]
  }
  return false
}

/** The calls an app below the minimum still makes. Exact paths, never prefixes beyond health. */
export function isUpdateExempt(method: string, path: string): boolean {
  if (path === "/api/client-policy" || path === "/api/shell/info") return true
  if (path === "/api/health" || path.startsWith("/api/health/")) return true
  if (method === "POST" && path === "/api/auth/logout") return true
  if (method === "DELETE" && path === "/api/push/tokens") return true
  if (method === "POST" && path === "/api/push/unregister") return true
  if (method === "POST" && path === "/api/notifications/receipts") return true
  return false
}

function minimumFor(platform: NativePlatform): string {
  return platform === "ios" ? env.LIAISON_MIN_CLIENT_IOS : env.LIAISON_MIN_CLIENT_ANDROID
}

export const clientMinimumMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isUpdateExempt(c.req.method, c.req.path)) return next()
  const client = parseNativeClient(c.req.header(CLIENT_HEADER))
  if (!client || !isNativeMode(c)) return next()
  const minimum = minimumFor(client.platform)
  if (!isBelowMinimum(client.version, minimum)) return next()
  return c.json(
    {
      error: {
        code: CLIENT_UPDATE_REQUIRED,
        message: "This version of the app is no longer supported by this server. Update the app.",
        minimum,
      },
    },
    426,
  )
}
