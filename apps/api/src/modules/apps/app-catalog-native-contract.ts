// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the add-on list and the App store mirrored under
// `/api/app-catalog` (app-catalog-routes.ts), and for the tools an app's settings
// page names (`POST /api/app-settings/:app/ops/:tool`, settings-routes.ts).
//
// An add-on's manifest parts (views, slots, settings...) are the app's own
// declarations: passed as JSON, read by the container and the settings renderer,
// which skip what they do not know. The App store's answers are the install
// routes' own (install-routes.ts), declared as JSON objects here: only the Android
// store reads them and it reads them field by field.
//
// Also the kernel catalogue reads at the same address (the same handlers and scopes as
// their `/api/apps` address): the app registry (apps admins), every app's declared
// connections and their account counts, the features switched on and an app's
// switchable ones, the dimension catalogue and a dimension's values (users admins),
// read off install-routes.ts (AppRegistryEntry + orgStatus), connection-overview.ts
// (AppConnectionView), org-features.ts (AdminFeature) and routes.ts.
//
// PURE: zod only.
import { appRegistryEntrySchema } from "@liaison/app-sdk"
import { z } from "zod"
import { type NativeRouteContract, registerNativeRoute } from "~/lib/native-contract"

const json = z.unknown()
const jsonObject = z.record(z.string(), z.unknown())

const addonManifestSchema = z.object({
  name: z.string(),
  views: json.optional(),
  slots: json.optional(),
  contributions: json.optional(),
  bulk: json.optional(),
  savedViews: json.optional(),
  entities: json.optional(),
  tools: json.optional(),
  /** `app`, or what the app declares itself as. */
  kind: z.string().optional(),
  /** The declarative settings page (sections of blocks), when the app has one. */
  settings: json.optional(),
  description: z.string().optional(),
  displayName: z.string().optional(),
  version: z.string().optional(),
  license: z.string().optional(),
  author: z.string().optional(),
  homepage: z.string().optional(),
  /** The icon as SVG data, shown only as an image source after the client's own check. */
  iconSvg: z.string().optional(),
  iconName: z.string().optional(),
  attention: json.optional(),
  /** The host API range the app's interface needs (`^1` when absent): a client with an older host API answers its newer calls `unsupported`. */
  host: z.string().optional(),
  /** `requires.settingsSchema`: the settings page format the app needs (a client that knows less draws what it knows). */
  requires: z.object({ settingsSchema: z.number().int().optional() }).optional(),
})

