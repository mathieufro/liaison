// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Builds the isolated-app frame runtime (src/app-frame/runtime.ts) into ONE
// classic script, dist/app-frame-runtime.js, which the desktop shell inlines
// under a nonce into the frame document (apps/desktop/src-tauri/src/app_frame.rs,
// read from the embedded web build), and which the server inlines into the same
// document for a browser tab (apps/api modules/apps/app-frame.ts, read from the
// bundled web build).
// One file because the frame's origin is opaque: it loads nothing by URL from
// anywhere, so the runtime carries its own Solid.
//
// `--native` writes into the mobile build (dist-native) instead, and adds the
// frame document itself, app-frame.html: the phone serves its page from local
// files, so the document is a file too, the runtime inlined under a nonce fixed
// at build time (derived from the runtime, so the build is reproducible) and the frame policy as a meta element (`appFrameDocument`,
// @liaison/shared).
//
// `--native-host <dir>` writes the native iOS and Android apps' add-on container assets
// (app-host.html, app-host.js, app-frame.html) into <dir>; each app's build runs it. The
// host page script carries the frame stylesheet: the web app's own CSS (src/index.css through
// Tailwind, as the web page hands its frames), compiled here so nothing is fetched at run time.
import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { appFrameDocument } from "@liaison/shared"
import tailwindcss from "@tailwindcss/vite"
import { build as viteBuild } from "vite"
import { nativeHostPageDocument } from "../src/app-frame/native-host-page"

export const APP_FRAME_RUNTIME_FILE = "app-frame-runtime.js"
/** The mobile frame document (web isolated-app.tsx `MOBILE_APP_FRAME_PATH`). */
export const APP_FRAME_DOCUMENT_FILE = "app-frame.html"

/** The frame runtime as one classic script's text (it carries its own Solid). */
export async function bundleAppFrameRuntime(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [path.join(import.meta.dir, "../src/app-frame/runtime.ts")],
    target: "browser",
    format: "iife",
    minify: true,
    conditions: ["browser"],
  })
  if (!result.success) {
    throw new Error(`app frame runtime build failed:\n${result.logs.join("\n")}`)
  }
  return result.outputs[0].text()
}

/**
 * The nonce of the file frame document. It is fixed in a file anyway (the same
 * for every load), so deriving it from the runtime it guards costs nothing and
 * keeps the build reproducible: two builds of one commit emit the same bytes.
 */
export function frameDocumentNonce(runtime: string): string {
  return createHash("sha256").update(`liaison-app-frame\0${runtime}`).digest("hex").slice(0, 36)
}

export async function buildAppFrameRuntime(
  outDir: string,
  options: { document?: boolean } = {},
): Promise<string> {
  const text = await bundleAppFrameRuntime()
  mkdirSync(outDir, { recursive: true })
  const file = path.join(outDir, APP_FRAME_RUNTIME_FILE)
  await Bun.write(file, text)
  if (options.document) {
    const document = path.join(outDir, APP_FRAME_DOCUMENT_FILE)
    await Bun.write(document, appFrameDocument(text, frameDocumentNonce(text)))
    return document
  }
  return file
}

export const NATIVE_HOST_PAGE_FILE = "app-host.html"
export const NATIVE_HOST_SCRIPT_FILE = "app-host.js"

/**
 * A compiled stylesheet as a frame takes it: without its font faces, whose files are the
 * page's and which the frame's policy (`font-src data:`) refuses, as the web leaves them out
 * (isolated-app.tsx `pageCss`); the text keeps the system font of the font stack.
 */
export function frameStylesheet(compiled: string): string {
  return compiled.replace(/@font-face\s*\{[^}]*\}/g, "").trim()
}

/** The web app's stylesheet (src/index.css through Tailwind, minified), for native frames. */
export async function compileFrameStylesheet(): Promise<string> {
  // From the file's URL: under vitest (Node) there is no `import.meta.dir`.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
  const result = await viteBuild({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [tailwindcss()],
    build: {
      write: false,
      cssMinify: true,
      rollupOptions: { input: path.join(root, "src/index.css") },
    },
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) =>
    "output" in r ? r.output : [],
  )
  const css = outputs.find((o) => o.type === "asset" && o.fileName.endsWith(".css"))
  if (css?.type !== "asset") throw new Error("the frame stylesheet build wrote no CSS")
  return frameStylesheet(String(css.source))
}

/** The host page's relay script as one classic script (native-host-main.ts), with [css] in it. */
export async function bundleNativeHostScript(css: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [path.join(import.meta.dir, "../src/app-frame/native-host-main.ts")],
    target: "browser",
    format: "iife",
    minify: true,
    conditions: ["browser"],
    define: { __LIAISON_FRAME_CSS__: JSON.stringify(css) },
  })
  if (!result.success) {
    throw new Error(`native host page build failed:\n${result.logs.join("\n")}`)
  }
  return result.outputs[0].text()
}

/**
 * The native apps' add-on container assets (iOS and Android copy them at build, never
 * committed): the host page (app-host.html + app-host.js, native-host-page.ts) and the
 * frame document it embeds (app-frame.html). Answers the files written.
 */
export async function buildNativeAppHost(outDir: string): Promise<string[]> {
  mkdirSync(outDir, { recursive: true })
  const frame = await buildAppFrameRuntime(outDir, { document: true })
  // The runtime alone is inlined in the document: the folder ships three files only.
  await Bun.file(path.join(outDir, APP_FRAME_RUNTIME_FILE)).delete()
  const script = path.join(outDir, NATIVE_HOST_SCRIPT_FILE)
  await Bun.write(script, await bundleNativeHostScript(await compileFrameStylesheet()))
  const page = path.join(outDir, NATIVE_HOST_PAGE_FILE)
  await Bun.write(page, nativeHostPageDocument(NATIVE_HOST_SCRIPT_FILE))
  return [page, script, frame]
}

if (import.meta.main) {
  const hostAt = process.argv.indexOf("--native-host")
  if (hostAt >= 0) {
    const out = process.argv[hostAt + 1]
    if (!out) throw new Error("--native-host <output directory>")
    for (const file of await buildNativeAppHost(path.resolve(out))) console.log(`built ${file}`)
    process.exit(0)
  }
  const native = process.argv.includes("--native")
  const file = await buildAppFrameRuntime(
    path.join(import.meta.dir, native ? "../dist-native" : "../dist"),
    { document: native },
  )
  console.log(`built ${file}`)
}
