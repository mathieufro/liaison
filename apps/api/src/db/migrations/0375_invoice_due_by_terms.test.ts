// SPDX-License-Identifier: FSL-1.1-ALv2
//
// 0375 gives an owed invoice issued with no due date the date its payment terms give: the
// schedule's days, else the customer's, else the issuer's, else 30, from the issue date. An
// invoice without a legal original takes it as `due_at`; one whose legal original is fixed keeps
// `due_at` empty and gets `external_refs.payment_due_by`. Paid, cancelled, imported, credit notes
// and invoices that already have a due date are left alone. The live tables come from the app
// manifests, so the file is replayed against SCRATCH copies in their own schema: the statements
// are the file's own, only the schema name is swapped (0348's recipe).
//
// Note on 0375's header (applied, so never edited): `LEGAL_ORIGINAL_LOCKED_FIELDS` is now
// `ISSUED_LEGAL_FIELDS` (documents-update.ts), and the app now locks the legal fields, the due
// date among them, on every issued invoice whether or not its legal original exists yet. The
// `due_at` this migration wrote once, on issued invoices with no legal original, stays; a person
// can no longer change it in place: a later fix goes through a credit note and a new invoice.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import postgres from "postgres"

const FILE = new URL("./0375_invoice_due_by_terms.sql", import.meta.url).pathname
const INV = "mig0375_invoicing"

const ORG = "00000000-0000-4000-8000-0000000000a1"
const ISSUER = "00000000-0000-4000-8000-0000000000e1"
const ISSUER_NO_TERMS = "00000000-0000-4000-8000-0000000000e2"
const CONTACT_TERMS = "00000000-0000-4000-8000-0000000000b1"
const CONTACT_PLAIN = "00000000-0000-4000-8000-0000000000b2"
const LEGAL = "00000000-0000-4000-8000-0000000000f1"

const DOC = {
  issuer: "00000000-0000-4000-8000-0000000000d1",
  customer: "00000000-0000-4000-8000-0000000000d2",
  schedule: "00000000-0000-4000-8000-0000000000d3",
  fallback: "00000000-0000-4000-8000-0000000000d4",
  locked: "00000000-0000-4000-8000-0000000000d5",
  partial: "00000000-0000-4000-8000-0000000000d6",
  hasDue: "00000000-0000-4000-8000-0000000000d7",
  paid: "00000000-0000-4000-8000-0000000000d8",
  cancelled: "00000000-0000-4000-8000-0000000000d9",
  imported: "00000000-0000-4000-8000-0000000000da",
  credit: "00000000-0000-4000-8000-0000000000db",
  draft: "00000000-0000-4000-8000-0000000000dc",
} as const

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}

const sql = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })

async function applyMigration(): Promise<void> {
  const text = readFileSync(FILE, "utf8").replaceAll("app_invoicing", INV)
  for (const statement of text.split("--> statement-breakpoint")) {
    if (statement.trim() !== "") await sql.unsafe(statement)
  }
}

interface DocState {
  due_at: string | null
  payment_due_by: string | null
}

async function states(): Promise<Record<string, DocState>> {
  const rows = await sql.unsafe<{ id: string; due_at: string | null; by: string | null }[]>(
    `SELECT id::text, to_char(due_at, 'YYYY-MM-DD') AS due_at, external_refs ->> 'payment_due_by' AS by
       FROM ${INV}.documents`,
  )
  return Object.fromEntries(rows.map((r) => [r.id, { due_at: r.due_at, payment_due_by: r.by }]))
}