const addonEntrySchema = z.object({
  name: z.string(),
  firstParty: z.literal(true).optional(),
  signed: z.literal(true).optional(),
  manifest: addonManifestSchema,
  /** The app's `ui.js`, with its `?t=` token when it is not first-party; null when none is served. */
  uiBundleUrl: z.string().nullable(),
  /** The SHA-256 (hex) of the served `ui.js`; a native client checks its cached bundle against it. */
  uiBundleSha256: z.string().optional(),
  /** The app's frame on an origin of its own, when the server has those. */
  frameUrl: z.string().optional(),
  /** Why an installed interface is not served here. */
  pageUnavailable: z.enum(["no_org_hosts", "not_approved", "wrong_host"]).optional(),
  /** The hosts the app's links may open (its granted declared hosts). */
  externalHosts: z.array(z.string()).optional(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/app-catalog/manifests",
  operationId: "listAddonManifests",
  summary:
    "The apps the caller sees, with their manifests and interface bundle URLs (the handler of GET /api/apps/manifests): the native add-on list.",
  auth: "bearer",
  bareResponse: true,
  response: z.object({
    data: z.array(addonEntrySchema),
    /** Apps Off, removed or restricted away from the caller: their open views read as unavailable. */
    unavailableApps: z.array(z.string()),
  }),
})

const nameParam = z.object({ name: z.string() })

registerNativeRoute({
  method: "GET",
  path: "/api/app-catalog/catalog",
  operationId: "listAppStoreCatalog",
  summary:
    "The App store listings (baked first-party apps, then a configured registry's), with their installed state; admins only.",
  auth: "bearer",
  response: z.object({
    apps: z.array(jsonObject),
    /** `registry_unreachable` when the registry could not be read (the baked apps are still listed). */
    notice: z.string().optional(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/app-catalog/install-permission",
  operationId: "getAppStoreInstallPermission",
  summary: "Whether this workspace may install, upgrade and remove apps; admins only.",
  auth: "bearer",
  response: z.object({ canManageInstalls: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/app-catalog/catalog/:name/install",
  operationId: "installAppStoreApp",
  summary:
    "Install a first-party catalogue app in one click; admins of the operator workspace only.",
  auth: "bearer",
  pathParams: nameParam,
  response: jsonObject,
})

registerNativeRoute({
  method: "POST",
  path: "/api/app-catalog/:name/upgrade/preview",
  operationId: "previewAppStoreUpgrade",
  summary:
    "Read an installed app's update channel: up to date, or the new version with the scopes, capabilities and hosts it adds.",
  auth: "bearer",
  pathParams: nameParam,
  response: jsonObject,
})

registerNativeRoute({
  method: "POST",
  path: "/api/app-catalog/:name/upgrade/apply",
  operationId: "applyAppStoreUpgrade",
  summary:
    "Upgrade an installed app from its update channel with the grants the admin consented to.",
  auth: "bearer",
  pathParams: nameParam,
  requestBody: z.object({
    grantedScopes: z.array(z.string()).optional(),
    grantedConnections: z.array(z.string()).optional(),
    grantedCapabilities: z.array(z.string()).optional(),
    grantedCrossAppCalls: z.array(z.string()).optional(),
    grantedDomains: z.array(z.string()).optional(),
    approveUiFullAccess: z.boolean().optional(),
    allowDowngrade: z.boolean().optional(),
  }),
  response: jsonObject,
})

registerNativeRoute({
  method: "POST",
  path: "/api/app-catalog/:name/rollback",
  operationId: "rollbackAppStoreApp",
  summary: "Make an installed app's previous version the active one again.",
  auth: "bearer",
  pathParams: nameParam,
  response: jsonObject,
  errors: { 410: ["app_disabled"] },
})

registerNativeRoute({
  method: "GET",
  path: "/api/app-catalog/:name/outbound",
  operationId: "getAppStoreOutbound",
  summary: "The hosts an installed app may reach: declared, granted and waiting for consent.",
  auth: "bearer",
  pathParams: nameParam,
  response: jsonObject,
  errors: { 410: ["app_disabled"] },
})

registerNativeRoute({
  method: "POST",
  path: "/api/app-catalog/:name/outbound",
  operationId: "setAppStoreOutbound",
  summary: "Grant declared hosts waiting for consent, or revoke granted ones.",
  auth: "bearer",
  pathParams: nameParam,
  requestBody: z.object({
    grant: z.array(z.string()).optional(),
    revoke: z.array(z.string()).optional(),
  }),
  response: jsonObject,
  errors: { 410: ["app_disabled"] },
})

registerNativeRoute({
  method: "POST",
  path: "/api/app-catalog/:name/ui-approval",
  operationId: "setAppStoreUiApproval",
  summary:
    "Record or withdraw the admin's approval that an installed app's interface runs with their session.",
  auth: "bearer",
  pathParams: nameParam,
  requestBody: z.object({ approved: z.boolean(), confirm: z.string().optional() }),
  response: z.object({ name: z.string(), version: z.string(), uiFullAccessApproved: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/app-settings/:app/ops/:tool",
  operationId: "runAppSettingsTool",
  summary:
    "Run one of the tools an app's settings page names (list, tree, options, status or a field's get/set), as a person's click: same scopes, approvals and audit as the web's run-tool. Any other tool answers 404.",
  auth: "bearer",
  pathParams: z.object({ app: z.string(), tool: z.string() }),
  requestBody: z.object({
    /** The tool's own params. */
    params: jsonObject.optional(),
    /** The conversation the call belongs to, when it was made from one. */
    threadId: z.string().optional(),
  }),
  response: z
    .unknown()
    .describe(
      "The tool's own answer (its data), or { blocked } when the call parked for approval and nothing ran yet.",
    ),
  errors: { 410: ["app_disabled"] },
})

/* The kernel catalogue reads */

function route(c: Omit<NativeRouteContract, "auth" | "path"> & { path: string }) {
  registerNativeRoute({ ...c, auth: "bearer", path: `/api/app-catalog${c.path}` })
}

const connectionView = z.object({
  name: z.string(),
  type: z.enum(["oauth2", "credentials"]),
  description: z.string().optional(),
  credentialFields: z
    .array(
      z.object({
        name: z.string(),
        label: z.string(),
        type: z.string(),
        required: z.boolean().optional(),
        /** The stored value may be read back to prefill an edit form (it holds no secret). */
        readable: z.boolean().optional(),
        /** A value the field refuses before anything is stored (never echoed). */
        refusePattern: z
          .object({
            pattern: z.string(),
            code: z.string(),
            message: z.string(),
            messageKey: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  setupGuide: z
    .object({
      summary: z.string().optional(),
      steps: z.array(z.string()).optional(),
      docsUrl: z.string().optional(),
    })
    .optional(),
  templateVars: z.array(z.string()).optional(),
  identifierVar: z.string().optional(),
  optional: z.boolean(),
  purpose: z.string().optional(),
  multiInstance: z.literal(true).optional(),
  adminScope: z.string(),
  accounts: z.object({ active: z.number().int(), error: z.number().int() }),
})

const appName = z.object({ appName: z.string() })

route({
  method: "GET",
  path: "",
  operationId: "listAppCatalog",
  summary:
    "The apps on this server (built in and installed) with their version, state and this workspace's state of each. Apps admins.",
  response: z.array(appRegistryEntrySchema.extend({ orgStatus: z.string() })),
})

route({
  method: "GET",
  path: "/connections",
  operationId: "listAppCatalogConnections",
  summary:
    "Every app's declared connections (what a connect form needs, never a secret) and how many accounts each has, by app.",
  response: z.record(z.string(), z.array(connectionView)),
})

route({
  method: "GET",
  path: "/features",
  operationId: "listEnabledAppFeatures",
  summary: "The app features switched on in this workspace (what is not listed is off).",
  response: z.array(z.object({ app: z.string(), feature: z.string() })),
})

route({
  method: "GET",
  path: "/dimensions",
  operationId: "listAppDimensions",
  summary: "The dimensions access can be granted on (an app's, e.g. a mail inbox). Users admins.",
  response: z.array(
    z.object({
      app: z.string(),
      key: z.string(),
      localKey: z.string(),
      label: z.string(),
      type: z.string(),
      order: z.array(z.string()).optional(),
      values: z.array(z.string()).optional(),
      valueSource: z.object({ kind: z.string() }).optional(),
    }),
  ),
})

route({
  method: "GET",
  path: "/dimensions/:dimensionKey/values",
  operationId: "listAppDimensionValues",
  summary: "The values of a dimension with a value source (e.g. the org's inboxes). Users admins.",
  pathParams: z.object({ dimensionKey: z.string() }),
  response: z.array(
    z.object({ value: z.string(), label: z.string(), sublabel: z.string().optional() }),
  ),
})

route({
  method: "GET",
  path: "/:appName/connections",
  operationId: "listAppConnectionViews",
  summary: "One app's declared connections and their account counts.",
  pathParams: appName,
  response: z.array(connectionView),
})

route({
  method: "GET",
  path: "/:appName/features",
  operationId: "listAppAdminFeatures",
  summary: "One app's features an admin switches, whether each is on, and whether the caller may.",
  pathParams: appName,
  response: z.array(
    z.object({
      feature: z.string(),
      labelKey: z.string(),
      descriptionKey: z.string().optional(),
      adminScope: z.string(),
      enabled: z.boolean(),
      canChange: z.boolean(),
    }),
  ),
})
