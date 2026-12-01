// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the built-in apps' tools (app-tool-routes.ts) and
// for any app's declarative settings (settings-routes.ts, `/api/app-settings`).
//
// A tool route's request is `{ params, threadId? }`, `params` being the tool's own
// declared params: the in-tree manifest's JSON schema for an app tool, the kernel
// registry's zod schema for a companies tool (mirrored here, since this module stays
// pure: app-tools-native-contract.test.ts pins the mirror to the registry). Its
// answer is what run-tool answers: the tool's data, or `{ blocked }` when the call
// parked for approval. The tool's data is declared as JSON here; each area's exact
// answer shapes are registered with that area's api tests (native-mobile plan T4.0b).
//
// PURE: zod and the in-tree manifests (JSON, read from the source tree) only.
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"
import { NATIVE_APP_TOOLS, nativeAppToolRoutes } from "~/modules/apps/app-tool-routes-list"

type ManifestTools = Record<string, { params?: unknown; description?: string; readOnly?: boolean }>

/** `apps/api/src/apps`, where each in-tree app keeps its `app.manifest.json`. */
const IN_TREE_APPS = join(dirname(fileURLToPath(import.meta.url)), "../../apps")

/**
 * The tools of each app the route list names, read from that app's own in-tree manifest by
 * the list's `toolApp` (no app is named here): the list is the one place that says which
 * apps have native tool routes. The kernel's tools have no manifest (mirrored below).
 */
const MANIFEST_TOOLS: Record<string, ManifestTools> = Object.fromEntries(
  [...new Set(Object.values(NATIVE_APP_TOOLS).map((f) => f.toolApp))]
    .filter((app) => app !== "kernel")
    .map((app) => {
      const manifest = JSON.parse(
        readFileSync(join(IN_TREE_APPS, app, "app.manifest.json"), "utf8"),
      ) as { tools?: ManifestTools }
      return [app, manifest.tools ?? {}]
    }),
)

/** The kernel companies tools' params (modules/agent/tools/company-tools.ts). */
export const KERNEL_TOOL_PARAMS: Record<string, z.ZodType> = {
  companies_find_duplicates: z.object({}),
  companies_mark_not_same: z.object({
    aId: z.string().uuid(),
    bId: z.string().uuid(),
    undo: z.boolean().optional(),
  }),
  companies_merge: z.object({ sourceId: z.string().uuid(), targetId: z.string().uuid() }),
  companies_propose_from_contacts: z.object({ limit: z.number().min(1).max(200).optional() }),
  companies_read: z.object({ companyId: z.string().uuid() }),
}

/** The kernel companies tools that only read (company-tools.ts `readOnly`). */
export const KERNEL_TOOL_READ_ONLY: ReadonlySet<string> = new Set([
  "companies_find_duplicates",
  "companies_propose_from_contacts",
  "companies_read",
])

/** A tool declared read-only: its route takes no Idempotency-Key (a read is not deduped). */
export function nativeToolIsReadOnly(toolName: string): boolean {
  const [app = "", tool = ""] = splitToolName(toolName)
  if (app === "kernel") return KERNEL_TOOL_READ_ONLY.has(tool)
  return MANIFEST_TOOLS[app]?.[tool]?.readOnly === true
}

/** A tool's declared params as zod: its manifest JSON schema, or the kernel mirror above. */
export function nativeToolParamsSchema(toolName: string): z.ZodType {
  const [app = "", tool = ""] = splitToolName(toolName)
  if (app === "kernel") {
    const schema = KERNEL_TOOL_PARAMS[tool]
    if (!schema) throw new Error(`app-tools contract: no params mirror for ${toolName}`)
    return schema
  }
  const def = MANIFEST_TOOLS[app]?.[tool]
  if (!def) throw new Error(`app-tools contract: ${toolName} is not a tool of the in-tree manifest`)
  return def.params
    ? z.fromJSONSchema(def.params as Parameters<typeof z.fromJSONSchema>[0])
    : z.object({})
}

function splitToolName(toolName: string): [string, string] {
  const i = toolName.indexOf(":")
  return [toolName.slice(0, i), toolName.slice(i + 1)]
}

const pascal = (s: string) =>
  s
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join("")

/** The approval a parked call waits on (execute-tool.ts `blocked`), as run-tool answers it. */
const blockedSchema = z.object({ blocked: z.unknown() })

const toolAnswerSchema = z
  .unknown()
  .describe(
    "The tool's own answer (its data), or { blocked } when the call parked for approval and nothing ran yet.",
  )

