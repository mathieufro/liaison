// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The issue hand-over: a draft made from a billing source (a planned vs done card, a billing step,
// an advance, a retainer month) issues as ONE new numbered document that keeps the draft's key, its
// project and its service period, takes the rows that point at the draft (activity report, annexes,
// billing step, advance deduction), and deletes the draft, all in the commit that takes the number.
//
// The in-memory store gets the manifest's own constraints here (the unique keys and the `restrict`
// references to documents), so a hand-over that keeps the key on the draft, or deletes the draft
// before its rows moved, fails the issue as Postgres would.

import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { counterpartyIdentitySet } from "./einvoicing/identity-tools"
import { FR_LEGAL_MENTIONS } from "./einvoicing/test-fixtures"
import { issueTogether } from "./issue"
import { issueDateParts } from "./issue-date"
import {
  documentsConvertLocal,
  documentsUpdate,
  draftsCreate,
  draftsDiscard,
  draftsUpdate,
  invoiceIssue,
  type MutationsCtx,
  quoteIssue,
} from "./mutations"
import { getDraft } from "./mutations/db-helpers"
import { invoiceIssuePreflight, issueRunDraft } from "./mutations/invoice-issue"
import { draftAmount, issueFingerprint, restageForTerms } from "./mutations/issue-fingerprint"
import { DRAFT_DEPENDENTS, draftContentHash, handOverDraft } from "./mutations/issue-handover"
import { settingsIssuerProfileUpdate } from "./mutations/issuer-profiles"
import { buildIssueInputFromDraft, counterpartyFromRow } from "./mutations/lines"
import {
  documentsSendToCustomer,
  documentsSendToCustomerPreflight,
} from "./mutations/send-to-customer"
import { documentsGet, documentsSearch } from "./reads"
import { summarizeDocumentSend } from "./summarizers"
import { createMockDb, type MockDb } from "./test-db"
import { testTime } from "./test-time"
import { viesConfirms } from "./test-vies"
import { documentAttachmentAdd } from "./tools/document-attachment-add"

type Row = Record<string, unknown>

const MANIFEST = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "app.manifest.json"), "utf8"),
) as {
  schema: Record<string, { fields: Record<string, unknown>; constraints?: { unique?: unknown[] } }>
}

/**
 * The manifest's unique keys (those with no condition, or `<col> IS NOT NULL`) and its
 * `restrict` references to documents, enforced on the store's writes. The batch calls these
 * methods, and undoes everything when one throws, as the bridge's savepoint does.
 */
function enforceManifestConstraints(db: MockDb): void {
  const uniques: Array<{ table: string; columns: string[] }> = []
  const restricts: Array<{ table: string; column: string }> = []
  for (const [table, def] of Object.entries(MANIFEST.schema)) {
    for (const u of def.constraints?.unique ?? []) {
      if (Array.isArray(u)) uniques.push({ table, columns: u as string[] })
      else {
        const c = u as { columns: string[]; where?: string }
        if (!c.where || /^\w+ IS NOT NULL$/.test(c.where))
          uniques.push({ table, columns: c.columns })
      }
    }
    for (const [column, f] of Object.entries(def.fields)) {
      const ref = (f as { references?: { table: string; onDelete?: string } })?.references
      if (ref?.table === "documents" && ref.onDelete === "restrict")
        restricts.push({ table, column })
    }
  }
  const checkUnique = (table: string, row: Row, selfId: string) => {
    for (const u of uniques.filter((x) => x.table === table)) {
      if (u.columns.some((c) => row[c] === null || row[c] === undefined)) continue
      const clash = db
        .__all(table)
        .find((r) => r.id !== selfId && u.columns.every((c) => r[c] === row[c]))
      if (clash)
        throw new Error(
          `duplicate key value violates unique constraint on ${table}(${u.columns.join(", ")})`,
        )
    }
  }
  const insert = db.insert.bind(db)
  const update = db.update.bind(db)
  const updateMany = db.updateMany.bind(db)
  const del = db.delete.bind(db)
  db.insert = async (table, data) => {
    checkUnique(table, data, String(data.id ?? ""))
    return insert(table, data)
  }
  db.update = async (table, id, patch) => {
    const existing = db.__all(table).find((r) => r.id === id) ?? {}
    checkUnique(table, { ...existing, ...patch }, id)
    return update(table, id, patch)
  }
  db.updateMany = async (table, opts) => updateMany(table, opts)
  db.delete = async (table, id) => {
    if (table === "documents") {
      for (const r of restricts) {
        if (db.__all(r.table).some((row) => row[r.column] === id)) {
          throw new Error(
            `update or delete on table "documents" violates foreign key constraint on ${r.table}.${r.column}`,
          )
        }
      }
    }
    return del(table, id)
  }
}

const ISSUER = {
  ...FR_LEGAL_MENTIONS,
  id: "iss-1",
  legal_name: "Maison Studio SAS",
  country: "FR",
  vat_id: "FR12345678901",
  address: "1 rue Test, 75001 Paris",
  iban: null,
  swift_bic: null,
  bank_name: null,
  default_language: "fr",
  prefix_invoice: "F-{YYYY}-",
  prefix_quote: "D-{YYYY}-",
  prefix_proforma: "P-{YYYY}-",
  prefix_po: "BC-{YYYY}-",
  prefix_credit_note: "A-{YYYY}-",
  invoice_approval_threshold_minor: null,
  po_approval_threshold_minor: null,
  require_two_eyes: false,
  mail_account_id: "acct-mail-1",
}

const RECIPIENT = {
  counterparty_contact_id: "contact-1",
  counterparty_name: "Klangwerk GmbH",
  counterparty_address: "Rheinallee 4, 40545 Duesseldorf, Germany",
  counterparty_vat_id: "DE298765432",
  counterparty_email: "billing@klangwerk.example",
  counterparty_country: "DE",
}

