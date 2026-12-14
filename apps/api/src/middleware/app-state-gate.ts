// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Route gate for the per-workspace app state (S19, S20, A6, A7, A24-3).
 *
 * Runs after `authMw` on `/api/apps/*` and on the kernel-mounted app prefixes
 * (`/api/mail`, `/api/projects`, ...). For an app turned Off or removed for the
 * org it answers 410 `{error:{code:"app_disabled"}}`; for a restricted app the
 * person is restricted away from, 403. Admins (`kernel:apps:admin`) keep the
 * app's read-only management surface while it is Off (its config, connections,
 * settings and logs reads, and the instance install actions: upgrade, UI approval,
 * OAuth client, uninstall), so the app page can show and turn it back On.
 *
 * Data export (`/api/apps/export/:app`) is not under an app segment and stays
 * available for an Off app: its data is kept (D28).
 *
 * Fail-closed: an unreadable state answers 503 instead of letting the request
 * through.
 */
import { APP_DISABLED_CODE, APP_DISABLED_MESSAGE, APP_RESTRICTED_MESSAGE } from "@liaison/shared"
import { createMiddleware } from "hono/factory"
import type { AppEnv } from "~/app-env"
import { rootLogger } from "~/lib/logger"
import {
  APP_STATE_UNAVAILABLE_CODE,
  isAppRestrictedAway,
  isOffStatus,
  peekOrgAppState,
  primeOrgApps,
} from "~/modules/apps/org-apps"
import { hasScope } from "~/modules/permissions/permissions"

const log = rootLogger.child({ module: "middleware/app-state-gate" })

/**
 * Kernel-mounted route prefixes that belong to one app (A6). Longest prefix
 * first is not needed: none is a prefix of another at a segment boundary.
 */
export const KERNEL_MOUNTED_APP_PREFIXES: Readonly<Record<string, string>> = {
  "/api/mail": "mail",
  "/api/mailbox": "mail",
  "/api/mailbox-keys": "mail",
  "/api/projects": "projects",
  "/api/contacts": "contacts",
  "/api/knowledge": "knowledge",
}

/** What an admin may still do on an Off app's own `/api/apps/:app/...` routes. */
function adminMayReachOffApp(method: string, rest: string): boolean {
  if (method === "GET" && /^(config|connections|settings|logs)(\/|$)/.test(rest)) return true
  if (/^(upgrade|ui-approval|oauth-client)(\/|$)/.test(rest)) return true
  return method === "DELETE" && rest === ""
}

async function gate(
  c: Parameters<Parameters<typeof createMiddleware<AppEnv>>[0]>[0],
  app: string,
  rest: string,
): Promise<Response | null> {
  const orgId = c.get("orgId")
  if (!orgId || app === "kernel") return null
  try {
    await primeOrgApps(orgId)
  } catch (err) {
    log.error({ err, orgId, app, path: c.req.path }, "app state unreadable; refusing the request")
    return c.json(
      {
        error: {
          message: "The workspace's app state could not be read; try again.",
          code: APP_STATE_UNAVAILABLE_CODE,
        },
      },
      503,
    )
  }
  const state = peekOrgAppState(orgId, app)
  if (!state) return null // not an app of this workspace (or a reserved path segment)
  const scopes = (c.get("scopes") as string[] | undefined) ?? []
  if (isOffStatus(state.status)) {
    if (hasScope("kernel:apps:admin", scopes) && adminMayReachOffApp(c.req.method, rest))
      return null
    return c.json({ error: { message: APP_DISABLED_MESSAGE, code: APP_DISABLED_CODE } }, 410)
  }
  if (isAppRestrictedAway(state, c.get("userId"))) {
    return c.json({ error: { message: APP_RESTRICTED_MESSAGE, code: "app_restricted" } }, 403)
  }
  return null
}

/** `/api/apps/:app/*`: the first segment names the app when the org has a row for it. */
export const appRouteStateGate = createMiddleware<AppEnv>(async (c, next) => {
  const m = /^\/api\/apps\/([^/]+)(?:\/(.*))?$/.exec(c.req.path)
  if (m?.[1]) {
    const refused = await gate(c, decodeURIComponent(m[1]), m[2] ?? "")
    if (refused) return refused
  }
  await next()
})

/** A kernel-mounted prefix of one app (see `KERNEL_MOUNTED_APP_PREFIXES`). */
export function kernelPrefixStateGate(app: string) {
  return createMiddleware<AppEnv>(async (c, next) => {
    // The path as `rest` matches no admin carve-out: kernel prefixes have none.
    const refused = await gate(c, app, c.req.path)
    if (refused) return refused
    await next()
  })
}

/**
 * `/api/app-settings/:app/<org|user>` (the native apps' settings path): gated
 * exactly as `/api/apps/:app/settings/<org|user>`, admin carve-out included.
 */
export const appSettingsStateGate = createMiddleware<AppEnv>(async (c, next) => {
  const m = /^\/api\/app-settings\/([^/]+)\/(org|user|sections|ops\/[^/]+)$/.exec(c.req.path)
  if (m?.[1]) {
    let app: string
    try {
      app = decodeURIComponent(m[1])
    } catch {
      return c.json({ error: { message: "Not found", code: "not_found" } }, 404)
    }
    // `sections` reads the page itself: gated as the settings page (GET carve-out included).
    // `ops/<tool>` runs one of the page's tools (a POST: no carve-out, as run-tool).
    const refused = await gate(c, app, m[2] === "sections" ? "settings" : `settings/${m[2]}`)
    if (refused) return refused
  }
  await next()
})

/**
 * An app's own `/api/apps/<app>/...` routes mounted again at `prefix` (the native
 * apps never call /api/apps; mcp-manager at `/api/mcp-manager`): gated exactly as
 * the original path, admin carve-out included (`rest` is the path after the app).
 */
export function appMirrorStateGate(app: string, prefix: string) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const rest = c.req.path.startsWith(`${prefix}/`) ? c.req.path.slice(prefix.length + 1) : ""
    const refused = await gate(c, app, rest)
    if (refused) return refused
    await next()
  })
}

/**
 * `/api/app-catalog/:app/<connections|features>` (the native apps' path to the
 * kernel catalogue reads) and the App store's per-app actions mirrored there
 * (`rollback`, `outbound`, `ui-approval`, `upgrade/{preview,apply}`): gated as the
 * same path under `/api/apps/:app/`, admin carve-out included. The
 * app-less reads (`/api/app-catalog`, `/connections`, `/features`, `/dimensions...`)
 * name no app, as their `/api/apps` originals name none the workspace has.
 */
export const appCatalogStateGate = createMiddleware<AppEnv>(async (c, next) => {
  const m =
    /^\/api\/app-catalog\/([^/]+)\/(connections|features|rollback|outbound|ui-approval|upgrade\/(?:preview|apply))$/.exec(
      c.req.path,
    )
  if (m?.[1]) {
    let app: string
    try {
      app = decodeURIComponent(m[1])
    } catch {
      return c.json({ error: { message: "Not found", code: "not_found" } }, 404)
    }
    const refused = await gate(c, app, m[2] ?? "")
    if (refused) return refused
  }
  await next()
})
