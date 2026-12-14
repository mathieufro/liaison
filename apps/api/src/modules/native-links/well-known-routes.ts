// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The files that let the native apps open this server's links: iOS universal
// links (`/.well-known/apple-app-site-association`, also at the root, where
// older iOS versions look) and Android App Links (`/.well-known/assetlinks.json`).
// Both are built from configuration, never hard-coded: `LIAISON_IOS_APP_IDS`
// (`TEAMID.bundle.id`, comma-separated), `LIAISON_ANDROID_PACKAGE` and
// `LIAISON_ANDROID_CERT_SHA256` (the signing certificates' fingerprints). A
// server without them answers 404, never an empty list: an app that cannot be
// verified opens the browser, which is what the person would get anyway.
// The same files let the apps use the passkeys registered on this domain.
//
// The link paths are the ones the apps route (their core router): conversations,
// sessions, chats, approvals, work, settings, search, help, an invitation
// (`/register?token=`), an attention item (`/?route=attention/...`) and any
// other view path. API, socket, sign-in, payment and static asset paths are
// excluded first, so they always stay in the browser.

import { Hono } from "hono"
import type { AppEnv } from "~/app-env"
import { env } from "~/lib/env"

/** How long Apple's CDN, Google's verifier and caches may keep a file. */
const CACHE_CONTROL = "public, max-age=3600"

/** Paths that never open the app (checked before the included ones). */
export const APP_LINK_EXCLUDED_PATHS = [
  "/api/*",
  "/ws*",
  "/auth/*",
  "/oauth/*",
  "/.well-known/*",
  "/assets/*",
  "/login*",
  "/signup*",
  "/pay*",
] as const

/** Paths the apps route, in order. `query` holds the query items a path needs. */
export const APP_LINK_INCLUDED_PATHS: ReadonlyArray<{
  path: string
  query?: Record<string, string>
}> = [
  { path: "/threads/*" },
  { path: "/sessions" },
  { path: "/sessions/*" },
  { path: "/chats" },
  { path: "/approvals" },
  { path: "/work" },
  { path: "/settings" },
  { path: "/search" },
  { path: "/help" },
  { path: "/register", query: { token: "?*" } },
  { path: "/", query: { route: "attention/*" } },
  { path: "/*" },
]

const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

/** The apple-app-site-association document, or null when no iOS app id is configured. */
export function appleAppSiteAssociation(): Record<string, unknown> | null {
  const appIDs = list(env.LIAISON_IOS_APP_IDS)
  if (appIDs.length === 0) return null
  const components = [
    ...APP_LINK_EXCLUDED_PATHS.map((p) => ({ "/": p, exclude: true })),
    ...APP_LINK_INCLUDED_PATHS.map(({ path, query }) => ({
      "/": path,
      ...(query ? { "?": query } : {}),
    })),
  ]
  // webcredentials: the apps may use this server's passkeys (the mailbox unlock's
  // passkey PRF), the same credentials the web registered for this domain.
  return { applinks: { details: [{ appIDs, components }] }, webcredentials: { apps: appIDs } }
}

/** The assetlinks.json statements, or null unless the package and a fingerprint are configured. */
export function androidAssetLinks(): Array<Record<string, unknown>> | null {
  const pkg = env.LIAISON_ANDROID_PACKAGE
  const fingerprints = [
    ...new Set(list(env.LIAISON_ANDROID_CERT_SHA256).map((f) => f.toUpperCase())),
  ]
  if (!pkg || fingerprints.length === 0) return null
  return [
    {
      // handle_all_urls: App Links. get_login_creds: the app may use this domain's
      // passkeys (the mailbox unlock's passkey PRF), as the web registered them.
      relation: [
        "delegate_permission/common.handle_all_urls",
        "delegate_permission/common.get_login_creds",
      ],
      target: {
        namespace: "android_app",
        package_name: pkg,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ]
}

function json(doc: unknown): Response {
  return new Response(JSON.stringify(doc), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": CACHE_CONTROL },
  })
}

/** Mounted at `/.well-known`. */
export const nativeLinksWellKnown = new Hono<AppEnv>()
  .get("/apple-app-site-association", (c) => {
    const doc = appleAppSiteAssociation()
    return doc ? json(doc) : c.notFound()
  })
  .get("/assetlinks.json", (c) => {
    const doc = androidAssetLinks()
    return doc ? json(doc) : c.notFound()
  })

/** Mounted at the root: the association file where older iOS versions fetch it. */
export const nativeLinksRoot = new Hono<AppEnv>().get("/apple-app-site-association", (c) => {
  const doc = appleAppSiteAssociation()
  return doc ? json(doc) : c.notFound()
})
