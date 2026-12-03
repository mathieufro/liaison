// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The Help tab's copy of the user docs (`bun run scripts/docs/build-app-bundle.ts --out <dir>`).
 *
 * Renders the same pages as the site (./build.ts, renderDocs) and writes them in the format of
 * packages/shared/src/help-docs.ts: `index.json`, `pages/<url>.json`, `assets/`. apps/web's
 * help-docs Vite plugin runs it into `apps/web/public/help-docs/`, so every web, desktop and
 * phone build carries the docs of its own version and reads them offline.
 *
 * Lenient on purpose: a broken link or a missing page prints a warning and never fails the app
 * build (`bun run check:docs` is the gate that fails on them).
 */
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { LANDING, NAV, type NavSection } from "../../docs/nav"
import type { HelpDocsIndex, HelpDocsPage } from "../../packages/shared/src/help-docs"
import { decodeEntities, htmlToText, type RenderedPage, renderDocs } from "./build"
import { escapeAttr } from "./template"

const ORIGIN = "https://docs.invalid"

/**
 * Rewrites the site's page-relative links for the app: a page link to `/help/<url>#frag`, an
 * image to `/help-docs/assets/...`. Outside links and same-page anchors are left as they are.
 */
export function rewriteLinks(html: string, pageUrl: string): string {
  const base = new URL(`${ORIGIN}/docs/${pageUrl ? `${pageUrl}/` : ""}`)
  return html.replace(/\b(href|src)="([^"]*)"/g, (m, attr: string, raw: string) => {
    const value = decodeEntities(raw)
    if (value.startsWith("#")) return m
    let u: URL
    try {
      u = new URL(value, base)
    } catch {
      return m
    }
    if (u.origin !== ORIGIN || !u.pathname.startsWith("/docs/")) return m
    const rest = u.pathname.slice("/docs/".length)
    if (rest.startsWith("assets/")) return `${attr}="${escapeAttr(`/help-docs/${rest}`)}"`
    const url = rest.replace(/\/$/, "")
    return `${attr}="${escapeAttr(`/help${url ? `/${url}` : ""}${u.hash}`)}"`
  })
}

export function appBundle(
  rendered: RenderedPage[],
  sections: NavSection[],
): { index: HelpDocsIndex; pages: HelpDocsPage[] } {
  const byId = new Map(rendered.map((r) => [r.page.nav.id, r.page]))
  const landingPage = rendered[0]?.page
  const pages = rendered.map(({ page, html }): HelpDocsPage => {
    const body = rewriteLinks(html, page.nav.url)
    return {
      url: page.nav.url,
      title: page.title,
      description: page.description,
      // As on the site (template.ts): the landing page writes its own lede in its
      // hero, and a stub has none, so neither repeats the description above it.
      showLede: page.ownDescription && page !== landingPage && !page.stub,
      section: page.section?.title ?? "",
      html: body,
      headings: page.headings.filter((h) => h.depth === 2 || h.depth === 3),
    }
  })
  const landing = landingPage
  const index: HelpDocsIndex = {
    landing: { url: "", title: landing?.title ?? "Documentation" },
    sections: sections.map((s) => ({
      title: s.title,
      pages: s.pages.map((p) => ({ url: p.url, title: byId.get(p.id)?.title ?? p.id })),
    })),
    entries: pages.map((p, i) => ({
      url: p.url,
      title: p.title,
      section: p.section,
      description: p.description,
      headings: p.headings,
      text: htmlToText(rendered[i]?.html ?? ""),
    })),
  }
  return { index, pages }
}

export function writeAppBundle(docsDir: string, out: string): number {
  const { rendered } = renderDocs({
    docsDir,
    nav: { landing: LANDING, sections: NAV },
    allowMissing: true,
    warnBroken: true,
    trustRepoLinks: true,
  })
  const { index, pages } = appBundle(rendered, NAV)
  // Written beside `out`, then swapped in: builds of one checkout run at once (the nightly's
  // Playwright shards each build the web app), and a writer that emptied `out` in place broke
  // the other's build halfway (rmSync and mkdir racing on the same tree).
  const tmp = join(dirname(out), `.${basename(out)}.tmp-${process.pid}`)
  rmSync(tmp, { recursive: true, force: true })
  try {
    writeBundleTo(tmp, docsDir, { index, pages })
    swapIn(tmp, out)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return pages.length
}

function writeBundleTo(
  tmp: string,
  docsDir: string,
  { index, pages }: ReturnType<typeof appBundle>,
): void {
  mkdirSync(join(tmp, "pages"), { recursive: true })
  writeFileSync(join(tmp, "index.json"), JSON.stringify(index))
  for (const page of pages) {
    const file = join(tmp, "pages", `${page.url === "" ? "index" : page.url}.json`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(page))
  }
  if (existsSync(join(docsDir, "assets"))) {
    cpSync(join(docsDir, "assets"), join(tmp, "assets"), { recursive: true })
  }
}

/**
 * Puts the directory `tmp` at `out`: the old copy is moved aside first (a rename, not a delete
 * in place), then removed. A concurrent writer of the same content that got there first wins:
 * its copy stays and ours is dropped.
 */
export function swapIn(tmp: string, out: string): void {
  const old = join(dirname(out), `.${basename(out)}.old-${process.pid}`)
  try {
    renameSync(out, old)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
  }
  try {
    renameSync(tmp, out)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== "ENOTEMPTY" && code !== "EEXIST") throw e
    rmSync(tmp, { recursive: true, force: true })
  }
  rmSync(old, { recursive: true, force: true })
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const outAt = args.indexOf("--out")
  const repoRoot = join(import.meta.dir, "../..")
  const out =
    outAt !== -1 && args[outAt + 1]
      ? resolve(args[outAt + 1] as string)
      : join(repoRoot, "apps/web/public/help-docs")
  try {
    const n = writeAppBundle(join(repoRoot, "docs"), out)
    console.log(`help docs: ${n} pages written to ${out}`)
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  }
}
