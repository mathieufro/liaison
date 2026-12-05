// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Signs an unsigned iOS archive for App Store Connect without the macOS
// keychain, then packages the IPA. For CI machines where `codesign` cannot
// use a distribution identity: a runner started as a launchd daemon reaches
// only the system trust store, so codesign never finds the WWDR intermediate
// in the job's keychain ("unable to build chain to self-signed root",
// errSecInternalComponent). rcodesign reads the identity from a .p12 and
// embeds the chain itself.
//
//   bun apps/native/ci/ios-sign.ts --archive <x.xcarchive> --settings <build-settings.json>
//     --profiles <dir of *.mobileprovision> --p12 <file> --p12-password-file <file>
//     --out <ipa> [--rcodesign <path>]
//
// --settings is `xcodebuild -showBuildSettings -json` for the archived scheme:
// each embedded bundle's entitlements file is its target's CODE_SIGN_ENTITLEMENTS.
// Entitlements are resolved the way an Xcode App Store export does: the team
// prefix filled in, application-identifier / team-identifier / get-task-allow /
// beta-reports-active / aps-environment taken from the bundle's profile. A key
// the profile does not allow fails the run here, not in App Review.
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

type Plist = Record<string, unknown>
type Profile = { file: string; name: string; team: string; appId: string; entitlements: Plist }

function arg(name: string, required = true): string {
  const i = process.argv.indexOf(`--${name}`)
  const v = i >= 0 ? process.argv[i + 1] : undefined
  if (!v && required) fail(`--${name} is required`)
  return v ?? ""
}

function fail(message: string): never {
  console.error(`ios-sign: ${message}`)
  process.exit(1)
}