// 403 is left undeclared: a restricted app answers `app_restricted`, a missing scope or a
// tool's own refusal answers its own code.
const appStateErrors = { 410: ["app_disabled"] } as const

for (const route of nativeAppToolRoutes()) {
  registerNativeRoute({
    method: "POST",
    path: route.path,
    operationId: `appTool${pascal(route.app)}${pascal(route.tool)}`,
    summary: `Run ${route.toolName} as a person's click (same scopes, approvals and audit as the web's run-tool).`,
    auth: "bearer",
    requestBody: z.object({
      // Described per tool, so no two tools' params (nor another route's empty
      // object) fold into one generated class.
      params: nativeToolParamsSchema(route.toolName)
        .describe(`The params of ${route.toolName}.`)
        .optional(),
      /** The conversation the call belongs to, when it was made from one. */
      threadId: z.string().optional(),
    }),
    response: toolAnswerSchema,
    errors: appStateErrors,
  })
}

/** Exported for the tests: `{ blocked }` is one form of every tool answer. */
export const nativeToolBlockedSchema = blockedSchema

const appParam = z.object({ app: z.string() })
const fieldErrorSchema = z.object({ code: z.string(), message: z.string() })
const settingsReadSchema = z.object({
  /** Field path -> value: the stored value, else the declared default, else null. */
  values: z.record(z.string(), z.unknown()),
  /** Field path -> why a tool-backed value could not be read (absent when none failed). */
  errors: z.record(z.string(), fieldErrorSchema).optional(),
})
const settingsWriteBody = z.union([
  z.object({ path: z.string(), value: z.unknown() }),
  z.object({ values: z.record(z.string(), z.unknown()) }),
])
const pendingSchema = z.object({ approvalRequestId: z.string().nullable() })
const settingsWriteSchema = z.union([
  z.object({ path: z.string(), value: z.unknown(), result: z.unknown().optional() }),
  z.object({
    paths: z.array(z.string()),
    values: z.record(z.string(), z.unknown()),
    result: z.unknown(),
  }),
  z.object({ path: z.string(), pending: pendingSchema }),
  z.object({ paths: z.array(z.string()), pending: pendingSchema }),
])
// Only the app-state refusal is declared: every other status may also carry a set
// tool's own code (settings-routes.ts passes a tool's status and code through).
const settingsErrors = { 410: ["app_disabled"] } as const

const settingsSectionSchema = z.object({
  id: z.string(),
  title: z.string(),
  titleKey: z.string().optional(),
  description: z.string().optional(),
  descriptionKey: z.string().optional(),
  scope: z.enum(["user", "org"]),
  /** The scope that administers an org section (absent on a user section). */
  adminScope: z.string().optional(),
  feature: z.string().optional(),
  /**
   * The section's blocks as the manifest declares them (app-sdk app-settings.ts): a
   * client draws the ones it knows and a block's `fallback` (or a calm "update" line) for
   * any other, so a newer server never breaks an installed app.
   */
  blocks: z.array(z.unknown()),
})

registerNativeRoute({
  method: "GET",
  path: "/api/app-settings/:app/sections",
  operationId: "getAppSettingsSections",
  summary:
    "The sections of an app's settings page the caller sees: user sections, then the org sections whose adminScope the caller holds; feature-off sections left out.",
  auth: "bearer",
  pathParams: appParam,
  response: z.object({ sections: z.array(settingsSectionSchema) }),
  errors: { 404: ["no_settings"], 410: ["app_disabled"] },
})

for (const scope of ["org", "user"] as const) {
  const Scope = scope === "org" ? "Org" : "User"
  registerNativeRoute({
    method: "GET",
    path: `/api/app-settings/:app/${scope}`,
    operationId: `getAppSettings${Scope}`,
    summary:
      scope === "org"
        ? "An app's workspace settings the caller may read (config and tool-backed values only for holders of the section's admin scope)."
        : "The caller's own settings of an app.",
    auth: "bearer",
    pathParams: appParam,
    response: settingsReadSchema,
    errors: { 404: ["no_settings"], 410: ["app_disabled"] },
  })
  registerNativeRoute({
    method: "PATCH",
    path: `/api/app-settings/:app/${scope}`,
    operationId: `patchAppSettings${Scope}`,
    summary:
      scope === "org"
        ? "Save one workspace setting of an app ({ path, value }), or several fields of one tool-backed section ({ values }); holders of the section's admin scope only. 202 { pending } when the set tool parked for approval."
        : "Save one of the caller's own settings of an app.",
    auth: "bearer",
    pathParams: appParam,
    requestBody: settingsWriteBody,
    status: [200, 202],
    response: settingsWriteSchema,
    errors: settingsErrors,
  })
}
