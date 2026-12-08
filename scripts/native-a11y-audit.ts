#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Screen reader labels of the native apps (S20): every control a person can activate on a
 * walked screen must say what it is to VoiceOver and TalkBack. Reads the accessibility dumps the
 * walk harnesses already save next to each screenshot and lists every interactive element that
 * has no label.
 *
 *   bun scripts/native-a11y-audit.ts <dir> [<dir> ...] [--json <out.json>]
 *
 * Inputs, found recursively under each directory:
 * - iOS `*.ax.txt`: `XCUIApplication.debugDescription`, saved by `LiaisonUITests/WalkShotsUITests`.
 * - Android `*.xml`: `UiDevice.dumpWindowHierarchy`, saved by the androidTest `WalkShotsTest`
 *   (the same format as `adb shell uiautomator dump`).
 *
 * The rule, per platform, mirrors what the screen reader speaks:
 * - iOS: a Button, Link, text field, search field, text view, switch, toggle, slider, stepper,
 *   segmented control, picker wheel, menu item or tab needs a non-empty `label` (a text field or
 *   text view may use its placeholder, which VoiceOver reads when there is no label). A Cell is
 *   read from its children, so it needs a label of its own or one labelled descendant. A label that
 *   is an SF Symbol name (`square.and.arrow.up`) counts as missing: VoiceOver reads it letter by
 *   letter. The system keyboard is not the app's.
 * - Android: a node of the app's package that is clickable, long-clickable, checkable or an
 *   EditText needs `text`, `content-desc` or `hint`, its own or a descendant's (TalkBack merges a
 *   clickable node's children into one announcement, as Compose's merged semantics do).
 * Elements with an empty frame (off screen, collapsed) are skipped, and so is an add-on's web view
 * (the web app's page, held to the web's own accessibility checks).
 *
 * Exit 0 when every dump passes, 1 when a control is unlabelled, 2 on usage or when no dump was found.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"

export interface Unlabelled {
  /** Element type (iOS) or class (Android). */
  kind: string
  /** Accessibility identifier (iOS) or resource id (Android): how to find it in the code. */
  id: string
  /** Frame or bounds, as the dump writes it. */
  where: string
  /** Why it counts as unlabelled. */
  reason: "no label" | "symbol name"
}

export interface ScreenAudit {
  file: string
  platform: "ios" | "android"
  /** Interactive elements checked. */
  controls: number
  unlabelled: Unlabelled[]
}

const IOS_CONTROLS = new Set([
  "Button",
  "Link",
  "TextField",
  "SecureTextField",
  "SearchField",
  "TextView",
  "Switch",
  "Toggle",
  "Slider",
  "Stepper",
  "SegmentedControl",
  "PickerWheel",
  "MenuItem",
  "MenuButton",
  "PopUpButton",
  "Tab",
  "Cell",
])
const IOS_FIELDS = new Set(["TextField", "SecureTextField", "SearchField", "TextView"])

/** An SF Symbol name used as a label: lowercase dotted words, no space (`ellipsis.circle`, `xmark`). */
const SYMBOL_NAMES = new Set([
  "xmark",
  "ellipsis",
  "plus",
  "minus",
  "trash",
  "gear",
  "gearshape",
  "paperplane",
  "magnifyingglass",
  "checkmark",
  "mic",
  "camera",
  "paperclip",
  "pencil",
  "bell",
  "star",
  "heart",
  "flag",
  "tray",
  "folder",
  "doc",
  "link",
  "photo",
  "person",
  "phone",
  "video",
])
export function isSymbolName(label: string): boolean {
  if (/\s/.test(label)) return false
  if (SYMBOL_NAMES.has(label)) return true
  // Dotted lowercase segments, one of them a word (`arrow.up`, `1.circle`); never a version (`v2.0`).
  return (
    /^[a-z0-9]+(\.[a-z0-9]+)+$/.test(label) && label.split(".").some((w) => /^[a-z]{3,}$/.test(w))
  )
}

interface IosNode {
  depth: number
  kind: string
  id: string
  label: string
  placeholder: string
  /** Whether the element carries a value (a text view reads its text as its value). */
  hasValue: boolean
  frame: string
  empty: boolean
  children: IosNode[]
}