function run(cmd: string, args: string[], opts: { input?: string; quiet?: boolean } = {}): string {
  const r = spawnSync(cmd, args, { encoding: "utf8", input: opts.input, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) fail(`${cmd} ${args.join(" ")} failed (${r.status}): ${(r.stderr || r.stdout || "").trim()}`)
  if (!opts.quiet && r.stderr.trim()) console.error(r.stderr.trim())
  return r.stdout
}

/** A plist file (XML, binary or with comments) as JSON. */
function readPlist(file: string): Plist {
  return JSON.parse(run("plutil", ["-convert", "json", "-o", "-", file], { quiet: true })) as Plist
}

function writePlist(file: string, value: Plist) {
  writeFileSync(`${file}.json`, JSON.stringify(value))
  run("plutil", ["-convert", "xml1", "-o", file, `${file}.json`])
  rmSync(`${file}.json`)
}

/** The XML plist inside a provisioning profile's CMS envelope (no trust evaluation needed). */
function readProfile(file: string, scratch: string): Profile {
  const raw = readFileSync(file).toString("latin1")
  const start = raw.indexOf("<?xml")
  const end = raw.indexOf("</plist>")
  if (start < 0 || end < 0) fail(`${file} is not a provisioning profile`)
  const xml = path.join(scratch, `${path.basename(file)}.plist`)
  writeFileSync(xml, raw.slice(start, end + "</plist>".length), "latin1")
  // Only the keys used here: the rest (dates, certificate data) has no JSON form.
  const entitlements = JSON.parse(run("plutil", ["-extract", "Entitlements", "json", "-o", "-", xml], { quiet: true })) as Plist
  const team = run("plutil", ["-extract", "TeamIdentifier.0", "raw", "-o", "-", xml], { quiet: true }).trim()
  const name = run("plutil", ["-extract", "Name", "raw", "-o", "-", xml], { quiet: true }).trim()
  return { file, name, team, appId: String(entitlements["application-identifier"] ?? ""), entitlements }
}

/** Does a profile value (possibly with a trailing `*`) allow a requested one? */
function allows(allowed: unknown, wanted: string): boolean {
  const list = Array.isArray(allowed) ? allowed.map(String) : allowed === undefined ? [] : [String(allowed)]
  return list.some((a) => a === wanted || (a.endsWith("*") && wanted.startsWith(a.slice(0, -1))))
}

function resolveEntitlements(source: string | undefined, profile: Profile, bundleId: string): Plist {
  const prefix = `${profile.team}.`
  const requested: Plist = source
    ? JSON.parse(JSON.stringify(readPlist(source)).replaceAll("$(AppIdentifierPrefix)", prefix).replaceAll("$(TeamIdentifierPrefix)", prefix))
    : {}
  const p = profile.entitlements
  const out: Plist = {}
  for (const [key, value] of Object.entries(requested)) {
    if (!(key in p)) fail(`${bundleId}: entitlement ${key} is not in profile "${profile.name}"`)
    if (key === "aps-environment") {
      out[key] = p[key] // the profile says which APNs host this signature is for (production in an App Store profile)
      continue
    }
    for (const v of Array.isArray(value) ? value : [value]) {
      if (typeof v === "string" && !allows(p[key], v)) fail(`${bundleId}: ${key} ${v} is not allowed by profile "${profile.name}"`)
    }
    out[key] = value
  }
  out["application-identifier"] = profile.appId
  out["com.apple.developer.team-identifier"] = profile.team
  out["get-task-allow"] = p["get-task-allow"] === true
  if (p["beta-reports-active"] === true) out["beta-reports-active"] = true
  return out
}

const archive = arg("archive")
const settingsFile = arg("settings")
const profilesDir = arg("profiles")
const p12 = arg("p12")
const p12Password = arg("p12-password-file")
const ipa = path.resolve(arg("out"))
const rcodesign = arg("rcodesign", false) || "rcodesign"

const appsDir = path.join(archive, "Products", "Applications")
const apps = existsSync(appsDir) ? readdirSync(appsDir).filter((f) => f.endsWith(".app")) : []
if (apps.length !== 1) fail(`expected one .app in ${appsDir}, found ${apps.length}`)
const app = path.join(appsDir, apps[0]!)

const scratch = mkdtempSync(path.join(tmpdir(), "ios-sign-"))
try {
  const profiles = readdirSync(profilesDir).filter((f) => f.endsWith(".mobileprovision")).map((f) => readProfile(path.join(profilesDir, f), scratch))
  const settings = JSON.parse(readFileSync(settingsFile, "utf8")) as { target: string; buildSettings: Record<string, string> }[]
  const entitlementsFor = new Map<string, string | undefined>()
  for (const { buildSettings: s } of settings) {
    if (!s.PRODUCT_BUNDLE_IDENTIFIER) continue
    const e = s.CODE_SIGN_ENTITLEMENTS
    entitlementsFor.set(s.PRODUCT_BUNDLE_IDENTIFIER, e ? path.resolve(s.PROJECT_DIR ?? s.SRCROOT ?? ".", e) : undefined)
  }

  const plugIns = path.join(app, "PlugIns")
  const bundles = [app, ...(existsSync(plugIns) ? readdirSync(plugIns).filter((f) => f.endsWith(".appex")).map((f) => path.join(plugIns, f)) : [])]
  const signArgs = ["sign", "--p12-file", p12, "--p12-password-file", p12Password, "--timestamp-url", "none"]
  for (const bundle of bundles) {
    const bundleId = String(readPlist(path.join(bundle, "Info.plist")).CFBundleIdentifier ?? "")
    const profile = profiles.find((p) => p.appId === `${p.team}.${bundleId}`)
    if (!profile) fail(`no App Store profile for ${bundleId} in ${profilesDir}`)
    if (!entitlementsFor.has(bundleId)) fail(`${bundleId} is not a target of the build settings`)
    copyFileSync(profile.file, path.join(bundle, "embedded.mobileprovision"))
    const entitlements = path.join(scratch, `${bundleId}.entitlements`)
    writePlist(entitlements, resolveEntitlements(entitlementsFor.get(bundleId), profile, bundleId))
    const scope = bundle === app ? "" : `${path.relative(app, bundle)}:`
    signArgs.push("-e", `${scope}${entitlements}`)
    console.log(`ios-sign: ${bundleId} <- profile "${profile.name}"`)
  }
  signArgs.push(app)
  run(rcodesign, signArgs, { quiet: true })

  for (const bundle of bundles) {
    const shown = spawnSync("codesign", ["-d", "--verbose=2", bundle], { encoding: "utf8" })
    const lines = `${shown.stdout}${shown.stderr}`.split("\n").filter((l) => /^(Identifier|Authority|TeamIdentifier)=/.test(l))
    console.log(`ios-sign: ${path.basename(bundle)}: ${lines.join(", ")}`)
    if (!lines.some((l) => l.startsWith("Authority=Apple Distribution"))) fail(`${bundle} is not signed for distribution`)
  }

  // The IPA: Payload/<app>, plus Symbols/ from the archive's dSYMs (what an Xcode export with uploadSymbols adds).
  const stage = path.join(scratch, "ipa")
  mkdirSync(path.join(stage, "Payload"), { recursive: true })
  run("ditto", [app, path.join(stage, "Payload", path.basename(app))])
  const dsyms = path.join(archive, "dSYMs")
  // `xcrun symbols` refuses a -symbolsPackageDir that does not exist yet.
  mkdirSync(path.join(stage, "Symbols"), { recursive: true })
  for (const d of existsSync(dsyms) ? readdirSync(dsyms).filter((f) => f.endsWith(".dSYM")) : []) {
    run("xcrun", ["symbols", "-noTextInSOD", "-noDaemon", "-arch", "all", "-symbolsPackageDir", path.join(stage, "Symbols"), path.join(dsyms, d)], { quiet: true })
  }
  mkdirSync(path.dirname(ipa), { recursive: true })
  rmSync(ipa, { force: true })
  const zip = spawnSync("zip", ["-qry", "-X", ipa, ...readdirSync(stage)], { cwd: stage, encoding: "utf8" })
  if (zip.status !== 0) fail(`zip failed: ${zip.stderr}`)
  console.log(`ios-sign: ${ipa}`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
