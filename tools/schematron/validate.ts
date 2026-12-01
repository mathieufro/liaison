// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test-only validator for Factur-X (CII D22B, EN 16931 profile) XML. No Java anywhere:
//
//   1. XSD: `xmllint --schema` (libxml2 CLI) against the pinned Factur-X 1.09.2 EN16931 XSD.
//   2. Schematron: three vendored, already-compiled schematron XSLTs run in-process by SaxonJS
//      (the `saxon-js` engine shipped with the exact-pinned `xslt3` devDependency):
//        - `cen-en16931`  CEN/EU EN16931 CII validation artefacts, release validation-1.3.17
//        - `fnfe-facturx` FNFE-MPE FACTUR-X_EN16931 (Factur-X 1.09.2), with its codedb beside it
//        - `fnfe-br-fr`   FNFE-MPE BR-FR-Flux2-Schematron-CII (France_RFE v1.4.0.04, fatal variant)
//      plus `liaison-profile`, a few named TS asserts for choices of this profile that no official
//      rule enforces (BAR note always B2B, BT-3 consistent with BT-25, no BT-7).
//      Each XSLT is precompiled to a relocatable SEF (SaxonJS's executable form) by
//      `compile-sef.ts`, committed gzipped under `sef/` with the source hashes it was built from:
//      compiling them takes seconds on a laptop but minutes on a shared CI runner, too long to redo
//      in every fresh checkout. A SEF whose XSLT hash or compiler version no longer matches is
//      refused. At run time SaxonJS gets the vendored XSLT's location as the base URI, so its
//      companions (the codedb) resolve next to it wherever the checkout lives.
//
// A document passes when the XSD validates AND no `svrl:failed-assert` has a flag other than
// `warning` (an absent flag counts as blocking). Never imported by product code.

import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { gunzipSync } from "node:zlib"

const HERE = dirname(fileURLToPath(import.meta.url))
export const RULES = join(HERE, "rules")
export const SEF_DIR = join(HERE, "sef")
export const SEF_MANIFEST = join(SEF_DIR, "manifest.json")

export const XSD_PATH = join(HERE, "xsd", "facturx-1.09.2-en16931", "Factur-X_EN16931.xsd")

export type SchematronName = "cen-en16931" | "fnfe-facturx" | "fnfe-br-fr" | "liaison-profile"

export type XsltSchematron = Exclude<SchematronName, "liaison-profile">

export const STYLESHEETS: Record<XsltSchematron, { dir: string; xslt: string }> = {
  "cen-en16931": {
    dir: "cen-en16931-cii-1.3.17",
    xslt: "EN16931-CII-validation.xslt",
  },
  "fnfe-facturx": {
    dir: "fnfe-france-rfe-1.4.0.04",
    // Reads `document('FACTUR-X_EN16931_codedb.xml')` relative to the stylesheet's base URI, which
    // is why the SEF runs with the vendored XSLT's location as its base (a missing codedb throws).
    xslt: "FACTUR-X_EN16931.xslt",
  },
  "fnfe-br-fr": {
    dir: "fnfe-france-rfe-1.4.0.04",
    xslt: "BR-FR-Flux2-Schematron-CII.xslt",
  },
}

export const SCHEMATRONS: SchematronName[] = [
  ...(Object.keys(STYLESHEETS) as XsltSchematron[]),
  "liaison-profile",
]

export interface FailedAssert {
  schematron: SchematronName
  id: string
  flag: string | null
  location: string
  text: string
}

export interface ValidationReport {
  xsd: { ok: boolean; errors: string[] }
  failedAsserts: FailedAssert[]
  /** failed-asserts whose flag is absent or not `warning`. */
  blocking: FailedAssert[]
  ok: boolean
}

const requireHere = createRequire(import.meta.url)

export function xslt3Cli(): string {
  return requireHere.resolve("xslt3/xslt3.js")
}

export function xslt3Version(): string {
  return (
    JSON.parse(readFileSync(join(dirname(xslt3Cli()), "package.json"), "utf8")) as {
      version: string
    }
  ).version
}

let saxon: any = null
function saxonJs(): any {
  if (saxon) return saxon
  // `saxon-js` is the engine `xslt3` depends on; resolve it from there so the pinned pair is used.
  const fromXslt3 = createRequire(xslt3Cli())
  saxon = fromXslt3("saxon-js")
  return saxon
}

/** What `sef/` was compiled from: the xslt3 version and each XSLT's sha256. */
export interface SefManifest {
  xslt3: string
  stylesheets: Partial<Record<XsltSchematron, string>>
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex")
}

export function sefFileFor(name: XsltSchematron): string {
  return join(SEF_DIR, `${name}.sef.json.gz`)
}

/** Why the committed SEF of `name` cannot be used, or null when it matches its sources. */
export function staleSefReason(name: XsltSchematron): string | null {
  const def = STYLESHEETS[name]
  let manifest: SefManifest
  try {
    manifest = JSON.parse(readFileSync(SEF_MANIFEST, "utf8")) as SefManifest
  } catch {
    return `${SEF_MANIFEST} is missing or unreadable`
  }
  if (manifest.xslt3 !== xslt3Version()) {
    return `compiled with xslt3 ${manifest.xslt3}, installed ${xslt3Version()}`
  }
  if (manifest.stylesheets[name] !== sha256File(join(RULES, def.dir, def.xslt))) {
    return `${def.xslt} changed since its SEF was compiled`
  }
  return null
}

