// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Recompiles the vendored schematron XSLTs to the SEFs `validate.ts` runs, into `sef/`:
//
//   bun tools/schematron/compile-sef.ts
//
// Run it after replacing a file under `rules/` or bumping the `xslt3` devDependency; the validator
// refuses a SEF whose source hash or compiler version no longer matches (see `sef/manifest.json`).
// Compiling the three stylesheets takes seconds on a laptop but minutes on a shared CI runner, which
// is why the result is committed instead of being rebuilt in every fresh checkout.
//
// The SEFs are relocatable (`-relocate:on`): at run time the validator hands SaxonJS the vendored
// XSLT's own location as the base URI, so `document('FACTUR-X_EN16931_codedb.xml')` resolves next
// to it wherever the checkout lives. The compile runs from a fixed scratch copy of `rules/` so the
// one absolute path SaxonJS records anyway names that scratch copy, not the machine it ran on.

import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import {
  RULES,
  SEF_DIR,
  SEF_MANIFEST,
  type SefManifest,
  STYLESHEETS,
  sefFileFor,
  sha256File,
  type XsltSchematron,
  xslt3Cli,
  xslt3Version,
} from "./validate"

const SCRATCH = "/tmp/liaison-schematron-sef"

function compile(name: XsltSchematron, out: string): Promise<void> {
  const def = STYLESHEETS[name]
  const src = join(SCRATCH, "rules", def.dir, def.xslt)
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [xslt3Cli(), `-xsl:${src}`, `-export:${out}`, "-nogo", "-relocate:on"],
      { stdio: ["ignore", "ignore", "pipe"] },
    )
    let stderr = ""
    child.stderr.on("data", (d) => {
      stderr += String(d)
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0 && existsSync(out)) resolve()
      else reject(new Error(`SEF compilation failed for ${name} (exit ${code}): ${stderr}`))
    })
  })
}

async function main(): Promise<void> {
  rmSync(SCRATCH, { recursive: true, force: true })
  mkdirSync(SCRATCH, { recursive: true })
  try {
    cpSync(RULES, join(SCRATCH, "rules"), { recursive: true })
    const names = Object.keys(STYLESHEETS) as XsltSchematron[]
    const started = Date.now()
    await Promise.all(names.map((n) => compile(n, join(SCRATCH, `${n}.sef.json`))))
    mkdirSync(SEF_DIR, { recursive: true })
    const manifest: SefManifest = { xslt3: xslt3Version(), stylesheets: {} }
    for (const n of names) {
      const def = STYLESHEETS[n]
      const json = readFileSync(join(SCRATCH, `${n}.sef.json`))
      writeFileSync(sefFileFor(n), gzipSync(json, { level: 9 }))
      manifest.stylesheets[n] = sha256File(join(RULES, def.dir, def.xslt))
    }
    writeFileSync(SEF_MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(`compiled ${names.join(", ")} in ${Date.now() - started} ms into ${SEF_DIR}`)
  } finally {
    rmSync(SCRATCH, { recursive: true, force: true })
  }
}

await main()
