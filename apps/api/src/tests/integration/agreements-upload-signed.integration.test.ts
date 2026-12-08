// SPDX-License-Identifier: FSL-1.1-ALv2
//
// An uploaded PDF of mixed page sizes, signed by a client on the public page and
// sealed, through the real path: the agreements app registered from its manifest,
// the person's upload, prepare and send, the client's page loading the document
// as the web page does (blocks first; an upload has no source, so its page list
// and page pictures), the code, the proof and the signature, then the seal. The
// page pictures keep each page's shape; the signed copy keeps each uploaded page
// at its own size and appends its signature pages in A4.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { PDFDocument } from "pdf-lib"
import { sql } from "~/db"
import { type UserContext, withRlsContext } from "~/db/rls"
import { schemaRef } from "~/db/schema-ref"
import { rebuildFilesSelectPolicy } from "~/infra/boot-phase10"
import type { EmailProvider } from "~/infra/email"
import { getSystemEmailProvider, setSystemEmailProvider } from "~/infra/email"
import { env } from "~/lib/env"
import { getObjectBytes } from "~/lib/storage/get-object-bytes"
import { handleFilesUploadUrl } from "~/modules/agent/tools/file-tools"
import { CatalogDerivationsTestAccess } from "~/modules/apps/catalog-derivations"
import { executeToolCore } from "~/modules/apps/execute-tool"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { forgetOrgApps, primeOrgApps } from "~/modules/apps/org-apps"
import { registerApps } from "~/modules/apps/runtime"
import { initSandboxPool, shutdownSandboxPool } from "~/modules/apps/sandbox/pool"
import { initWorkerPool, shutdownWorkerPool } from "~/modules/apps/sandbox/worker-pool"
import { registerTranslatorConsumer } from "~/modules/attention/translator"
import { drainOutbox } from "~/tests/helpers/outbox"
import { acquireTestLock, clearRedisPatterns, releaseTestLock } from "~/tests/route-test-setup"
import {
  CaptureProvider,
  createDoorWorld,
  type DoorWorld,
  dropDoorWorld,
} from "~/tests/security/portal-doors/fixture"
import { call, codeOf, tokenOf } from "../../../test-support/client-actions-kit"

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..", "..")
const SCOPES = ["agreements:agreements:read", "agreements:agreements:write"]
const mutableEnv = env as { LIAISON_TSA_URL?: string }
const kernel = (table: string) => sql(`${schemaRef("kernel")}.${table}`)
const app = (table: string) => sql(`${schemaRef("app_agreements")}.${table}`)

/** The uploaded pages, in points: a landscape A4 schedule, portrait A4 terms, an A6 annex. */
const PAGES = [
  { w: 842, h: 595, text: "Landscape schedule" },
  { w: 595, h: 842, text: "Portrait terms" },
  { w: 297, h: 420, text: "A6 annex" },
] as const

let w: DoorWorld
const capture = new CaptureProvider()
let previousMail: EmailProvider
let prevTsa: string | undefined
let prevForce: string | undefined

function descriptor(): Record<string, unknown> {
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, "bundled-apps", "agreements", "app.manifest.json"), "utf8"),
  ) as Record<string, unknown>
  return {
    ...manifest,
    trusted: false,
    _format: "manifest",
    _bundlePath: join(
      REPO_ROOT,
      "bundled-apps",
      "agreements",
      String(manifest.version),
      "bundle.js",
    ),
  }
}

type Out = { data?: Record<string, any>; error?: { code: string; message: string } }

function person(): UserContext {
  return {
    actorType: "user",
    userId: w.admin.userId,
    orgId: w.orgId,
    scopes: [...SCOPES, "kernel:files:read"],
    dimensionGrants: {},
  }
}

async function asPerson(tool: string, params: unknown): Promise<Out> {
  return (await executeToolCore({
    toolName: `agreements:${tool}`,
    orgId: w.orgId,
    actor: person(),
    params,
    origin: "human-ui",
  } as never)) as Out
}

