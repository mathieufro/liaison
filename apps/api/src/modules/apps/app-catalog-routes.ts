// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE KERNEL READS AND THE MCP-MANAGER ROUTES A NATIVE APP CALLS, OUTSIDE /api/apps.
//
// The native apps never call `/api/apps/*` (only an app's own frame does). A few
// routes the settings screens need live there anyway: the kernel's catalogue reads
// (the app registry, every app's connection views and features, the dimension
// catalogue and its values) and mcp-manager, the one in-tree app whose REST routes
// are mounted under its `/api/apps/<app>` prefix. They are served again here, with
// the SAME handlers, scopes, state gate and audit, and no behaviour of their own:
//
//  - `/api/app-catalog/*`: one route per catalogue read (`appCatalogRoutes`);
//  - `/api/mcp-manager/*`: mcp-manager's own routers mounted again, behind a guard
//    that answers 404 for every path not in `MCP_MANAGER_MIRRORED_ROUTES` (a literal
//    list). The OAuth landings (callback, done, client metadata) are not on it: they
//    are browser pages an authorization server redirects to, registered at their
//    `/api/apps/mcp-manager/oauth/...` address, and hold no session.
//
// Anything else under `/api/apps` (installs, uploads, an app's own pages, a bundled
// app's routes) has no mirror.
import { Hono } from "hono"
import { createMiddleware } from "hono/factory"
import type { AppEnv } from "~/app"
import { requireScope } from "~/middleware/require-scope"
import { listAppRegistryHandler } from "~/modules/apps/install-routes"
import {
  listAllConnectionViewsHandler,
  listAppConnectionViewsHandler,
  listAppFeaturesHandler,
  listDimensionsHandler,
  listDimensionValuesHandler,
  listEnabledFeaturesHandler,
} from "~/modules/apps/routes"

/** `/api/app-catalog/*`: the catalogue reads of `/api/apps`, same handlers and scopes. */
export const appCatalogRoutes = new Hono<AppEnv>()
  .get("/", requireScope("kernel:apps:admin"), listAppRegistryHandler)
  .get("/connections", listAllConnectionViewsHandler)
  .get("/features", listEnabledFeaturesHandler)
  .get("/dimensions", requireScope("kernel:users:admin"), listDimensionsHandler)
  .get(
    "/dimensions/:dimensionKey/values",
    requireScope("kernel:users:admin"),
    listDimensionValuesHandler,
  )
  .get("/:appName/connections", listAppConnectionViewsHandler)
  .get("/:appName/features", listAppFeaturesHandler)

/** Where mcp-manager's routes are mounted again. */
export const MCP_MANAGER_MIRROR_PREFIX = "/api/mcp-manager"

/**
 * mcp-manager's routes served at `/api/mcp-manager` as well as at
 * `/api/apps/mcp-manager`, paths relative to the app's mount (Hono syntax). A route
 * mcp-manager adds is on neither this list nor the landings below until someone
 * decides which (app-catalog-routes.test.ts).
 */
export const MCP_MANAGER_MIRRORED_ROUTES: ReadonlyArray<{ method: string; path: string }> = [
  { method: "GET", path: "/connections" },
  { method: "POST", path: "/connections" },
  { method: "GET", path: "/connections/:id" },
  { method: "PATCH", path: "/connections/:id" },
  { method: "DELETE", path: "/connections/:id" },
  { method: "GET", path: "/connections/:id/tools" },
  { method: "POST", path: "/connections/:id/test" },
  { method: "POST", path: "/connections/:id/disable" },
  { method: "POST", path: "/connections/:id/enable" },
  { method: "GET", path: "/connections/:id/access" },
  { method: "PUT", path: "/connections/:id/access" },
  { method: "GET", path: "/connections/:id/policy" },
  { method: "PUT", path: "/connections/:id/policy" },
  { method: "PUT", path: "/connections/:id/policy/bulk" },
  { method: "GET", path: "/connections/:id/audit" },
  { method: "GET", path: "/connections/:id/usage" },
  { method: "POST", path: "/connections/:id/oauth/start" },
  { method: "POST", path: "/probe" },
  { method: "POST", path: "/oauth/handoff" },
]

/** mcp-manager's browser landings: served only at their `/api/apps/mcp-manager` address. */
export const MCP_MANAGER_LANDINGS: ReadonlyArray<{ method: string; path: string }> = [
  { method: "GET", path: "/oauth/callback" },
  { method: "GET", path: "/oauth/done" },
  { method: "GET", path: "/oauth/client-metadata.json" },
]

const mirrored = MCP_MANAGER_MIRRORED_ROUTES.map((r) => ({
  method: r.method,
  re: new RegExp(`^${r.path.replace(/:[A-Za-z]+/g, "[^/]+").replace(/\./g, "\\.")}$`),
}))

/** True when `method path` (relative to the mirror's mount) is a mirrored route. */
export function isMirroredMcpManagerRoute(method: string, relativePath: string): boolean {
  const m = method === "HEAD" ? "GET" : method
  return mirrored.some((r) => r.method === m && r.re.test(relativePath))
}

/**
 * In front of mcp-manager's routers at `/api/mcp-manager`: any path not on the
 * literal list is 404 `not_found`, before any handler runs.
 */
export const mcpManagerMirrorGuard = createMiddleware<AppEnv>(async (c, next) => {
  const rel = c.req.path.slice(MCP_MANAGER_MIRROR_PREFIX.length)
  if (!isMirroredMcpManagerRoute(c.req.method, rel)) {
    return c.json({ error: { message: "Not found", code: "not_found" } }, 404)
  }
  await next()
})
