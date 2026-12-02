// SPDX-License-Identifier: FSL-1.1-ALv2
// The native apps' verified-link files: built from configuration, 404 without it, served as
// cacheable JSON at /.well-known and (iOS) at the root, with the API, socket, sign-in, payment and
// asset paths excluded before any path the apps route.
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Hono } from "hono"
import { env } from "~/lib/env"
import { isBackendPath } from "~/lib/server"
import {
  APP_LINK_EXCLUDED_PATHS,
  appleAppSiteAssociation,
  nativeLinksRoot,
  nativeLinksWellKnown,
} from "~/modules/native-links/well-known-routes"

const mutableEnv = env as {
  LIAISON_IOS_APP_IDS?: string
  LIAISON_ANDROID_PACKAGE?: string
  LIAISON_ANDROID_CERT_SHA256?: string
}
const saved = { ...mutableEnv }
const FP = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase()).join(":")

const server = new Hono().route("/.well-known", nativeLinksWellKnown).route("/", nativeLinksRoot)
const get = (path: string) => server.request(`https://acme.example.com${path}`)

afterEach(() => {
  Object.assign(mutableEnv, saved)
})

describe("apple-app-site-association", () => {
  test("unset: 404 at both locations", async () => {
    mutableEnv.LIAISON_IOS_APP_IDS = undefined
    expect((await get("/.well-known/apple-app-site-association")).status).toBe(404)
    expect((await get("/apple-app-site-association")).status).toBe(404)
  })

  test("configured: the app ids and the link paths, excluded paths first, as cacheable JSON", async () => {
    mutableEnv.LIAISON_IOS_APP_IDS = "ABCDE12345.com.example.app, ABCDE12345.com.example.beta"
    for (const path of ["/.well-known/apple-app-site-association", "/apple-app-site-association"]) {
      const res = await get(path)
      expect(res.status).toBe(200)
      expect(res.headers.get("content-type")).toBe("application/json")
      expect(res.headers.get("cache-control")).toContain("max-age=")
      const doc = (await res.json()) as {
        webcredentials: { apps: string[] }
        applinks: {
          details: Array<{
            appIDs: string[]
            components: Array<{ "/": string; exclude?: boolean; "?"?: Record<string, string> }>
          }>
        }
      }
      const [detail] = doc.applinks.details
      expect(detail?.appIDs).toEqual(["ABCDE12345.com.example.app", "ABCDE12345.com.example.beta"])
      const components = detail?.components ?? []
      const firstIncluded = components.findIndex((c) => !c.exclude)
      expect(components.slice(0, firstIncluded).map((c) => c["/"])).toEqual([
        ...APP_LINK_EXCLUDED_PATHS,
      ])
      expect(components.slice(firstIncluded).every((c) => !c.exclude)).toBe(true)
      for (const p of ["/api/*", "/ws*", "/login*", "/signup*", "/pay*", "/.well-known/*"]) {
        expect(components.find((c) => c["/"] === p)?.exclude).toBe(true)
      }
      expect(components.find((c) => c["/"] === "/register")?.["?"]).toEqual({ token: "?*" })
      expect(components.find((c) => c["/"] === "/")?.["?"]).toEqual({ route: "attention/*" })
      expect(components.at(-1)).toEqual({ "/": "/*" })
      // The same apps may use the passkeys registered on this domain.
      expect(doc.webcredentials.apps).toEqual(detail?.appIDs)
    }
  })
})

/** AASA component matching: `*` any run of characters, `?` one; the first component wins. */
function aasaMatch(pattern: string, path: string): boolean {
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")
  return new RegExp(`^${re}$`).test(path)
}

test("every add-on view path (bundled apps and the conformance fixture) is a universal link", () => {
  mutableEnv.LIAISON_IOS_APP_IDS = "ABCDE12345.com.example.app"
  const doc = appleAppSiteAssociation() as {
    applinks: {
      details: Array<{ components: Array<{ "/": string; exclude?: boolean; "?"?: unknown }> }>
    }
  }
  const components = doc.applinks.details[0]?.components ?? []
  const root = join(import.meta.dir, "../../../../..")
  const manifests = [
    ...readdirSync(join(root, "bundled-apps")).map((d) =>
      join(root, "bundled-apps", d, "app.manifest.json"),
    ),
    join(root, "apps/native/parity/fixture-app/app.manifest.json"),
  ].filter((f) => existsSync(f))
  const patterns = manifests.flatMap((f) =>
    [...readFileSync(f, "utf8").matchAll(/"urlPattern":\s*"([^"]+)"/g)].map((m) => m[1] as string),
  )
  expect(patterns.length).toBeGreaterThanOrEqual(40)
  for (const pattern of patterns) {
    const path = pattern.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, "x-1")
    const first = components.find((c) => !c["?"] && aasaMatch(c["/"], path))
    expect({ path, excluded: first?.exclude === true, matched: first !== undefined }).toEqual({
      path,
      excluded: false,
      matched: true,
    })
  }
})

describe("assetlinks.json", () => {
  test("404 unless both the package and a fingerprint are set", async () => {
    mutableEnv.LIAISON_ANDROID_PACKAGE = undefined
    mutableEnv.LIAISON_ANDROID_CERT_SHA256 = FP
    expect((await get("/.well-known/assetlinks.json")).status).toBe(404)
    mutableEnv.LIAISON_ANDROID_PACKAGE = "com.example.app"
    mutableEnv.LIAISON_ANDROID_CERT_SHA256 = undefined
    expect((await get("/.well-known/assetlinks.json")).status).toBe(404)
  })

  test("configured: one statement (app links and passkeys) for the package and its fingerprints", async () => {
    mutableEnv.LIAISON_ANDROID_PACKAGE = "com.example.app"
    mutableEnv.LIAISON_ANDROID_CERT_SHA256 = `${FP.toLowerCase()},${FP}`
    const res = await get("/.well-known/assetlinks.json")
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("application/json")
    expect(await res.json()).toEqual([
      {
        relation: [
          "delegate_permission/common.handle_all_urls",
          "delegate_permission/common.get_login_creds",
        ],
        target: {
          namespace: "android_app",
          package_name: "com.example.app",
          sha256_cert_fingerprints: [FP],
        },
      },
    ])
  })
})

test("the server hands both locations to the API, never to the web app", () => {
  expect(isBackendPath("/.well-known/assetlinks.json")).toBe(true)
  expect(isBackendPath("/.well-known/apple-app-site-association")).toBe(true)
  expect(isBackendPath("/apple-app-site-association")).toBe(true)
})