const ITEMS = [
  {
    position: 1,
    description: "Data export, 3 d",
    quantity: "3",
    unit_price_minor: 93_000n,
    line_kind: "service",
    product_source: null,
    external_id: null,
  },
]

const PROJECT = "7a1d2c3e-0000-4000-8000-000000000001"
const RECONCILIATION = "7a1d2c3e-0000-4000-8000-0000000000aa"
const SOURCE = {
  billing_project_id: PROJECT,
  service_period_start: "2026-10-01",
  service_period_end: "2026-10-31",
  latest_issue_on: "2026-10-31",
  approved_by: "user-1",
}

interface Harness {
  ctx: MutationsCtx
  db: MockDb
  calls: Array<{ target: string; args: Row }>
  reserved: { value: boolean; documentRef: string | null }
}

function harness(): Harness {
  const db = createMockDb({ seed: { issuer_profiles: [ISSUER] } })
  enforceManifestConstraints(db)
  const calls: Harness["calls"] = []
  const reserved = { value: true, documentRef: null as string | null }
  let seq = 0
  const ctx: MutationsCtx = {
    fetch: viesConfirms,
    getUserId: async () => "user-1",
    approval: null,
    db,
    time: testTime(),
    pdf: {
      async render() {
        return {
          file_id: `pdf-${++seq}`,
          byte_size: 1024,
          page_count: 1,
          sha256: "0".repeat(64),
          parent_entity_id: crypto.randomUUID(),
        }
      },
    },
    messages: {
      async post() {
        return { message_id: `msg-${++seq}` }
      },
    },
    requestApproval: async () => ({ approval_id: `appr-${++seq}` }),
    decideApproval: async () => ({ status: "ok" }),
    executeTool: async (target: string, args: Row) => {
      calls.push({ target, args })
      if (target.startsWith("stripe:")) {
        return { status: "error" as const, error: { code: "tool_not_found", message: "absent" } }
      }
      if (target === "projects:reconcile_lines_read") {
        return {
          status: "completed" as const,
          result: {
            state: "drafted",
            revision: 2,
            document_ref: reserved.documentRef,
            claimsReserved: reserved.value,
          },
        }
      }
      return { status: "completed" as const, result: {} }
    },
    emit: async () => {},
  }
  return { ctx, db, calls, reserved }
}

async function draftWith(
  h: Harness,
  key: string | null,
  opts: { type?: "invoice" | "quote"; refs?: Row } = {},
): Promise<string> {
  const created = await draftsCreate(h.ctx, {
    type: opts.type ?? "invoice",
    issuer_profile_id: ISSUER.id,
    currency: "EUR",
    items: ITEMS,
    ...RECIPIENT,
  } as never)
  const id = created.draft_id
  await h.db.update("documents", id, {
    ...(key ? { external_ref: key } : {}),
    ...SOURCE,
    ...(opts.refs ? { external_refs: opts.refs } : {}),
  })
  if (key?.startsWith("reconcile:") || key?.startsWith("retainer:")) h.reserved.documentRef = key
  return id
}

const issuedDocs = (db: MockDb): Row[] => db.__all("documents").filter((d) => d.status !== "draft")
const docById = (db: MockDb, id: string): Row | undefined =>
  db.__all("documents").find((d) => d.id === id)
const marks = (h: Harness) => h.calls.filter((c) => c.target === "projects:reconcile_mark")
const sequenceTotal = (db: MockDb) => [...db.__sequences.values()].reduce((a, b) => a + b, 0)

async function seedDependents(h: Harness, draftId: string): Promise<Record<string, string>> {
  const report = await h.db.insert("activity_reports", {
    document_id: draftId,
    version: 1,
    content: {},
  })
  const annex = await h.db.insert("document_attachments", {
    document_id: draftId,
    file_id: "file-1",
    kind: "timesheet",
    partial: false,
  })
  const step = await h.db.insert("billing_steps", {
    billing_project_id: PROJECT,
    position: 1,
    kind: "milestone",
    label: "Beta",
    amount_minor: 1_600_000,
    currency: "EUR",
    document_id: draftId,
    state: "drafted",
  })
  const deduction = await h.db.insert("advance_deductions", {
    advance_document_id: "advance-doc",
    final_document_id: draftId,
    amount_minor: 100_000,
    tax_rate_bp: 2000,
    line_position: 2,
    state: "reserved",
  })
  return { report: report.id, annex: annex.id, step: step.id, deduction: deduction.id }
}