interface LoadedSef {
  internal: any
  baseUri: string
}

const loadedSef = new Map<XsltSchematron, LoadedSef>()

function loadSef(name: XsltSchematron): LoadedSef {
  const cached = loadedSef.get(name)
  if (cached) return cached
  const stale = staleSefReason(name)
  if (stale) {
    throw new Error(
      `Precompiled SEF for ${name} is stale (${stale}): run \`bun tools/schematron/compile-sef.ts\` and commit tools/schematron/sef/.`,
    )
  }
  const def = STYLESHEETS[name]
  const loaded: LoadedSef = {
    internal: JSON.parse(gunzipSync(readFileSync(sefFileFor(name))).toString("utf8")),
    baseUri: pathToFileURL(join(RULES, def.dir, def.xslt)).href,
  }
  loadedSef.set(name, loaded)
  return loaded
}

/**
 * Rules the official schematrons cannot enforce because they are choices of this profile, not of
 * the standard: the BAR note is optional in XP Z12-012 (it only drives BR-FR-11/21), and a credit
 * note typed 380 is a valid invoice to every official rule. Each is a named assert, like theirs.
 */
export function profileAsserts(xml: string): FailedAssert[] {
  const out: FailedAssert[] = []
  const fail = (id: string, text: string) =>
    out.push({
      schematron: "liaison-profile",
      id,
      flag: "fatal",
      location: "/rsm:CrossIndustryInvoice",
      text,
    })
  const bar = [
    ...xml.matchAll(
      /<ram:IncludedNote>\s*<ram:Content>([^<]*)<\/ram:Content>\s*<ram:SubjectCode>BAR<\/ram:SubjectCode>/g,
    ),
  ]
  if (bar.length !== 1 || (bar[0]?.[1] ?? "").trim() !== "B2B") {
    fail("LX-BAR-01", "Exactly one BAR note with the value B2B must be present.")
  }
  const typeCode =
    /<rsm:ExchangedDocument>[\s\S]*?<ram:TypeCode>\s*(\d+)\s*<\/ram:TypeCode>/.exec(xml)?.[1] ?? ""
  if (typeCode !== "380" && typeCode !== "381")
    fail("LX-BT3-01", `BT-3 must be 380 or 381, got ${typeCode || "none"}.`)
  const referencesInvoice = /<ram:InvoiceReferencedDocument>/.test(xml)
  if (referencesInvoice !== (typeCode === "381")) {
    fail(
      "LX-BT3-02",
      "A document referencing a prior invoice (BT-25) must be a credit note (381), and a credit note must reference one.",
    )
  }
  if (/<ram:TaxPointDate>/.test(xml))
    fail("LX-BT7-01", "BT-7 (tax point date) is never emitted (BR-CO-03 with BT-8).")
  return out
}

/** Run one schematron and return every failed-assert it reports. */
export function runSchematron(name: SchematronName, xml: string): FailedAssert[] {
  if (name === "liaison-profile") return profileAsserts(xml)
  const sef = loadSef(name)
  const out = saxonJs().transform(
    {
      stylesheetInternal: sef.internal,
      stylesheetBaseURI: sef.baseUri,
      sourceText: xml,
      destination: "serialized",
    },
    "sync",
  ) as { principalResult: string }
  return parseFailedAsserts(name, out.principalResult)
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
  return m ? decodeEntities(m[1] ?? "") : null
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
}

export function parseFailedAsserts(name: SchematronName, svrl: string): FailedAssert[] {
  const out: FailedAssert[] = []
  const re = /<svrl:failed-assert\b([^>]*)>([\s\S]*?)<\/svrl:failed-assert>/g
  for (let m = re.exec(svrl); m; m = re.exec(svrl)) {
    const tag = ` ${m[1] ?? ""}`
    const textMatch = /<svrl:text>([\s\S]*?)<\/svrl:text>/.exec(m[2] ?? "")
    out.push({
      schematron: name,
      id: attr(tag, "id") ?? "",
      flag: attr(tag, "flag"),
      location: attr(tag, "location") ?? "",
      text: decodeEntities((textMatch?.[1] ?? "").replace(/\s+/g, " ").trim()),
    })
  }
  return out
}

/** XSD validation through the libxml2 CLI. */
export function validateXsd(xml: string): { ok: boolean; errors: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "facturx-xsd-"))
  try {
    const file = join(dir, "factur-x.xml")
    writeFileSync(file, xml)
    const run = spawnSync("xmllint", ["--noout", "--schema", XSD_PATH, file], { encoding: "utf8" })
    if (run.error) throw new Error(`xmllint unavailable: ${run.error.message}`)
    const errors = (run.stderr ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.endsWith(" validates"))
    return { ok: run.status === 0, errors }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function isBlocking(a: FailedAssert): boolean {
  return a.flag !== "warning"
}

/** Full chain: XSD then the three schematrons. */
export function validateFacturxXml(xml: string): ValidationReport {
  const xsd = validateXsd(xml)
  const failedAsserts = SCHEMATRONS.flatMap((n) => runSchematron(n, xml))
  const blocking = failedAsserts.filter(isBlocking)
  return { xsd, failedAsserts, blocking, ok: xsd.ok && blocking.length === 0 }
}
