// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The release train's Play upload (play-upload.ts), against a recorded fake of
// the API: one edit, the bundle, the track set to this version alone, a commit.
import { describe, expect, it } from "bun:test"
import { createVerify, generateKeyPairSync } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { checkOptions, plan, type ServiceAccount, tokenAssertion, type UploadOptions, upload } from "./play-upload"

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const account: ServiceAccount = {
  client_email: "train@example.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
}

function options(over: Partial<UploadOptions> = {}): UploadOptions {
  const dir = mkdtempSync(path.join(tmpdir(), "liaison-play-"))
  const aab = path.join(dir, "app-release.aab")
  writeFileSync(aab, "PK fake bundle")
  return {
    aab,
    packageName: "sh.example.app",
    track: "internal",
    versionCode: 2026120201,
    releaseName: "nightly-20261202",
    status: "completed",
    ...over,
  }
}

describe("the token request", () => {
  it("is an RS256 JWT for the publisher scope, signed by the service account", () => {
    const jwt = tokenAssertion(account, 1_000)
    const [header, claims, signature] = jwt.split(".") as [string, string, string]
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" })
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_000,
      exp: 4_600,
    })
    const verify = createVerify("RSA-SHA256")
    verify.update(`${header}.${claims}`)
    expect(verify.verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true)
  })
})

describe("the inputs", () => {
  it("never targets production, and refuses anything but a train tag and a real bundle", () => {
    expect(() => checkOptions(options())).not.toThrow()
    expect(() => checkOptions(options({ track: "production" as never }))).toThrow(/never production/)
    expect(() => checkOptions(options({ releaseName: "main" }))).toThrow()
    expect(() => checkOptions(options({ versionCode: 0 }))).toThrow()
    expect(() => checkOptions(options({ versionCode: 2_100_000_001 }))).toThrow()
    expect(() => checkOptions(options({ packageName: "not a package" }))).toThrow()
    expect(() => checkOptions(options({ aab: "/tmp/app.apk" }))).toThrow()
  })
})

describe("the upload", () => {
  it("makes exactly the planned calls, with the edit id Play returns, and commits last", async () => {
    const seen: { method: string; url: string; body: string }[] = []
    const fake = (async (url: string, init: RequestInit) => {
      const body = init.body instanceof Blob ? "<aab>" : String(init.body ?? "")
      seen.push({ method: String(init.method), url: String(url), body })
      if (String(url).includes("oauth2")) return Response.json({ access_token: "t" })
      if (String(url).endsWith("/edits")) return Response.json({ id: "e1" })
      return Response.json({})
    }) as unknown as typeof fetch
    await upload(options(), account, fake, () => {})
    expect(seen.map((call) => `${call.method} ${call.url.replace(/^https:\/\/[^/]+/, "")}`)).toEqual([
      "POST /token",
      "POST /androidpublisher/v3/applications/sh.example.app/edits",
      "POST /upload/androidpublisher/v3/applications/sh.example.app/edits/e1/bundles?uploadType=media",
      "PUT /androidpublisher/v3/applications/sh.example.app/edits/e1/tracks/internal",
      "POST /androidpublisher/v3/applications/sh.example.app/edits/e1:commit",
    ])
    expect(seen[2]?.body).toBe("<aab>")
    expect(JSON.parse(seen[3]?.body ?? "{}")).toEqual({
      track: "internal",
      releases: [{ name: "nightly-20261202", versionCodes: ["2026120201"], status: "completed" }],
    })
  })

  it("stops before the commit when a call fails", async () => {
    const urls: string[] = []
    const fake = (async (url: string) => {
      urls.push(String(url))
      if (String(url).includes("oauth2")) return Response.json({ access_token: "t" })
      if (String(url).endsWith("/edits")) return Response.json({ id: "e1" })
      return new Response("version code used", { status: 403 })
    }) as unknown as typeof fetch
    await expect(upload(options(), account, fake, () => {})).rejects.toThrow(/403/)
    expect(urls.some((url) => url.endsWith(":commit"))).toBe(false)
  })

  it("plans a draft release when asked (an app never published accepts only drafts)", () => {
    const put = plan(options({ status: "draft" }))[2]
    expect((put?.body as { releases: { status: string }[] }).releases[0]?.status).toBe("draft")
  })
})