describe("issuing a draft hands its source over to the invoice", () => {
  test("a draft with a source key issues as one document that keeps the key, its project and its period, and the draft is gone", async () => {
    const h = harness()
    const key = `reconcile:${RECONCILIATION}:2`
    const draftId = await draftWith(h, key)
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res.status).toBe("completed")
    const docs = issuedDocs(h.db)
    expect(docs).toHaveLength(1)
    const doc = docs[0] as Row
    expect(doc.id).not.toBe(draftId)
    expect(doc.external_ref).toBe(key)
    expect(doc.billing_project_id).toBe(PROJECT)
    expect(doc.service_period_start).toBe("2026-10-01")
    expect(doc.service_period_end).toBe("2026-10-31")
    expect(doc.latest_issue_on).toBe("2026-10-31")
    expect(doc.approved_by).toBe("user-1")
    expect(docById(h.db, draftId)).toBeUndefined()
    // The claims flip: projects hears the issued document, by the reconciliation in the key.
    expect(marks(h).map((m) => m.args)).toEqual([
      {
        reconciliationId: RECONCILIATION,
        to: "billed",
        documentId: String(doc.id),
        documentNumber: String(doc.number),
      },
    ])
  })

  test("creating a draft takes no number and leaves the series unchanged", async () => {
    const h = harness()
    const before = sequenceTotal(h.db)
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:1`)
    expect(sequenceTotal(h.db)).toBe(before)
    expect(docById(h.db, draftId)?.number ?? null).toBeNull()
    expect(docById(h.db, draftId)?.number_int ?? null).toBeNull()
  })

  test("a discarded draft takes no number and the series stays gapless", async () => {
    const h = harness()
    const first = await draftWith(h, null)
    await invoiceIssue(h.ctx, { draft_id: first })
    const discarded = await draftWith(h, `reconcile:${RECONCILIATION}:1`)
    await draftsDiscard(h.ctx, { draft_id: discarded })
    const last = await draftWith(h, `milestone:${PROJECT}-step-1`)
    await invoiceIssue(h.ctx, { draft_id: last })
    const numbers = issuedDocs(h.db)
      .map((d) => Number(d.number_int))
      .sort((a, b) => a - b)
    expect(numbers).toEqual([1, 2])
    expect(issuedDocs(h.db).map((d) => String(d.number))).toContain("F-2026-0002")
  })

  test("a keyed draft that keeps its key on the draft fails the issue and uses no number", async () => {
    // What the hand-over's first write (the draft gives the key up) is for: without it the new
    // document's key collides with the draft's, the commit rolls back, and no number is used.
    const h = harness()
    const key = `milestone:${PROJECT}-step-2`
    const draftId = await draftWith(h, key)
    const draft = await getDraft(h.db, draftId)
    const issuer = h.db.__all("issuer_profiles")[0] as never
    const when = await issueDateParts(h.ctx, issuer)
    if (!when.ok || !draft) throw new Error("setup")
    const handed = handOverDraft(
      draft,
      buildIssueInputFromDraft(draft, issuer, counterpartyFromRow(draft, issuer), when),
    )
    const withoutClear = { ...handed, commit_before: [] }
    const { issueDocument } = await import("./issue")
    await expect(issueDocument(h.ctx, withoutClear)).rejects.toThrow(/unique/)
    expect(sequenceTotal(h.db)).toBe(0)
    expect(docById(h.db, draftId)?.external_ref).toBe(key)
    expect(issuedDocs(h.db)).toHaveLength(0)
  })

  test("a second draft for one billing step fails on its key", async () => {
    const h = harness()
    const key = `milestone:${PROJECT}-step-1`
    await draftWith(h, key)
    await expect(draftWith(h, key)).rejects.toThrow(/unique/)
    // Still one live document for the step once the first issues.
    expect(h.db.__all("documents").filter((d) => d.external_ref === key)).toHaveLength(1)
  })

  test("the same retainer month cannot be drafted twice", async () => {
    const h = harness()
    const key = "retainer:schedule-1:2026-10"
    const first = await draftWith(h, key, { refs: { reconciliation_id: RECONCILIATION } })
    await expect(draftWith(h, key)).rejects.toThrow(/unique/)
    // Issued, the month's key lives on the invoice, and a new draft for it still fails.
    await invoiceIssue(h.ctx, { draft_id: first })
    expect(issuedDocs(h.db)[0]?.external_ref).toBe(key)
    await expect(draftWith(h, key)).rejects.toThrow(/unique/)
  })

  test("the report and annexes keep their ids and follow the draft to the invoice", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:3`)
    const ids = await seedDependents(h, draftId)
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res.status).toBe("completed")
    const docId = String(issuedDocs(h.db)[0]?.id)
    const one = (table: string, id: string) => h.db.__all(table).find((r) => r.id === id)
    expect(one("activity_reports", ids.report as string)?.document_id).toBe(docId)
    expect(one("document_attachments", ids.annex as string)?.document_id).toBe(docId)
    expect(one("billing_steps", ids.step as string)?.document_id).toBe(docId)
    expect(one("advance_deductions", ids.deduction as string)?.final_document_id).toBe(docId)
  })

  test("deleting the draft before its rows moved fails the whole issue and uses no number", async () => {
    // The four tables reference documents with `restrict`: the re-points must come first.
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:3`)
    const ids = await seedDependents(h, draftId)
    const draft = await getDraft(h.db, draftId)
    const issuer = h.db.__all("issuer_profiles")[0] as never
    const when = await issueDateParts(h.ctx, issuer)
    if (!when.ok || !draft) throw new Error("setup")
    const handed = handOverDraft(
      draft,
      buildIssueInputFromDraft(draft, issuer, counterpartyFromRow(draft, issuer), when),
    )
    const ops = handed.commit_with ?? []
    const deleteFirst = {
      ...handed,
      commit_with: [...ops.filter((o) => "delete" in o), ...ops.filter((o) => !("delete" in o))],
    }
    const { issueDocument } = await import("./issue")
    await expect(issueDocument(h.ctx, deleteFirst)).rejects.toThrow(/foreign key/)
    expect(sequenceTotal(h.db)).toBe(0)
    expect(issuedDocs(h.db)).toHaveLength(0)
    expect(docById(h.db, draftId)).toBeDefined()
    expect(h.db.__all("activity_reports").find((r) => r.id === ids.report)?.document_id).toBe(
      draftId,
    )
  })

  test("a write of the issue commit that fails leaves the draft as it was and uses no number", async () => {
    const h = harness()
    const key = `reconcile:${RECONCILIATION}:4`
    const draftId = await draftWith(h, key)
    await seedDependents(h, draftId)
    const updateMany = h.db.updateMany.bind(h.db)
    h.db.updateMany = async (table, opts) => {
      if (table === "document_attachments") throw new Error("connection lost")
      return updateMany(table, opts)
    }
    await expect(invoiceIssue(h.ctx, { draft_id: draftId })).rejects.toThrow(/connection lost/)
    expect(sequenceTotal(h.db)).toBe(0)
    expect(issuedDocs(h.db)).toHaveLength(0)
    expect(docById(h.db, draftId)?.external_ref).toBe(key)
    expect(marks(h)).toHaveLength(0)
  })

  test("a plain draft issues exactly as before", async () => {
    const h = harness()
    const created = await draftsCreate(h.ctx, {
      type: "invoice",
      issuer_profile_id: ISSUER.id,
      currency: "EUR",
      items: ITEMS,
      ...RECIPIENT,
    } as never)
    const res = await invoiceIssue(h.ctx, { draft_id: created.draft_id })
    expect(res.status).toBe("completed")
    const doc = issuedDocs(h.db)[0] as Row
    // None of the source columns is written, and there is no key: the row is the one this path
    // always wrote.
    for (const k of [
      "external_ref",
      "billing_project_id",
      "invoice_role",
      "service_period_start",
      "service_period_end",
      "approved_by",
      "approved_at",
      "latest_issue_on",
    ]) {
      expect(Object.hasOwn(doc, k)).toBe(false)
    }
    expect(doc.number).toBe("F-2026-0001")
    expect(doc.counterparty_name).toBe("Klangwerk GmbH")
    expect(doc.grand_total_minor).toBe("279000")
    expect(docById(h.db, created.draft_id)).toBeUndefined()
    expect(marks(h)).toHaveLength(0)
  })
})

describe("a billing-keyed draft keeps its key, project and period, and its claims flip, whichever path issues it", () => {
  const key = `reconcile:${RECONCILIATION}:5`

  async function expectHandedOver(h: Harness, draftId: string, docId: string, keyed = true) {
    const doc = docById(h.db, docId) as Row
    if (keyed) expect(doc.external_ref).toBe(key)
    expect(doc.billing_project_id).toBe(PROJECT)
    expect(doc.service_period_start).toBe("2026-10-01")
    expect(doc.service_period_end).toBe("2026-10-31")
    expect(docById(h.db, draftId)).toBeUndefined()
    for (const { table, column } of DRAFT_DEPENDENTS) {
      expect(h.db.__all(table).filter((r) => r[column] === draftId)).toHaveLength(0)
    }
  }

  test("invoice_issue", async () => {
    const h = harness()
    const draftId = await draftWith(h, key)
    await seedDependents(h, draftId)
    const res = (await invoiceIssue(h.ctx, { draft_id: draftId })) as { document_id: string }
    await expectHandedOver(h, draftId, res.document_id)
    expect(marks(h)[0]?.args.documentId).toBe(res.document_id)
  })

  test("a month-end run's draft", async () => {
    const h = harness()
    const draftId = await draftWith(h, key)
    await seedDependents(h, draftId)
    const res = (await issueRunDraft(h.ctx, {
      draft_id: draftId,
      external_ref: key,
      lifecycle_log: [],
    })) as { document_id: string }
    await expectHandedOver(h, draftId, res.document_id)
    expect(marks(h)[0]?.args).toMatchObject({ to: "billed", documentId: res.document_id })
  })

  test("a quote draft, then the invoice converted from that quote", async () => {
    const h = harness()
    const quoteKey = `milestone:${PROJECT}-step-3`
    const draftId = await draftWith(h, quoteKey, { type: "quote" })
    await seedDependents(h, draftId)
    h.ctx.approval = {
      approvalRequestId: "appr-q",
      approvalDeciderId: "user-2",
      toolName: "invoicing:quote_issue",
    }
    const quote = (await quoteIssue(h.ctx, { draft_id: draftId })) as { document_id: string }
    expect(docById(h.db, quote.document_id)?.external_ref).toBe(quoteKey)
    await expectHandedOver(h, draftId, quote.document_id, false)
    h.ctx.approval = null
    const invoice = (await documentsConvertLocal(h.ctx, {
      source_document_id: quote.document_id,
    } as never)) as { status: string; document_id: string }
    expect(invoice.status).toBe("completed")
    const doc = docById(h.db, invoice.document_id) as Row
    expect(doc.billing_project_id).toBe(PROJECT)
    expect(doc.service_period_start).toBe("2026-10-01")
    // The quote keeps its own key: one live document per source.
    expect(Object.hasOwn(doc, "external_ref")).toBe(false)
  })

  test("several documents issued together", async () => {
    const h = harness()
    const draftId = await draftWith(h, key)
    await seedDependents(h, draftId)
    const draft = await getDraft(h.db, draftId)
    const other = await draftWith(h, "retainer:schedule-9:2026-10")
    const otherDraft = await getDraft(h.db, other)
    const issuer = h.db.__all("issuer_profiles")[0] as never
    const when = await issueDateParts(h.ctx, issuer)
    if (!when.ok || !draft || !otherDraft) throw new Error("setup")
    const input = (d: NonNullable<typeof draft>) =>
      handOverDraft(d, buildIssueInputFromDraft(d, issuer, counterpartyFromRow(d, issuer), when))
    const out = await issueTogether(h.ctx, [
      ["invoice", input(draft)],
      ["month", input(otherDraft)],
    ] as const)
    await expectHandedOver(h, draftId, out.invoice.document_id)
    expect(docById(h.db, out.month.document_id)?.external_ref).toBe("retainer:schedule-9:2026-10")
    expect(docById(h.db, other)).toBeUndefined()
  })
})

describe("a draft from a planned vs done card", () => {
  test("discarding a draft from planned vs done releases its month", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:6`)
    const ids = await seedDependents(h, draftId)
    await draftsDiscard(h.ctx, { draft_id: draftId })
    expect(docById(h.db, draftId)).toBeUndefined()
    expect(marks(h).map((m) => m.args)).toEqual([
      { reconciliationId: RECONCILIATION, to: "released" },
    ])
    // Its report and annexes go with it, its step is planned again, its deduction is freed.
    expect(h.db.__all("activity_reports")).toHaveLength(0)
    expect(h.db.__all("document_attachments")).toHaveLength(0)
    expect(h.db.__all("advance_deductions")).toHaveLength(0)
    const step = h.db.__all("billing_steps").find((r) => r.id === ids.step)
    expect(step?.document_id ?? null).toBeNull()
    expect(step?.state).toBe("planned")
  })

  test("discarding a plain draft tells projects nothing", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    await draftsDiscard(h.ctx, { draft_id: draftId })
    expect(marks(h)).toHaveLength(0)
  })

  test("a draft whose card changed is refused before any number or card", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:7`)
    h.reserved.value = false
    const pre = await invoiceIssuePreflight(h.ctx, { draft_id: draftId })
    expect(JSON.stringify(pre)).toContain("reconcile_changed")
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res).toMatchObject({ status: "error", error: { code: "reconcile_changed" } })
    // The refusal names the document by whom it bills, never by its id.
    const message = (res as { error: { message: string } }).error.message
    expect(message).toContain("The invoice draft for Klangwerk GmbH was not issued")
    expect(message).not.toContain(draftId)
    expect(sequenceTotal(h.db)).toBe(0)
    expect(docById(h.db, draftId)).toBeDefined()
  })

  test("a draft whose reconciliation was made again under another key is refused", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:7`)
    h.reserved.documentRef = `reconcile:${RECONCILIATION}:8`
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res).toMatchObject({ status: "error", error: { code: "reconcile_changed" } })
    expect(sequenceTotal(h.db)).toBe(0)
  })

  test("a mark that fails leaves the invoice issued for the sweep to settle", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:9`)
    const base = h.ctx.executeTool
    h.ctx.executeTool = async (target, args) => {
      if (target === "projects:reconcile_mark") throw new Error("projects unavailable")
      return base(target, args)
    }
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res.status).toBe("completed")
    expect(issuedDocs(h.db)[0]?.external_ref).toBe(`reconcile:${RECONCILIATION}:9`)
  })
})

describe("the company a draft was made for", () => {
  const CONTACT = "5c0a1b2c-0000-4000-8000-0000000000aa"
  /** The draft's contact, as the kernel's identifiers read answers it. */
  function contactIn(h: Harness, companyId: string | null): void {
    const base = h.ctx.executeTool
    h.ctx.executeTool = async (target, args) =>
      target === "kernel:contacts_identity"
        ? { status: "completed" as const, result: { contact: { id: CONTACT, companyId } } }
        : base(target, args)
  }

  test("an invoice issued from a draft stamped for a company keeps that company when its contact has none", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const company = "5c0a1b2c-0000-4000-8000-000000000001"
    await h.db.update("documents", draftId, {
      company_id: company,
      counterparty_contact_id: CONTACT,
    })
    contactIn(h, null)
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res.status).toBe("completed")
    expect(issuedDocs(h.db)[0]?.company_id).toBe(company)
  })

  test("an invoice made out to a contact of another company goes to the contact's company, never the stamped one", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const stamped = "5c0a1b2c-0000-4000-8000-000000000001"
    const contactsOwn = "5c0a1b2c-0000-4000-8000-000000000003"
    await h.db.update("documents", draftId, {
      company_id: stamped,
      counterparty_contact_id: CONTACT,
    })
    contactIn(h, contactsOwn)
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res.status).toBe("completed")
    expect(issuedDocs(h.db)[0]?.company_id).toBe(contactsOwn)
  })

  test("changing the draft's customer drops the company stamped for the old one", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    await h.db.update("documents", draftId, { company_id: "5c0a1b2c-0000-4000-8000-000000000002" })
    await draftsUpdate(h.ctx, {
      draft_id: draftId,
      patch: { counterparty_contact_id: "contact-2" },
    } as never)
    expect(docById(h.db, draftId)?.company_id ?? null).toBeNull()
  })
})

describe("a draft edited while its issue card waits", () => {
  test("an edit redraws the waiting card with the draft's new fingerprint, and a second identical one does not", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:5`)
    const { card, restaged } = withPendingCard(h, draftId)
    await draftsUpdate(h.ctx, {
      draft_id: draftId,
      patch: { counterparty_name: "Northwind Publishing", notes: "December fee" },
    } as never)
    const edited = await getDraft(h.db, draftId)
    expect(restaged).toHaveLength(1)
    expect(restaged[0]?.id).toBe(card.id)
    expect(restaged[0]?.fields).toEqual({ draft_hash: await shownAt(h, edited!) })
    expect(restaged[0]?.note).toBe("The invoice draft for Northwind Publishing was edited.")
    await draftsUpdate(h.ctx, {
      draft_id: draftId,
      patch: { notes: "December fee" },
    } as never)
    expect(restaged).toHaveLength(1)
  })

  /** The same call as the run of an approved card, with what its handler asks for again. */
  function approvedCard(h: Harness) {
    const asked: Row[] = []
    h.ctx.approval = {
      approvalRequestId: crypto.randomUUID(),
      approvalDeciderId: "finance",
      toolName: "invoicing:invoice_issue",
    }
    h.ctx.requestApproval = (async (input: Row) => {
      asked.push(input)
      return { approval_id: "asked-again" }
    }) as never
    return asked
  }

  for (const [what, shape] of [
    ["the draft's own content alone", "content"],
    ["no fingerprint at all", "none"],
  ] as const) {
    test(`an older card, with ${what}, issues nothing, even from a draft nobody touched, and is asked again as it is now`, async () => {
      const h = harness()
      const draftId = await draftWith(h, null)
      const shown = draftContentHash((await getDraft(h.db, draftId))!)
      // Changed behind the card in what it never held: the customer's payment terms.
      await h.db.update("documents", draftId, {
        external_refs: {
          ...((docById(h.db, draftId)?.external_refs as Row) ?? {}),
          tax_country: "FR",
        },
      })
      const asked = approvedCard(h)
      const res = await invoiceIssue(h.ctx, {
        draft_id: draftId,
        ...(shape === "content" ? { draft_hash: shown } : {}),
      })
      expect(res).toMatchObject({ status: "pending_approval", approval_id: "asked-again" })
      expect((res as { message?: string }).message).toContain(
        "The invoice draft for Klangwerk GmbH was not issued: this request was made before",
      )
      expect(sequenceTotal(h.db)).toBe(0)
      expect(issuedDocs(h.db)).toEqual([])
      expect(asked).toHaveLength(1)
      const payload = asked[0]?.current_payload as { draft_id: string; draft_hash: string }
      expect(payload.draft_id).toBe(draftId)
      expect(payload.draft_hash).toBe(await shownAt(h, (await getDraft(h.db, draftId))!))
      // The card asked again issues it.
      const ok = await invoiceIssue(h.ctx, payload)
      expect(ok.status).toBe("completed")
    })
  }

  test("asked again for a draft made from a project, the issue tool's own deciders decide it", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    await h.db.update("documents", draftId, { billing_project_id: crypto.randomUUID() })
    const asked = approvedCard(h)
    await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(asked[0]).toMatchObject({ expiry_hours: 720 })
    expect(asked[0]?.approve_scope).toBeUndefined()
  })

  test("an older card of a draft whose card waits redrawn asks nothing twice", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const asked = approvedCard(h)
    const { card, restaged } = withPendingCard(h, draftId)
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res).toMatchObject({ status: "pending_approval", approval_id: card.id })
    expect(asked).toEqual([])
    expect(restaged.map((r) => r.id)).toEqual([card.id])
    expect(sequenceTotal(h.db)).toBe(0)
  })
})