function quoted(line: string, key: string): string {
  // `label: 'It\'s here'`: values are single-quoted, inner quotes escaped.
  const m = line.match(new RegExp(`\\b${key}: '((?:[^'\\\\]|\\\\.)*)'`))
  return m ? (m[1] as string).replace(/\\'/g, "'") : ""
}

/** The element tree of an `XCUIApplication.debugDescription` (its "Element subtree:" part). */
export function parseIosDebugDescription(text: string): IosNode[] {
  const lines = text.split("\n")
  const start = lines.findIndex((l) => l.startsWith("Element subtree:"))
  if (start < 0) return []
  const roots: IosNode[] = []
  const stack: IosNode[] = []
  for (const raw of lines.slice(start + 1)) {
    if (!raw.trim()) continue
    // The subtree ends where the dump's next section starts ("Path to element:", "Query chain:").
    if (!/^\s/.test(raw)) break
    const body = raw.replace(/^\s*(→)?/, "")
    const depth = raw.length - raw.replace(/^\s*(→)?/, "").length
    const kind = (body.split(",")[0] ?? "").replace(/\s*\(.*\)$/, "").trim()
    const frame = body.match(/\{\{[^}]*\}, \{[^}]*\}\}/)?.[0] ?? ""
    const size = frame.match(/\{([-\d.]+), ([-\d.]+)\}\}$/)
    const empty = size ? Number(size[1]) <= 0 || Number(size[2]) <= 0 : false
    const node: IosNode = {
      depth,
      kind,
      id: quoted(body, "identifier"),
      label: quoted(body, "label"),
      placeholder: quoted(body, "placeholderValue"),
      hasValue: /\bvalue: \S/.test(body),
      frame,
      empty,
      children: [],
    }
    while (stack.length && (stack[stack.length - 1] as IosNode).depth >= depth) stack.pop()
    if (stack.length) (stack[stack.length - 1] as IosNode).children.push(node)
    else roots.push(node)
    stack.push(node)
  }
  return roots
}

/** A child VoiceOver can read: a label that is not a symbol name, or a field's placeholder. */
function hasLabelledDescendant(node: IosNode): boolean {
  return node.children.some(
    (c) =>
      (c.label.trim() !== "" && !isSymbolName(c.label.trim())) ||
      (IOS_FIELDS.has(c.kind) && c.placeholder.trim() !== "") ||
      hasLabelledDescendant(c),
  )
}

/** Read through their children: a row (Cell) and a segmented control (its segments are buttons). */
const IOS_CONTAINERS = new Set(["Cell", "SegmentedControl"])

export function auditIos(text: string, file = "<ios>"): ScreenAudit {
  const audit: ScreenAudit = { file, platform: "ios", controls: 0, unlabelled: [] }
  const visit = (node: IosNode, covered: boolean) => {
    // The system keyboard and its keys are not the app's controls.
    if (node.kind === "Keyboard") return
    // An add-on's web view: its page is the web app's, held to the web's own accessibility checks.
    if (node.kind === "WebView") return
    // A labelled control is one accessibility element: VoiceOver stops on it and reads its label,
    // never the parts inside it (a toolbar item's inner bar button, a toggle row's inner switch,
    // a button row's inner button), so those are not controls of their own.
    if (IOS_CONTROLS.has(node.kind) && !node.empty && !covered) {
      audit.controls++
      const label = node.label.trim()
      // A field without a label reads its placeholder; a text view reads its text.
      const said =
        label ||
        (IOS_FIELDS.has(node.kind) ? node.placeholder.trim() : "") ||
        (node.kind === "TextView" && node.hasValue ? "(its text)" : "")
      if (said && isSymbolName(said))
        audit.unlabelled.push({
          kind: node.kind,
          id: node.id,
          where: node.frame,
          reason: "symbol name",
        })
      else if (!said && !(IOS_CONTAINERS.has(node.kind) && hasLabelledDescendant(node))) {
        audit.unlabelled.push({
          kind: node.kind,
          id: node.id,
          where: node.frame,
          reason: "no label",
        })
      }
    }
    const element =
      IOS_CONTROLS.has(node.kind) && !IOS_CONTAINERS.has(node.kind) && node.label.trim() !== ""
    for (const c of node.children) visit(c, covered || element)
  }
  for (const r of parseIosDebugDescription(text)) visit(r, false)
  return audit
}

interface AndroidNode {
  attrs: Record<string, string>
  children: AndroidNode[]
}

