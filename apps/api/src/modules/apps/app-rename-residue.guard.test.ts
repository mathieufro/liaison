// SPDX-License-Identifier: FSL-1.1-ALv2
//
// After an app-id rename, every line of the tree that still spells the old id in one of the
// forms an app id takes (a scope or tool prefix, a tool name, the app's schema, a route, a lane,
// a path under bundled-apps, a settings or i18n key) is a line someone decided to keep, with the
// reason: the old id is also the name of something else (the carrier backend, a connection, a
// carrier host, a file under the backend's tree), or the line records history (an alias test,
// a recording), or the line calls a test-only harness route still mounted under the old id.
// app-rename-residue.json lists each such line by file and text, or a whole tree
// by glob, with one reason from a fixed set. A line the list does not hold turns this red, so a
// missed rewrite cannot slip in; an entry no line matches any more turns it red too, so the list
// stays the list. RESIDUE_ROOT points the scan at another checkout (to show it red before the
// rename).
import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

interface ResidueList {
  from: string
  to: string
  globs: Array<{ glob: string; reason: string }>
  lines: Array<{ file: string; text: string; reason: string }>
}

const REASONS = new Set([
  "backend-id",
  "connection-name",
  "backend-host",
  "backend-path-import",
  "backend-env",
  "webhook-callback",
  "history-note",
  "alias-test",
  "free-text-fixture",
  "recorded-opaque",
  "test-harness-route",
])

/** The forms an app id takes in the tree, for the id `from`. */
export function appIdForms(from: string): RegExp {
  const id = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(
    [
      `app[_-]${id}`,
      `${id}__`,
      `/${id}/`,
      `["'\`]${id}["'\`:/]`,
      `\\b${id}:\\s*["'{]`,
      `\\.${id}\\.`,
      `bundled-${id}`,
      `bundled-apps/${id}`,
      `${id}-connection`,
      `apps\\.${id}\\.`,
      `guide:${id}`,
      `appSettings\\.${id}`,
      `capabilities\\.apps\\.${id}`,
    ].join("|"),
  )
}

const ROOTS = [
  "apps",
  "packages",
  "bundled-apps",
  "scripts",
  ".github",
  ".claude",
  "deploy",
  "knip.json",
]
const SKIP_DIRS = new Set([
  "node_modules",
  ".chaos",
  "dist",
  "target",
  "worktrees",
  ".git",
  "build",
  "coverage",
  ".turbo",
])
const BINARY =
  /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|pdf|zip|gz|tgz|mp3|mp4|wasm|jar|keystore|der|p12)$/i

/** Every text file under the scan roots, relative to `root`. */
function textFiles(root: string): string[] {
  const out: string[] = []
  const walk = (abs: string) => {
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(abs)
    } catch {
      return
    }
    if (st.isDirectory()) {
      for (const name of readdirSync(abs)) if (!SKIP_DIRS.has(name)) walk(join(abs, name))
      return
    }
    if (st.isFile() && !BINARY.test(abs)) out.push(relative(root, abs))
  }
  for (const r of ROOTS) walk(join(root, r))
  return out.sort()
}

/** A `**` / `*` glob over repo paths. */
function globRegex(glob: string): RegExp {
  const src = glob
    .split("**")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*"))
    .join(".*")
  return new RegExp(`^${src}$`)
}

export interface ResidueHit {
  file: string
  line: number
  text: string
}