/** An issue card waiting on a draft, and what it was redrawn with. */
function withPendingCard(h: Harness, draftId: string) {
  const card = { id: crypto.randomUUID(), payload: { draft_id: draftId } as Row }
  const restaged: Array<{ id: string; fields: Row; note?: string }> = []
  h.ctx.approvals = {
    pendingFor: async () => [{ id: card.id, target_id: draftId, payload: card.payload }],
    withdraw: async () => ({ ok: true }),
    restagePayload: async (id: string, fields: Row, note?: string) => {
      restaged.push({ id, fields, note })
      card.payload = { ...card.payload, ...fields }
      return { ok: true, approval_id: id, payload_hash: "h", changed: true }
    },
  }
  return { card, restaged }
}

/** A draft's fingerprint at the amount its own columns issue it at. */
const shownAt = async (h: Harness, draft: NonNullable<Awaited<ReturnType<typeof getDraft>>>) =>
  issueFingerprint({ db: h.db } as never, draft, await draftAmount({ db: h.db } as never, draft))

describe("what an approver saw is what issues", () => {
  const issueAs = (h: Harness, draftId: string, hash: string) =>
    invoiceIssue(h.ctx, { draft_id: draftId, draft_hash: hash })
  const shown = async (h: Harness, draftId: string) => shownAt(h, (await getDraft(h.db, draftId))!)

  test("a tax country given while the card waits redraws it, and the old card issues nothing", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:5`)
    const before = await shown(h, draftId)
    const { restaged } = withPendingCard(h, draftId)
    await draftsUpdate(h.ctx, {
      draft_id: draftId,
      patch: { external_refs: { tax_country: "FR" } },
    } as never)
    expect(restaged).toHaveLength(1)
    const now = String((restaged[0]?.fields as Row | undefined)?.draft_hash)
    expect(now).not.toBe(before)
    // The amount the redrawn card shows is the one it would issue at, with French VAT now.
    expect(Number(now.split(":")[2])).toBeGreaterThan(Number(before.split(":")[2]))
    expect(await issueAs(h, draftId, before)).toMatchObject({ status: "error" })
    expect(sequenceTotal(h.db)).toBe(0)
  })

  test("the tax country and who the buyer is are part of it at the same amount", async () => {
    const h = harness()
    const draft = (await getDraft(h.db, await draftWith(h, null)))!
    const at = (external_refs: Row) =>
      issueFingerprint({ db: h.db } as never, { ...draft, external_refs } as never, 1)
    const seen = [
      await at({}),
      await at({ tax_country: "CH" }),
      await at({ tax_country: "US" }),
      await at({ buyer_is_consumer: true }),
    ]
    expect(new Set(seen).size).toBe(4)
    expect(await at({ note: "x" })).toBe(seen[0] as string)
  })

  test("an amount other than the card's is not issued, whatever moved it", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const hash = await shown(h, draftId)
    const [v, content, amount] = hash.split(":")
    const res = await issueAs(h, draftId, `${v}:${content}:${Number(amount) + 1}`)
    expect(res).toMatchObject({ status: "error", error: { code: "amount_changed" } })
    expect(sequenceTotal(h.db)).toBe(0)
    expect((await issueAs(h, draftId, hash)).status).toBe("completed")
  })

  test("payment terms recorded for the customer while the card waits redraw it, and the old card issues nothing", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:5`)
    await h.db.update("documents", draftId, { due_at: null })
    const contact = String((await getDraft(h.db, draftId))?.counterparty_contact_id)
    const before = await shown(h, draftId)
    const { restaged } = withPendingCard(h, draftId)
    const set = (days: number | null) =>
      counterpartyIdentitySet(
        h.ctx as never,
        {
          contact_id: contact,
          source: "manual",
          payment_terms_days: days,
        } as never,
      )
    expect((await set(60)) as unknown).toMatchObject({ status: "ok" })
    expect(restaged).toHaveLength(1)
    expect(restaged[0]?.fields).toEqual({ draft_hash: await shown(h, draftId) })
    expect(await shown(h, draftId)).not.toBe(before)
    expect(await issueAs(h, draftId, before)).toMatchObject({
      status: "error",
      error: { code: "draft_changed" },
    })
    // The same terms again, and a change that moves another customer's, redraw nothing.
    await set(60)
    expect(restaged).toHaveLength(1)
    const [identity] = h.db.__all("counterparty_identities").filter((r) => r.contact_id === contact)
    await h.db.update("counterparty_identities", String(identity?.id), { payment_terms_days: 75 })
    await restageForTerms(h.ctx as never, { contactId: crypto.randomUUID() })
    await restageForTerms(h.ctx as never, { issuerId: crypto.randomUUID() })
    expect(restaged).toHaveLength(1)
    expect(sequenceTotal(h.db)).toBe(0)
  })

  test("a draft with a due date of its own is not asked again when its customer's terms change", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:5`)
    await h.db.update("documents", draftId, { due_at: "2099-01-31" })
    const contact = String((await getDraft(h.db, draftId))?.counterparty_contact_id)
    const before = await shown(h, draftId)
    const { restaged } = withPendingCard(h, draftId)
    await counterpartyIdentitySet(
      h.ctx as never,
      {
        contact_id: contact,
        source: "manual",
        payment_terms_days: 60,
      } as never,
    )
    expect(restaged).toEqual([])
    expect(await shown(h, draftId)).toBe(before)
  })

  test("an issuer's default terms changed while the card waits redraw it", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:5`)
    await h.db.update("documents", draftId, { due_at: null })
    const draft = (await getDraft(h.db, draftId))!
    const before = await shown(h, draftId)
    const { restaged } = withPendingCard(h, draftId)
    await settingsIssuerProfileUpdate(h.ctx, {
      id: draft.issuer_profile_id,
      default_payment_terms_days: 14,
    })
    expect(restaged).toHaveLength(1)
    expect(await shown(h, draftId)).not.toBe(before)
  })

  test("a schedule's due days changed on the draft itself change what its card issues", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    await h.db.update("documents", draftId, { due_at: null, external_refs: { due_days: 30 } })
    const before = await shown(h, draftId)
    await h.db.update("documents", draftId, { external_refs: { due_days: 90 } })
    expect(await issueAs(h, draftId, before)).toMatchObject({
      status: "error",
      error: { code: "draft_changed" },
    })
  })
})