/** A PDF with one page per entry, each at its own size, with one line of text. */
function mixedPdf(): Uint8Array {
  const objs: string[] = []
  const add = (body: string) => objs.push(body)
  const catalog = add("")
  const pages = add("")
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
  const kids: number[] = []
  for (const p of PAGES) {
    const stream = `BT /F1 12 Tf 30 ${p.h - 50} Td (${p.text}) Tj ET`
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    kids.push(
      add(
        `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${p.w} ${p.h}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    )
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`
  objs[pages - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`
  let out = "%PDF-1.7\n"
  const offsets: number[] = []
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"))
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = Buffer.byteLength(out, "latin1")
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, "latin1"))
}

async function upload(bytes: Uint8Array, filename: string): Promise<string> {
  const out = await withRlsContext(person(), (db) =>
    handleFilesUploadUrl(
      {
        filename,
        mimeType: "application/pdf",
        contentBase64: Buffer.from(bytes).toString("base64"),
      },
      { orgId: w.orgId, userId: w.admin.userId, db, actorType: "user" },
    ),
  )
  if (!("fileId" in out) || !out.fileId) throw new Error(`upload failed: ${JSON.stringify(out)}`)
  return out.fileId
}

async function mailTo(email: string, template: string, after: number) {
  for (let i = 0; i < 250; i++) {
    const m = capture.sent.find((x, n) => n >= after && x.to === email && x.template === template)
    if (m) return m
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`no ${template} mail to ${email}`)
}

beforeAll(async () => {
  await acquireTestLock()
  process.env.LIAISON_BUNDLED_APPS_FROM_SOURCE = "1"
  prevForce = process.env.RATE_LIMIT_FORCE_ENABLED
  process.env.RATE_LIMIT_FORCE_ENABLED = "true"
  prevTsa = mutableEnv.LIAISON_TSA_URL
  mutableEnv.LIAISON_TSA_URL = "https://tsa.example.test/"
  previousMail = getSystemEmailProvider()
  setSystemEmailProvider(capture)
  w = await createDoorWorld()
  await ensureAppsForOrg(w.orgId)
  await initSandboxPool()
  await initWorkerPool()
  const { failedApps } = await registerApps([descriptor() as never], w.orgId)
  expect(failedApps).toEqual([])
  await primeOrgApps(w.orgId, 0)
  registerTranslatorConsumer()
  await rebuildFilesSelectPolicy({ parents: CatalogDerivationsTestAccess.registryFileParents() })
}, 300_000)

afterAll(async () => {
  await rebuildFilesSelectPolicy()
  forgetOrgApps(w.orgId)
  await shutdownWorkerPool()
  await shutdownSandboxPool()
  setSystemEmailProvider(previousMail)
  mutableEnv.LIAISON_TSA_URL = prevTsa
  if (prevForce === undefined) delete process.env.RATE_LIMIT_FORCE_ENABLED
  else process.env.RATE_LIMIT_FORCE_ENABLED = prevForce
  await clearRedisPatterns(["ca:*"])
  if (w) {
    await sql`DELETE FROM ${kernel("attention_events")} WHERE org_id = ${w.orgId}`
    await sql`DELETE FROM ${kernel("files")} WHERE org_id = ${w.orgId}`
    await sql`DELETE FROM ${kernel("file_upload_sessions")} WHERE org_id = ${w.orgId}`
    await dropDoorWorld(w)
  }
  await releaseTestLock()
})

describe("an uploaded PDF of mixed page sizes, signed on the public page", () => {
  it("is shown as its pages, signed with the code, and sealed with A4 signature pages after its own", async () => {
    const created = await asPerson("agreement_create", {
      kind: "other",
      title: "Mixed pages",
      company_id: w.companyA,
      contact_id: w.clientA.contactId,
      language: "en",
      what_it_is: "A contract the client sent, filed as it is",
      file_id: await upload(mixedPdf(), "mixed-pages.pdf"),
    })
    expect(created.error).toBeUndefined()
    const agreementId = created.data?.agreement?.id as string

    const prepared = await asPerson("agreement_prepare", { id: agreementId })
    expect(prepared.error).toBeUndefined()
    const versionId = prepared.data?.version_id as string
    const sha256 = prepared.data?.sha256 as string
    expect(sha256).toMatch(/^[0-9a-f]{64}$/)

    // The page pictures are made at one reading width and keep each page's shape.
    const [version] = (await sql`
      SELECT source_kind, pages FROM ${app("agreement_versions")} WHERE id = ${versionId}`) as unknown as Array<{
      source_kind: string
      pages: Array<{ n: number; width: number; height: number }>
    }>
    expect(version?.source_kind).toBe("uploaded")
    expect(version?.pages).toHaveLength(PAGES.length)
    PAGES.forEach((src, i) => {
      const p = version?.pages.find((x) => x.n === i + 1)
      expect(Math.abs((p?.height ?? 0) - ((p?.width ?? 0) * src.h) / src.w)).toBeLessThanOrEqual(1)
    })

    const before = capture.sent.length
    const sent = await asPerson("agreement_send", {
      version_id: versionId,
      sha256,
      mode: "sign",
      expires_in_days: 7,
      signers: [{ contact_id: w.clientA.contactId }],
    })
    expect(sent.error).toBeUndefined()
    expect(sent.data?.status).toBe("ok")

    const token = tokenOf(await mailTo(w.clientA.email, "client-action.link", before))
    const h = { "x-bun-socket-ip": "198.51.100.91" }
    expect((await call("open", { t: token }, h)).status).toBe(200)
    // An upload has no source: blocks answer 404, and nothing is shown yet.
    expect((await call("document", { t: token, format: "blocks" }, h)).status).toBe(404)
    await clearRedisPatterns(["ca:code:gap:*"])
    const refused = await call("code", { t: token }, h)
    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "DOCUMENT_NOT_SHOWN",
    )
    // The page list shows it; the page draws each picture; the person reaches the end.
    const list = await call("document", { t: token, format: "pages" }, h)
    expect(list.status).toBe(200)
    const content = ((await list.json()) as { content: Array<{ n: number }> }).content
    expect(content.map((p) => p.n)).toEqual([1, 2, 3])
    for (const p of content)
      expect((await call("document", { t: token, format: "page", n: p.n }, h)).status).toBe(200)
    expect((await call("seen", { t: token }, h)).status).toBe(204)
    expect((await call("seen", { t: token, reached_end: true }, h)).status).toBe(204)

    await clearRedisPatterns(["ca:code:gap:*"])
    const codeAt = capture.sent.length
    expect((await call("code", { t: token }, h)).status).toBe(202)
    const code = codeOf(await mailTo(w.clientA.email, "client-action.code", codeAt))
    const verified = await call("verify", { t: token, code, name: w.clientA.name }, h)
    expect(verified.status).toBe(200)
    const { proof } = (await verified.json()) as { proof: string }
    const signed = await call(
      "decide",
      { t: token, proof, decision: "sign", typed_name: w.clientA.name },
      h,
    )
    expect(signed.status).toBe(200)

    await drainOutbox()

    const [pkg] = (await sql`
      SELECT f.storage_key FROM ${app("evidence_packages")} p
        JOIN ${kernel("files")} f ON f.id = p.signed_pdf_file_id
       WHERE p.org_id = ${w.orgId} AND p.version_id = ${versionId}`) as unknown as Array<{
      storage_key: string
    }>
    expect(pkg?.storage_key).toBeTruthy()
    const copy = await PDFDocument.load(
      (await getObjectBytes(pkg?.storage_key as string, { maxBytes: 16 * 1024 * 1024 })).bytes,
    )
    const sizes = copy.getPages().map((p) => p.getSize())
    expect(sizes.length).toBeGreaterThan(PAGES.length)
    PAGES.forEach((src, i) => {
      expect(Math.abs(sizes[i]!.width - src.w)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(sizes[i]!.height - src.h)).toBeLessThanOrEqual(0.5)
    })
    for (const s of sizes.slice(PAGES.length)) {
      expect(Math.abs(s.width - 595.28)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(s.height - 841.89)).toBeLessThanOrEqual(0.5)
    }
  }, 180_000)
})