describe("0375 invoice due date by terms", () => {
  beforeAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${INV} CASCADE`)
    await sql.unsafe(`CREATE SCHEMA ${INV}`)
    await sql.unsafe(`CREATE TABLE ${INV}.issuer_profiles (
      id uuid PRIMARY KEY, org_id uuid NOT NULL, default_payment_terms_days integer)`)
    await sql.unsafe(`CREATE TABLE ${INV}.counterparty_identities (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL, contact_id uuid NOT NULL,
      payment_terms_days integer)`)
    await sql.unsafe(`CREATE TABLE ${INV}.documents (
      id uuid PRIMARY KEY, org_id uuid NOT NULL, type text NOT NULL, status text NOT NULL,
      payment_status text, number text, issuer_profile_id uuid NOT NULL,
      counterparty_contact_id uuid, issued_at date, due_at date, legal_original_id uuid,
      external_refs jsonb DEFAULT '{}'::jsonb)`)
    // Unqualified inserts into the scratch schema (the raw-insert ratchet reads a qualified
    // name as a kernel/app table write).
    await sql.unsafe(`SET search_path TO ${INV}`)
    await sql.unsafe(`INSERT INTO issuer_profiles VALUES
      ('${ISSUER}', '${ORG}', 45), ('${ISSUER_NO_TERMS}', '${ORG}', NULL)`)
    await sql.unsafe(`INSERT INTO counterparty_identities (org_id, contact_id, payment_terms_days)
      VALUES ('${ORG}', '${CONTACT_TERMS}', 14), ('${ORG}', '${CONTACT_PLAIN}', NULL)`)
    const row = (
      id: string,
      o: {
        type?: string
        status?: string
        pay?: string
        issuer?: string
        contact?: string | null
        due?: string | null
        legal?: boolean
        refs?: Record<string, unknown>
      } = {},
    ): string =>
      `('${id}', '${ORG}', '${o.type ?? "invoice"}', '${o.status ?? "issued"}', '${o.pay ?? "unpaid"}',
        'F-2026-${id.slice(-2)}', '${o.issuer ?? ISSUER}',
        ${o.contact ? `'${o.contact}'` : "NULL"}, '2026-11-10', ${o.due ? `'${o.due}'` : "NULL"},
        ${o.legal ? `'${LEGAL}'` : "NULL"}, '${JSON.stringify(o.refs ?? {})}'::jsonb)`
    await sql.unsafe(`INSERT INTO documents VALUES
      ${row(DOC.issuer, { contact: CONTACT_PLAIN })},
      ${row(DOC.customer, { contact: CONTACT_TERMS })},
      ${row(DOC.schedule, { contact: CONTACT_TERMS, refs: { due_days: 7 } })},
      ${row(DOC.fallback, { issuer: ISSUER_NO_TERMS })},
      ${row(DOC.locked, { contact: CONTACT_TERMS, legal: true, refs: { po_number: "PO-1" } })},
      ${row(DOC.partial, { pay: "partial", legal: true })},
      ${row(DOC.hasDue, { due: "2026-12-31" })},
      ${row(DOC.paid, { status: "paid", pay: "paid" })},
      ${row(DOC.cancelled, { status: "cancelled" })},
      ${row(DOC.imported, { refs: { import_source: "sufio:1" } })},
      ${row(DOC.credit, { type: "credit_note" })},
      ${row(DOC.draft, { status: "draft" })}`)
  })

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${INV} CASCADE`)
    await sql.end()
  })

  it("dates only owed invoices with no due date, and never a date a legal original carries", async () => {
    await applyMigration()
    const s = await states()
    const none = { due_at: null, payment_due_by: null }
    expect(s).toEqual({
      // No legal original yet: the date goes on the document.
      [DOC.issuer]: { due_at: "2026-12-25", payment_due_by: null }, // issuer's 45 days
      [DOC.customer]: { due_at: "2026-11-24", payment_due_by: null }, // customer's 14 days
      [DOC.schedule]: { due_at: "2026-11-17", payment_due_by: null }, // schedule's 7 days
      [DOC.fallback]: { due_at: "2026-12-10", payment_due_by: null }, // 30 days
      // A legal original fixed at issue: due_at stays as issued, the terms' date is kept beside it.
      [DOC.locked]: { due_at: null, payment_due_by: "2026-11-24" },
      [DOC.partial]: { due_at: null, payment_due_by: "2026-12-25" },
      [DOC.hasDue]: { due_at: "2026-12-31", payment_due_by: null },
      [DOC.paid]: none,
      [DOC.cancelled]: none,
      [DOC.imported]: none,
      [DOC.credit]: none,
      [DOC.draft]: none,
    })
    // Other references on the locked invoice are kept.
    const [kept] = await sql.unsafe<{ po: string | null }[]>(
      `SELECT external_refs ->> 'po_number' AS po FROM ${INV}.documents WHERE id = '${DOC.locked}'`,
    )
    expect(kept?.po).toBe("PO-1")

    // Re-runnable: a second pass touches no row.
    const [before] = await sql.unsafe<{ x: string }[]>(
      `SELECT string_agg(xmin::text, ',' ORDER BY id) AS x FROM ${INV}.documents`,
    )
    await applyMigration()
    const [after] = await sql.unsafe<{ x: string }[]>(
      `SELECT string_agg(xmin::text, ',' ORDER BY id) AS x FROM ${INV}.documents`,
    )
    expect(after?.x).toBe(before?.x)
    expect(await states()).toEqual(s)
  })
})