describe("an issue card carries the draft's fingerprint from the moment it is made", () => {
  async function pinned(h: Harness, draftId: string): Promise<string> {
    const pre = (await invoiceIssuePreflight(h.ctx, { draft_id: draftId })) as {
      ok?: boolean
      pinnedParams?: { draft_hash?: string }
    }
    expect(pre.ok).toBe(true)
    return pre.pinnedParams?.draft_hash as string
  }

  test("the preflight pins the fingerprint of the draft as the card shows it", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    expect(await pinned(h, draftId)).toBe(await shownAt(h, (await getDraft(h.db, draftId))!))
  })

  test("a card made before any edit does not issue a draft edited through documents_update", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const shown = await pinned(h, draftId)
    const edit = await documentsUpdate(h.ctx, { id: draftId, notes: "a note added later" } as never)
    expect((edit as { status?: string }).status).not.toBe("error")
    const res = await invoiceIssue(h.ctx, { draft_id: draftId, draft_hash: shown })
    expect(res).toMatchObject({ status: "error", error: { code: "draft_changed" } })
    expect(sequenceTotal(h.db)).toBe(0)
  })

  test("a draft changed by any other write (a sync) is refused the same way", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const shown = await pinned(h, draftId)
    await h.db.update("documents", draftId, { counterparty_shipping_name: "Warehouse 2" })
    const res = await invoiceIssue(h.ctx, { draft_id: draftId, draft_hash: shown })
    expect(res).toMatchObject({ status: "error", error: { code: "draft_changed" } })
    expect(sequenceTotal(h.db)).toBe(0)
  })

  test("the fingerprint changes with the tax treatment, the issuer, the type and the e-invoicing facts", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const draft = (await getDraft(h.db, draftId))!
    const base = draftContentHash(draft)
    for (const change of [
      { tax_treatment: "reverse_charge_eu" },
      { issuer_profile_id: crypto.randomUUID() },
      { type: "proforma" },
      { customer_kind: "consumer" },
      { operation_category: "services" },
      { incoterm: "EXW" },
    ]) {
      expect(draftContentHash({ ...draft, ...change } as never)).not.toBe(base)
    }
  })

  test("a card a handler parks carries the fingerprint too", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const parked: Array<Record<string, unknown>> = []
    h.ctx.requestApproval = (async (input: { current_payload?: Record<string, unknown> }) => {
      parked.push(input.current_payload ?? {})
      return { approval_id: crypto.randomUUID(), auto_approved: false }
    }) as never
    const { raiseIssueApproval } = await import("./mutations/billing-plan")
    await raiseIssueApproval(h.ctx, draftId, "the milestone", [])
    expect(parked).toEqual([
      { draft_id: draftId, draft_hash: await shownAt(h, (await getDraft(h.db, draftId))!) },
    ])
  })
})