/** The lines of `files` that spell the old id, and those the list does not account for. */
export function residue(
  files: ReadonlyArray<{ path: string; content: string }>,
  list: ResidueList,
): { hits: ResidueHit[]; unlisted: ResidueHit[]; unusedEntries: string[] } {
  const forms = appIdForms(list.from)
  const globs = list.globs.map((g) => globRegex(g.glob))
  const byFile = new Map<string, Set<string>>()
  for (const l of list.lines) {
    const set = byFile.get(l.file) ?? new Set<string>()
    set.add(l.text)
    byFile.set(l.file, set)
  }
  const used = new Set<string>()
  const hits: ResidueHit[] = []
  const unlisted: ResidueHit[] = []
  for (const f of files) {
    const lines = f.content.split("\n")
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i] ?? ""
      if (!forms.test(raw)) continue
      const hit = { file: f.path, line: i + 1, text: raw.trim() }
      hits.push(hit)
      if (globs.some((g) => g.test(f.path))) continue
      if (byFile.get(f.path)?.has(hit.text)) {
        used.add(`${f.path}\0${hit.text}`)
        continue
      }
      unlisted.push(hit)
    }
  }
  const unusedEntries = list.lines
    .filter((l) => !used.has(`${l.file}\0${l.text}`))
    .map((l) => `${l.file}: ${l.text}`)
  return { hits, unlisted, unusedEntries }
}

const LIST_PATH = join(import.meta.dir, "app-rename-residue.json")
const LIST = JSON.parse(readFileSync(LIST_PATH, "utf8")) as ResidueList
const REPO = process.env.RESIDUE_ROOT ?? join(import.meta.dir, "../../../../..")

describe("the residue rule", () => {
  const list: ResidueList = {
    from: "acme",
    to: "parcel",
    globs: [{ glob: "bundled-apps/parcel/src/backends/acme/**", reason: "backend-id" }],
    lines: [{ file: "x/kept.ts", text: 'const CONNECTION = "acme"', reason: "connection-name" }],
  }

  it("a planted old app name in a demo responder is unlisted", () => {
    const r = residue(
      [
        {
          path: "apps/api/src/modules/demo/acme/responder.ts",
          content: 'const APP_NAME = "acme"\n',
        },
      ],
      list,
    )
    expect(r.unlisted.map((h) => `${h.file}:${h.line}`)).toEqual([
      "apps/api/src/modules/demo/acme/responder.ts:1",
    ])
  })

  it("a planted old lane name is unlisted", () => {
    const r = residue(
      [{ path: "scripts/test-run.ts", content: 'const LANE = "bundled-acme"\n' }],
      list,
    )
    expect(r.unlisted).toHaveLength(1)
  })

  it("a listed line and a globbed tree pass, and an entry nothing matches is reported", () => {
    const r = residue(
      [
        { path: "x/kept.ts", content: '  const CONNECTION = "acme"\n' },
        {
          path: "bundled-apps/parcel/src/backends/acme/client.ts",
          content: 'fetch("https://api.acme.test/")\n',
        },
      ],
      list,
    )
    expect(r.unlisted).toEqual([])
    expect(r.unusedEntries).toEqual([])
    expect(residue([], list).unusedEntries).toEqual(['x/kept.ts: const CONNECTION = "acme"'])
  })

  it("names that only contain the id are not app-id forms", () => {
    const forms = appIdForms("acme")
    expect(forms.test("const acmeOrderId = 1")).toBe(false)
    expect(forms.test("acme_order_id")).toBe(false)
    expect(forms.test('import { x } from "./lib/acme-client"')).toBe(false)
    expect(forms.test('scope: "acme:shipments:read"')).toBe(true)
    expect(forms.test("acme__quote")).toBe(true)
  })
})

describe(`the ${LIST.from} -> ${LIST.to} residue`, () => {
  it("every reason is one of the fixed set", () => {
    const bad = [...LIST.globs, ...LIST.lines].filter((e) => !REASONS.has(e.reason))
    expect(bad).toEqual([])
  })

  it("every line spelling the old id in an app-id form is listed, and every entry still matches", () => {
    const files = textFiles(REPO).map((path) => ({
      path,
      content: readFileSync(join(REPO, path), "utf8"),
    }))
    const { unlisted, unusedEntries } = residue(files, LIST)
    expect(unlisted.map((h) => `${h.file}:${h.line}: ${h.text}`)).toEqual([])
    expect(unusedEntries).toEqual([])
  })
})
