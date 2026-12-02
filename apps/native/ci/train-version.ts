#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The release train's stamp: what one server tag turns into on each client.
//
// A green nightly tags `nightly-YYYYMMDD`; a release tags `vX.Y.Z`. The
// operator's release train builds every client from the commit a tag names and
// stamps each build with that tag, so any build says which server it was cut
// from. This file is the one place the numbers are decided:
//
//   build number  iOS CFBundleVersion and Android versionCode, one integer
//                 YYYYMMDDNN. A nightly uses its tag's date and NN = the run
//                 attempt (01-49); a release uses the day it is built and
//                 NN = 50 + the attempt (50-99). One nightly tag a day, and a
//                 release is cut from a nightly that was built before it, so
//                 the numbers only grow: the stores refuse a number they have
//                 seen, and a lower versionCode never reaches a device.
//                 Android's ceiling (2100000000) holds until the year 2100.
//   marketing     the app's own version (MARKETING_VERSION, versionName), read
//                 from the tree and never derived from the server tag: the
//                 apps have their own semver (2.Y.Z).
//   desktop       a nightly only: the desktop app's version on disk, then
//                 -nightly.YYYYMMDD (apps/desktop/ci/channel.ts).
//
// Usage:
//   bun apps/native/ci/train-version.ts --tag <tag> [--attempt N] [--today YYYYMMDD]
//                                       [--github-output <file>]
// Prints the stamp as JSON; with --github-output also appends key=value lines.

import { appendFileSync, readFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

export const NIGHTLY_TAG = /^nightly-(\d{4})(\d{2})(\d{2})$/
export const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/

/** Android's largest accepted versionCode. */
export const MAX_VERSION_CODE = 2_100_000_000

export type TagKind = "nightly" | "release"

export interface Stamp {
  tag: string
  kind: TagKind
  /** CFBundleVersion and versionCode. */
  buildNumber: number
  /** The apps' own version, from the tree. */
  marketingVersion: string
  /** The desktop nightly channel version, or "" for a release tag. */
  desktopVersion: string
}

export function tagKind(tag: string): TagKind {
  if (NIGHTLY_TAG.test(tag)) return "nightly"
  if (RELEASE_TAG.test(tag)) return "release"
  throw new Error(`not a train tag: ${JSON.stringify(tag)} (nightly-YYYYMMDD or vX.Y.Z)`)
}

function validDay(day: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(day)
  if (!m) throw new Error(`not a day: ${JSON.stringify(day)} (YYYYMMDD)`)
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  if (date.toISOString().slice(0, 10).replaceAll("-", "") !== day) {
    throw new Error(`not a calendar day: ${day}`)
  }
  return day
}

/** The build number of one attempt at one tag (see the header). */
export function buildNumber(tag: string, attempt: number, today: string): number {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 49) {
    throw new Error(`attempt must be 1 to 49, got ${attempt}`)
  }
  const kind = tagKind(tag)
  const day = validDay(kind === "nightly" ? tag.slice("nightly-".length) : today)
  const number = Number(day) * 100 + (kind === "nightly" ? attempt : 50 + attempt)
  if (number > MAX_VERSION_CODE) throw new Error(`build number ${number} is over Android's ceiling`)
  return number
}

/** MARKETING_VERSION of the iOS app (every target must agree). */
export function iosMarketingVersion(pbxproj: string): string {
  const versions = new Set([...pbxproj.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((m) => m[1]))
  if (versions.size !== 1) {
    throw new Error(`the iOS targets disagree on MARKETING_VERSION: ${[...versions].join(", ") || "none"}`)
  }
  return [...versions][0] as string
}

/** versionName of the Android app. */
export function androidVersionName(gradle: string): string {
  const m = /versionName = "([^"]+)"/.exec(gradle)
  if (!m) throw new Error("no versionName in the Android build script")
  return m[1] as string
}

export function stamp(
  tag: string,
  options: { attempt: number; today: string; root?: string },
): Stamp {
  const root = options.root ?? ROOT
  const read = (rel: string) => readFileSync(path.join(root, rel), "utf8")
  const kind = tagKind(tag)
  const ios = iosMarketingVersion(read("apps/native/ios/Liaison.xcodeproj/project.pbxproj"))
  const android = androidVersionName(read("apps/native/android/build.gradle.kts"))
  if (ios !== android) {
    throw new Error(`iOS is ${ios} and Android ${android}: both apps ship one marketing version`)
  }
  const desktop = (JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")) as { version: string })
    .version
  return {
    tag,
    kind,
    buildNumber: buildNumber(tag, options.attempt, options.today),
    marketingVersion: ios,
    desktopVersion: kind === "nightly" ? `${desktop}-nightly.${tag.slice("nightly-".length)}` : "",
  }
}

/** The step outputs of a GitHub Actions job, one key=value line each. */
export function githubOutput(s: Stamp): string {
  return [
    `tag=${s.tag}`,
    `kind=${s.kind}`,
    `build_number=${s.buildNumber}`,
    `marketing_version=${s.marketingVersion}`,
    `desktop_version=${s.desktopVersion}`,
  ]
    .map((line) => `${line}\n`)
    .join("")
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const value = (flag: string) => {
    const at = argv.indexOf(flag)
    return at === -1 ? undefined : argv[at + 1]
  }
  try {
    const tag = value("--tag")
    if (!tag) throw new Error("usage: train-version.ts --tag <tag> [--attempt N] [--today YYYYMMDD] [--github-output <file>]")
    const result = stamp(tag, {
      attempt: Number(value("--attempt") ?? "1"),
      today: value("--today") ?? new Date().toISOString().slice(0, 10).replaceAll("-", ""),
    })
    const out = value("--github-output")
    if (out) appendFileSync(out, githubOutput(result))
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