describe("a draft that goes away while it is being issued", () => {
  test("a draft discarded between the checks and the commit issues nothing and uses no number", async () => {
    // Undo (or a discard from the invoicing list) commits while Issue is between its checks and
    // its commit: the card's claims are released, so the invoice must not exist either.
    const h = harness()
    const key = `reconcile:${RECONCILIATION}:11`
    const draftId = await draftWith(h, key)
    const batch = h.db.batch.bind(h.db)
    h.db.batch = async (spec) => {
      await h.db.delete("documents", draftId)
      return batch(spec)
    }
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    expect(res.status).toBe("error")
    expect((res as { error: { code: string; message: string } }).error.code).toBe("not_found")
    expect((res as { error: { message: string } }).error.message).toContain(draftId)
    expect(issuedDocs(h.db)).toHaveLength(0)
    expect(sequenceTotal(h.db)).toBe(0)
    expect(marks(h)).toHaveLength(0)
  })

  test("a month-end run's draft discarded before its commit issues nothing either", async () => {
    const h = harness()
    const draftId = await draftWith(h, null)
    const batch = h.db.batch.bind(h.db)
    h.db.batch = async (spec) => {
      await h.db.delete("documents", draftId)
      return batch(spec)
    }
    const res = await issueRunDraft(h.ctx, {
      draft_id: draftId,
      external_ref: "recurring:schedule-1:2026-10",
      lifecycle_log: [],
    })
    expect(res.status).toBe("error")
    expect(issuedDocs(h.db)).toHaveLength(0)
    expect(sequenceTotal(h.db)).toBe(0)
  })
})

