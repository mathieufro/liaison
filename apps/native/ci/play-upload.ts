#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The release train's Android upload: one signed AAB to one Google Play track,
// through the Play Developer API (androidpublisher v3), with a service account
// the operator's workflow hands over as a file. No third-party action, no
// Gradle plugin: an edit is opened, the bundle uploaded, the track set to that
// version code alone, the edit committed. A failure before the commit leaves
// nothing on Play (an uncommitted edit expires by itself).
//
// Usage:
//   bun apps/native/ci/play-upload.ts --aab <file> --package <id> --track internal
//       --version-code <n> --release-name <tag> [--status completed|draft] [--dry-run]
//   LIAISON_PLAY_SERVICE_ACCOUNT_FILE   the service account JSON key
// --dry-run checks the inputs and the key, signs the token request, and prints
// the calls it would make; it sends nothing.
// `draft`: an app that has never been published accepts only draft releases.

import { createSign } from "node:crypto"
import { readFileSync, statSync } from "node:fs"

export const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications"
export const UPLOAD_API = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications"
export const TOKEN_URL = "https://oauth2.googleapis.com/token"
export const SCOPE = "https://www.googleapis.com/auth/androidpublisher"
export const TRACKS = ["internal", "alpha", "beta"] as const
export type Track = (typeof TRACKS)[number]

export interface ServiceAccount {
  client_email: string
  private_key: string
  token_uri?: string
}

export interface UploadOptions {
  aab: string
  packageName: string
  track: Track
  versionCode: number
  releaseName: string
  status: "completed" | "draft"
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url")

/** The signed JWT a service account exchanges for an access token (RFC 7523). */
export function tokenAssertion(account: ServiceAccount, nowSeconds: number): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))
  const claims = b64url(
    JSON.stringify({
      iss: account.client_email,
      scope: SCOPE,
      aud: account.token_uri ?? TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  )
  const signer = createSign("RSA-SHA256")
  signer.update(`${header}.${claims}`)
  return `${header}.${claims}.${b64url(signer.sign(account.private_key))}`
}

export function readServiceAccount(file: string): ServiceAccount {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<ServiceAccount> & { type?: string }
  if (parsed.type !== "service_account" || !parsed.client_email || !parsed.private_key) {
    throw new Error(`${file} is not a service account key (type, client_email, private_key)`)
  }
  return parsed as ServiceAccount
}

/** Refuses inputs that could put the wrong build on a track. */
export function checkOptions(o: UploadOptions): void {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(o.packageName)) throw new Error(`not a package name: ${o.packageName}`)
  if (!TRACKS.includes(o.track)) throw new Error(`track ${o.track}: the train uploads to ${TRACKS.join(", ")} only, never production`)
  if (!Number.isInteger(o.versionCode) || o.versionCode < 1 || o.versionCode > 2_100_000_000) {
    throw new Error(`not a version code: ${o.versionCode}`)
  }
  if (!/^(nightly-\d{8}|v\d+\.\d+\.\d+)$/.test(o.releaseName)) throw new Error(`not a train tag: ${o.releaseName}`)
  if (!o.aab.endsWith(".aab") || statSync(o.aab).size === 0) throw new Error(`not an app bundle: ${o.aab}`)
}

export interface Call {
  method: "POST" | "PUT"
  url: string
  body: "aab" | Record<string, unknown> | null
}

/** The calls of one upload, in order. `{edit}` is the edit id Play returns. */
export function plan(o: UploadOptions): Call[] {
  const app = encodeURIComponent(o.packageName)
  return [
    { method: "POST", url: `${API}/${app}/edits`, body: {} },
    { method: "POST", url: `${UPLOAD_API}/${app}/edits/{edit}/bundles?uploadType=media`, body: "aab" },
    {
      method: "PUT",
      url: `${API}/${app}/edits/{edit}/tracks/${o.track}`,
      body: {
        track: o.track,
        releases: [{ name: o.releaseName, versionCodes: [String(o.versionCode)], status: o.status }],
      },
    },
    { method: "POST", url: `${API}/${app}/edits/{edit}:commit`, body: null },
  ]
}

export async function upload(
  o: UploadOptions,
  account: ServiceAccount,
  fetchImpl: typeof fetch = fetch,
  log: (line: string) => void = console.log,
): Promise<void> {
  const tokenRes = await fetchImpl(account.token_uri ?? TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: tokenAssertion(account, Math.floor(Date.now() / 1000)),
    }),
  })
  if (!tokenRes.ok) throw new Error(`token request: HTTP ${tokenRes.status}`)
  const token = ((await tokenRes.json()) as { access_token?: string }).access_token
  if (!token) throw new Error("token request: no access_token")
  let edit = ""
  for (const call of plan(o)) {
    const url = call.url.replace("{edit}", encodeURIComponent(edit))
    const headers: Record<string, string> = { authorization: `Bearer ${token}` }
    let body: BodyInit | undefined
    if (call.body === "aab") {
      headers["content-type"] = "application/octet-stream"
      body = Bun.file(o.aab)
    } else if (call.body) {
      headers["content-type"] = "application/json"
      body = JSON.stringify(call.body)
    }
    const res = await fetchImpl(url, { method: call.method, headers, body })
    const text = await res.text()
    if (!res.ok) throw new Error(`${call.method} ${call.url}: HTTP ${res.status} ${text.slice(0, 500)}`)
    if (!edit) {
      edit = (JSON.parse(text) as { id?: string }).id ?? ""
      if (!edit) throw new Error("Play opened no edit")
    }
    log(`play: ${call.method} ${call.url.replace(API, "").replace(UPLOAD_API, "")} ok`)
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const value = (flag: string) => {
    const at = argv.indexOf(flag)
    return at === -1 ? undefined : argv[at + 1]
  }
  try {
    const options: UploadOptions = {
      aab: value("--aab") ?? "",
      packageName: value("--package") ?? "",
      track: (value("--track") ?? "internal") as Track,
      versionCode: Number(value("--version-code")),
      releaseName: value("--release-name") ?? "",
      status: value("--status") === "draft" ? "draft" : "completed",
    }
    checkOptions(options)
    const file = process.env.LIAISON_PLAY_SERVICE_ACCOUNT_FILE
    if (!file) throw new Error("LIAISON_PLAY_SERVICE_ACCOUNT_FILE is not set")
    const account = readServiceAccount(file)
    tokenAssertion(account, Math.floor(Date.now() / 1000))
    if (argv.includes("--dry-run")) {
      for (const call of plan(options)) console.log(`dry run: ${call.method} ${call.url}`)
      console.log(`dry run: nothing sent (${options.releaseName}, version code ${options.versionCode}, ${options.track})`)
    } else {
      await upload(options, account)
      console.log(`play: ${options.releaseName} (version code ${options.versionCode}) is on the ${options.track} track`)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
