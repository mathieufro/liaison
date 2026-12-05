// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The release train's build scripts (ios-train.sh, android-train.sh), run in
// plan mode: what they would run, and what they refuse before running anything.
import { describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "..", "..", "..")
const BASE = {
  PATH: process.env.PATH ?? "",
  LIAISON_TRAIN_PLAN: "1",
  LIAISON_RELEASE_TAG: "nightly-20261202",
  LIAISON_BUILD_NUMBER: "2026120201",
  LIAISON_TRAIN_OUT: "/tmp/liaison-train-plan",
  ASC_KEY_ID: "KEYID",
  ASC_ISSUER_ID: "ISSUER",
  ASC_KEY_PATH: "/tmp/key.p8",
  LIAISON_ANDROID_UPLOAD_STORE_FILE: "/tmp/upload.jks",
}

function plan(script: string, env: Record<string, string> = {}) {
  const r = spawnSync("bash", [path.join(import.meta.dir, script)], { cwd: ROOT, env: { ...BASE, ...env }, encoding: "utf8" })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

describe("ios-train.sh", () => {
  it("archives the stamped build and exports it for App Store Connect, uploading only in upload mode", () => {
    const r = plan("ios-train.sh")
    expect(r.code).toBe(0)
    expect(r.out).toContain("xcodebuild archive")
    expect(r.out).toContain("CURRENT_PROJECT_VERSION=2026120201")
    expect(r.out).toContain("LIAISON_RELEASE_TAG=nightly-20261202")
    expect(r.out).toContain("native-privacy-manifest.ts --binary")
    expect(r.out).toContain("(destination export)")
    expect(plan("ios-train.sh", { LIAISON_TRAIN_MODE: "upload" }).out).toContain("(destination upload)")
  })

  it("refuses a tag, a build number or a mode it does not know", () => {
    expect(plan("ios-train.sh", { LIAISON_RELEASE_TAG: "main" }).code).not.toBe(0)
    expect(plan("ios-train.sh", { LIAISON_BUILD_NUMBER: "1" }).code).not.toBe(0)
    expect(plan("ios-train.sh", { LIAISON_TRAIN_MODE: "submit" }).code).not.toBe(0)
  })

  it("with p12 signing, archives unsigned, signs without the keychain and validates or uploads with altool", () => {
    const p12 = { LIAISON_IOS_SIGNING: "p12", LIAISON_IOS_P12: "/tmp/d.p12", LIAISON_IOS_P12_PASSWORD_FILE: "/tmp/pw", LIAISON_IOS_PROFILES: "/tmp/profiles" }
    const r = plan("ios-train.sh", p12)
    expect(r.code).toBe(0)
    expect(r.out).toContain("CODE_SIGNING_ALLOWED=NO")
    expect(r.out).not.toContain("-allowProvisioningUpdates")
    expect(r.out).toContain("ios-sign.ts --archive")
    expect(r.out).toContain("altool --validate-app")
    expect(r.out).not.toContain("-exportArchive")
    expect(plan("ios-train.sh", { ...p12, LIAISON_TRAIN_MODE: "upload" }).out).toContain("altool --upload-app")
    expect(plan("ios-train.sh", { LIAISON_IOS_SIGNING: "p12" }).code).not.toBe(0)
    expect(plan("ios-train.sh", { LIAISON_IOS_SIGNING: "keychain" }).code).not.toBe(0)
  })

  it("keeps the stamped number and marks a nightly internal only", () => {
    const source = Bun.file(path.join(import.meta.dir, "ios-train.sh"))
    return source.text().then((text) => {
      expect(text).toContain("<key>manageAppVersionAndBuildNumber</key><false/>")
      expect(text).toContain('[[ "$LIAISON_RELEASE_TAG" == nightly-* ]] && internal="<true/>"')
      // altool can say "Failed to validate package." and exit 0: the JSON verdict decides.
      expect(text).toContain("--output-format json")
      expect(text).toContain(`grep -q '"product-errors"' "$verdict"`)
      // The pending-compliance allowance is for validation only, never an upload.
      expect(text).toContain('[ "$mode" = export ] && [ "${LIAISON_IOS_EXPORT_COMPLIANCE_PENDING:-}" = 1 ]')
    })
  })
})

describe("android-train.sh", () => {
  it("bundles the stamped release and uploads only in upload mode, to internal by default", () => {
    const exported = plan("android-train.sh")
    expect(exported.code).toBe(0)
    expect(exported.out).toContain(":android:bundleRelease")
    expect(exported.out).toContain("-Pliaison.versionCode=2026120201")
    expect(exported.out).toContain("-Pliaison.releaseTag=nightly-20261202")
    expect(exported.out).not.toContain("play-upload.ts")
    const uploaded = plan("android-train.sh", { LIAISON_TRAIN_MODE: "upload" })
    expect(uploaded.out).toContain("play-upload.ts")
    expect(uploaded.out).toContain("--track internal")
    expect(uploaded.out).toContain("--release-name nightly-20261202")
  })

  it("refuses to build without an upload key or with a bad stamp", () => {
    expect(plan("android-train.sh", { LIAISON_ANDROID_UPLOAD_STORE_FILE: "" }).code).not.toBe(0)
    expect(plan("android-train.sh", { LIAISON_RELEASE_TAG: "nightly-1" }).code).not.toBe(0)
  })
})
