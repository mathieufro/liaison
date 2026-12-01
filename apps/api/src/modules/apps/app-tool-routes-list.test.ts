// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native app-tool route list (app-tool-routes-list.ts) names only in-tree tools
// that exist, each has a literal route and a native contract, and the contract's
// mirror of the kernel companies tools' params is the registry's own.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { app } from "~/app"
import { nativeRouteContract } from "~/lib/native-contract"
import { registerCompanyTools } from "~/modules/agent/tools/company-tools"
import { toolRegistry } from "~/modules/apps/app-registries"
import { NATIVE_APP_TOOLS, nativeAppToolRoutes } from "~/modules/apps/app-tool-routes-list"
import { KERNEL_TOOL_PARAMS } from "~/modules/apps/app-tools-native-contract"

const API_SRC = join(import.meta.dir, "..", "..")
const IN_TREE = ["tickets", "calendar", "projects", "mail"]

function manifestTools(appName: string): Record<string, unknown> {
  const path = join(API_SRC, "apps", appName, "app.manifest.json")
  return JSON.parse(readFileSync(path, "utf8")).tools as Record<string, unknown>
}

describe("the native app-tool list", () => {
  it("names only tools of the in-tree apps (and the kernel's companies tools)", () => {
    for (const route of nativeAppToolRoutes()) {
      const [toolApp, tool] = [route.toolName.split(":")[0] ?? "", route.tool]
      if (toolApp === "kernel") {
        expect(route.app).toBe("contacts")
        expect(Object.keys(KERNEL_TOOL_PARAMS)).toContain(tool)
        continue
      }
      expect(IN_TREE).toContain(toolApp)
      expect(Object.keys(manifestTools(toolApp))).toContain(tool)
    }
  })

  it("lists each tool once", () => {
    const paths = nativeAppToolRoutes().map((r) => r.path)
    expect(new Set(paths).size).toBe(paths.length)
    expect(paths.length).toBe(92)
  })

  it("serves the ticket screen's merge, move, team and audience actions (the web's bulk toolbar runs them)", () => {
    const paths = new Set(nativeAppToolRoutes().map((r) => r.path))
    expect(paths.has("/api/app-tools/mail/listAccounts")).toBe(true)
    for (const tool of ["merge", "ticketsMove", "setTeam", "setAudience"]) {
      expect(paths.has(`/api/app-tools/tickets/${tool}`)).toBe(true)
      expect(nativeRouteContract("POST", `/api/app-tools/tickets/${tool}`)?.operationId).toBe(
        `appToolTickets${tool[0]?.toUpperCase()}${tool.slice(1)}`,
      )
    }
  })

  it("has only built-in apps (no bundled or custom app)", () => {
    expect(Object.keys(NATIVE_APP_TOOLS).sort()).toEqual([
      "calendar",
      "contacts",
      "mail",
      "projects",
      "tickets",
    ])
  })

  it("every tool has a literal route and a native contract, listed in routes.json", () => {
    const served = new Set(app.routes.map((r) => `${r.method} ${r.path}`))
    const routesJson = JSON.parse(
      readFileSync(join(API_SRC, "..", "..", "native", "contract", "routes.json"), "utf8"),
    ) as { routes: Array<{ method: string; path: string }> }
    const listed = new Set(routesJson.routes.map((r) => `${r.method} ${r.path}`))
    for (const route of nativeAppToolRoutes()) {
      expect(served.has(`POST ${route.path}`)).toBe(true)
      expect(nativeRouteContract("POST", route.path)?.auth).toBe("bearer")
      expect(listed.has(`POST ${route.path}`)).toBe(true)
    }
    for (const scope of ["org", "user"]) {
      for (const method of ["GET", "PATCH"]) {
        const path = `/api/app-settings/:app/${scope}`
        expect(served.has(`${method} ${path}`)).toBe(true)
        expect(nativeRouteContract(method, path)).toBeDefined()
        expect(listed.has(`${method} ${path}`)).toBe(true)
      }
    }
  })

  it("the contract's companies params are the kernel registry's", () => {
    const orgId = "00000000-0000-4000-8000-00000000c0de"
    registerCompanyTools(orgId)
    try {
      for (const [tool, mirror] of Object.entries(KERNEL_TOOL_PARAMS)) {
        const registered = toolRegistry.get([orgId, "kernel", tool]) as
          | { params?: z.ZodType }
          | undefined
        expect(registered?.params).toBeDefined()
        expect(z.toJSONSchema(mirror)).toEqual(z.toJSONSchema(registered?.params as z.ZodType))
      }
    } finally {
      toolRegistry.deleteByPrefix([orgId, "kernel"])
    }
  })
})