/** The `<node>` tree of a UI Automator window dump. */
export function parseAndroidHierarchy(xml: string): AndroidNode[] {
  const roots: AndroidNode[] = []
  const stack: AndroidNode[] = []
  const tag = /<(\/?)node\b([^>]*?)(\/?)>/g
  for (let m = tag.exec(xml); m; m = tag.exec(xml)) {
    if (m[1]) {
      stack.pop()
      continue
    }
    const attrs: Record<string, string> = {}
    for (const a of (m[2] as string).matchAll(/([\w-]+)="([^"]*)"/g))
      attrs[a[1] as string] = decode(a[2] as string)
    const node: AndroidNode = { attrs, children: [] }
    if (stack.length) (stack[stack.length - 1] as AndroidNode).children.push(node)
    else roots.push(node)
    if (!m[3]) stack.push(node)
  }
  return roots
}

function decode(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#10;/g, "\n")
    .replace(/&amp;/g, "&")
}

function spoken(n: AndroidNode): boolean {
  return [n.attrs.text, n.attrs["content-desc"], n.attrs.hint].some((v) => (v ?? "").trim() !== "")
}

function spokenBelow(n: AndroidNode): boolean {
  return n.children.some((c) => spoken(c) || spokenBelow(c))
}

export function auditAndroid(
  xml: string,
  file = "<android>",
  appPackage = "sh.liaison.mobile",
): ScreenAudit {
  const audit: ScreenAudit = { file, platform: "android", controls: 0, unlabelled: [] }
  const visit = (n: AndroidNode) => {
    const a = n.attrs
    // An add-on's web view: its page is the web app's, held to the web's own accessibility checks.
    if ((a.class ?? "").endsWith("WebView")) return
    const interactive =
      a.clickable === "true" ||
      a["long-clickable"] === "true" ||
      a.checkable === "true" ||
      (a.class ?? "").endsWith("EditText")
    const bounds = a.bounds ?? ""
    const box = bounds.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/)
    const empty = box ? Number(box[3]) <= Number(box[1]) || Number(box[4]) <= Number(box[2]) : false
    if (interactive && !empty && a.package === appPackage) {
      audit.controls++
      if (!spoken(n) && !spokenBelow(n))
        audit.unlabelled.push({
          kind: a.class ?? "",
          id: a["resource-id"] ?? "",
          where: bounds,
          reason: "no label",
        })
    }
    for (const c of n.children) visit(c)
  }
  for (const r of parseAndroidHierarchy(xml)) visit(r)
  return audit
}

function dumps(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) out.push(...dumps(p))
    else if (name.endsWith(".ax.txt") || name.endsWith(".xml")) out.push(p)
  }
  return out.sort()
}

export function auditFile(file: string): ScreenAudit {
  const text = readFileSync(file, "utf8")
  return file.endsWith(".ax.txt") ? auditIos(text, file) : auditAndroid(text, file)
}

export function report(audits: ScreenAudit[]): string {
  const lines: string[] = []
  for (const a of audits) {
    lines.push(
      `${a.unlabelled.length ? "FAIL" : "ok  "} ${a.platform.padEnd(7)} ${String(a.controls).padStart(3)} controls  ${a.file}`,
    )
    for (const u of a.unlabelled)
      lines.push(`       ${u.reason}: ${u.kind} id=${u.id || "(none)"} ${u.where}`)
  }
  const bad = audits.reduce((n, a) => n + a.unlabelled.length, 0)
  const controls = audits.reduce((n, a) => n + a.controls, 0)
  lines.push(`${audits.length} screens, ${controls} controls, ${bad} unlabelled`)
  return lines.join("\n")
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const j = argv.indexOf("--json")
  const json = j >= 0 ? argv[j + 1] : undefined
  const dirs = argv.filter((_, i) => j < 0 || (i !== j && i !== j + 1))
  const files = dirs
    .filter((d) => existsSync(d))
    .flatMap((d) => (statSync(d).isDirectory() ? dumps(d) : [d]))
  if (!files.length) {
    console.error(
      "usage: bun scripts/native-a11y-audit.ts <dir> [<dir> ...] [--json <out.json>] (no *.ax.txt or *.xml dump found)",
    )
    process.exit(2)
  }
  const audits = files.map(auditFile)
  console.log(report(audits))
  if (json) writeFileSync(json, `${JSON.stringify(audits, null, 2)}\n`)
  process.exit(audits.some((a) => a.unlabelled.length) ? 1 : 0)
}
