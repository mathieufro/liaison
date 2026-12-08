// SPDX-License-Identifier: FSL-1.1-ALv2
// documents_download_pdf / documents_preview_pdf with no PDF to give: the answer says why and what
// renders it, never a row of nulls with no reason.
import { describe, expect, test } from "bun:test"
import { documentsDownloadPdf, documentsPreviewPdf, type ReadsCtx } from "./reads"
import { createMockDb } from "./test-db"

async function withDoc(row: Record<string, unknown>) {
  const db = createMockDb()
  const doc = (await db.insert("documents", row)) as { id: string }
  return { reads: { db } as unknown as ReadsCtx, id: doc.id }
}

const issued = { type: "invoice", status: "issued", number: "F-2026-0042" }

describe("a document with no rendered PDF says why", () => {
  test("an issued invoice whose PDF never rendered names the tool that renders it", async () => {
    const { reads, id } = await withDoc({ ...issued, pdf_status: null, pdf_file_id: null })
    for (const ref of [
      await documentsDownloadPdf(reads, { id }),
      await documentsPreviewPdf(reads, { id }),
    ]) {
      expect(ref.file_id).toBeNull()
      expect(ref.url).toBeNull()
      expect(ref.missing?.code).toBe("pdf_not_rendered")
      expect(ref.missing?.message).toContain("F-2026-0042")
      expect(ref.missing?.next).toContain("documents_retry_pdf")
      expect(ref.missing?.next).toContain("documents_send_to_customer")
    }
  })

  test("a failed render says it failed and how to retry", async () => {
    const { reads, id } = await withDoc({ ...issued, pdf_status: "failed", pdf_file_id: null })
    const ref = await documentsDownloadPdf(reads, { id })
    expect(ref.missing?.code).toBe("pdf_render_failed")
    expect(ref.missing?.next).toContain("documents_retry_pdf")
  })

  test("a render in progress says so", async () => {
    const { reads, id } = await withDoc({ ...issued, pdf_status: "pending", pdf_file_id: null })
    const ref = await documentsDownloadPdf(reads, { id })
    expect(ref.missing?.code).toBe("pdf_render_pending")
    expect(ref.missing?.next).toContain("documents_retry_pdf")
  })

  test("an imported document missing its original points to the backfill, never a render", async () => {
    const { reads, id } = await withDoc({
      ...issued,
      pdf_status: null,
      pdf_file_id: null,
      external_refs: { import_source: "csv" },
    })
    const ref = await documentsDownloadPdf(reads, { id })
    expect(ref.missing?.code).toBe("imported_original_missing")
    expect(ref.missing?.next).toContain("einvoicing_backfill_legacy_originals")
    expect(ref.missing?.next).not.toContain("documents_retry_pdf")
  })

  test("an unknown document says it was not found", async () => {
    const db = createMockDb()
    const ref = await documentsDownloadPdf({ db } as unknown as ReadsCtx, {
      id: "F-2099-9999",
    })
    expect(ref.missing?.code).toBe("not_found")
    expect(ref.missing?.next).toContain("documents_search")
  })

  test("a document with its PDF carries no missing reason", async () => {
    const { reads, id } = await withDoc({ ...issued, pdf_status: "ready", pdf_file_id: "file-9" })
    const ref = await documentsDownloadPdf(reads, { id })
    expect(ref.file_id).toBe("file-9")
    expect(ref.missing).toBeUndefined()
  })
})