describe("an annex once the invoice was sent", () => {
  test("an annex is filed on an issued invoice before it is sent, and refused once it was sent", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:12`)
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    if (res.status !== "completed") throw new Error(JSON.stringify(res))
    const annexCtx = {
      db: h.db,
      hasScope: async () => true,
      files: { attachToParent: async () => ({ id: crypto.randomUUID() }) },
    }
    const add = () =>
      documentAttachmentAdd(annexCtx as never, {
        documentId: res.document_id,
        fileId: crypto.randomUUID(),
        kind: "timesheet",
      })
    expect((await add()).status).toBe("completed")
    const sent = await documentsSendToCustomer(h.ctx as never, { document_id: res.document_id })
    expect(sent).toMatchObject({ status: "completed" })
    const refused = await add()
    expect(refused.status === "error" && refused.error.code).toBe("document_sent")
    expect(refused.status === "error" && refused.error.message).toContain(res.number)
    expect(h.db.__all("document_attachments")).toHaveLength(1)
  })
})

describe("the send's approval card", () => {
  test("the send approval lists every annex the mail carries, by file name and origin", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:13`)
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    if (res.status !== "completed") throw new Error(JSON.stringify(res))
    await h.db.insert("activity_reports", {
      document_id: res.document_id,
      version: 1,
      content: {},
    })
    const annexCtx = {
      db: h.db,
      hasScope: async () => true,
      files: {
        attachToParent: async () => ({ id: crypto.randomUUID(), filename: "hr-export.xlsx" }),
      },
    }
    const filed = await documentAttachmentAdd(annexCtx as never, {
      documentId: res.document_id,
      fileId: crypto.randomUUID(),
      kind: "timesheet",
      partial: true,
    })
    expect(filed.status).toBe("completed")
    const doc = await documentsGet(h.ctx as never, { id: res.document_id })
    const card = await summarizeDocumentSend({ document_id: res.document_id }, undefined, {
      context: doc,
    })
    const lines = card.lines ?? []
    expect(lines).toContainEqual(expect.stringContaining("hr-export.xlsx"))
    expect(lines.find((l) => l.includes("hr-export.xlsx"))).toContain("partial")
    expect(lines).toContainEqual(expect.stringContaining("activity report"))
    expect(lines.join("\n")).not.toContain("The PDF is attached;")
  })

  test("an annex filed after the send was proposed is never mailed unseen", async () => {
    const h = harness()
    const draftId = await draftWith(h, `reconcile:${RECONCILIATION}:14`)
    const res = await invoiceIssue(h.ctx, { draft_id: draftId })
    if (res.status !== "completed") throw new Error(JSON.stringify(res))
    const annexCtx = {
      db: h.db,
      hasScope: async () => true,
      files: { attachToParent: async () => ({ id: crypto.randomUUID() }) },
    }
    const add = (kind: string) =>
      documentAttachmentAdd(annexCtx as never, {
        documentId: res.document_id,
        fileId: crypto.randomUUID(),
        kind,
      })
    expect((await add("timesheet")).status).toBe("completed")
    // The send is proposed: its approval binds the annexes the card lists.
    const staged = await documentsSendToCustomerPreflight(h.ctx, { document_id: res.document_id })
    if (!("ok" in staged)) throw new Error(JSON.stringify(staged))
    const pinned = staged.pinnedParams ?? {}
    expect(typeof pinned.annex_set).toBe("string")
    // Another file is filed before the person approves.
    expect((await add("activity_report")).status).toBe("completed")
    const mails = () => h.calls.filter((c) => c.target === "mail:composeForApp")
    const refused = await documentsSendToCustomer(h.ctx as never, {
      document_id: res.document_id,
      ...pinned,
    })
    expect(refused.status === "error" && refused.error.code).toBe("card_changed")
    expect(mails()).toHaveLength(0)

    // Proposed again, the card lists both, and the send goes out with both.
    const again = await documentsSendToCustomerPreflight(h.ctx, { document_id: res.document_id })
    if (!("ok" in again)) throw new Error(JSON.stringify(again))
    expect(again.pinnedParams?.annex_set).not.toBe(pinned.annex_set)
    const sent = await documentsSendToCustomer(h.ctx as never, {
      document_id: res.document_id,
      ...(again.pinnedParams ?? {}),
    })
    expect(sent).toMatchObject({ status: "completed" })
    expect(mails()).toHaveLength(1)
    expect(mails()[0]?.args.attachments).toHaveLength(3)
  })
})

describe("a project's documents", () => {
  test("documents_search finds the invoices that bill one project", async () => {
    const h = harness()
    const billed = await draftWith(h, `reconcile:${RECONCILIATION}:10`)
    await invoiceIssue(h.ctx, { draft_id: billed })
    const plain = await draftsCreate(h.ctx, {
      type: "invoice",
      issuer_profile_id: ISSUER.id,
      currency: "EUR",
      items: ITEMS,
      ...RECIPIENT,
    } as never)
    await invoiceIssue(h.ctx, { draft_id: plain.draft_id })
    const found = await documentsSearch(h.ctx as never, { project_id: PROJECT, status: "issued" })
    expect(found.map((d) => d.number)).toEqual(["F-2026-0001"])
    expect(await documentsSearch(h.ctx as never, { project_id: "not-a-uuid" })).toEqual([])
  })
})
