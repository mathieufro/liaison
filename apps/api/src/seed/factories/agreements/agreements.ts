// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The agreements factory: the rows the agreements app writes as it works, for an agreement that
// was drafted, frozen into a version and sent, and answered by its signers over time.
//
// - Each agreement is a numbered row in its series (`AG-2026-004`), its draft, and the version
//   frozen when it was sent; each signer who answered has one signature event. The seed is not a
//   signature: every event is at level `demo`, a stand-in, never `ses`.
// - Every signer of a sent agreement holds the link its send left them, in the state the story
//   reached (signed, declined, expired, withdrawn, open, or waiting its turn), written without
//   any mail: the product mails at send, a seed sends nothing.
// - The series counters are advanced past what was written, so the next agreement a person
//   makes takes the next number.
//
// Privileged and keyed: a re-run adopts what is there (versions and events are write-once) and
// never adds a twin.
import { createHash } from "node:crypto"
import { sql } from "drizzle-orm"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { appSequences } from "~/db/schema/kernel/app-sequences"
import { clientActions } from "~/db/schema/kernel/client-actions"
import { schemaRef } from "~/db/schema-ref"
import { generateToken, hashToken } from "~/lib/crypto"
import { writeClientActionEvent } from "~/modules/client-actions/events"
import type { SeedContext } from "~/seed/context"
import { type AppCell, insertAppRow, jsonCell, upsertAppRow } from "~/seed/factories/app-tables"
import { rowsOf } from "~/seed/factories/people/actors"

const DAY_MS = 86_400_000

export type AgreementKind = "proposal" | "sow" | "msa" | "nda" | "retainer" | "tm" | "dpa" | "other"

export type AgreementStatus =
  | "sent"
  | "partly_signed"
  | "signed"
  | "ended"
  | "declined"
  | "expired"
  | "withdrawn"

/** A person of the org who drafts, sends or signs. */
export interface AgreementStaff {
  userId: string
  name: string
  email: string
}

/** One signer, resolved: a person of the org, a contact, or a person named on the agreement alone. */
export interface AgreementSignerSeed {
  staff: AgreementStaff | null
  contactId: string | null
  name: string
  email: string
  capacity: string
  /** When they signed; null for a signer who has not (yet). */
  at: Date | null
}

export interface AgreementSeed {
  /** Keys the agreement's ids, namespaced by the caller (`studio:portal-sow`). */
  key: string
  series: "AG" | "PR"
  seq: number
  kind: AgreementKind
  status: AgreementStatus
  title: string
  companyId: string | null
  contactId: string | null
  /** When its version was frozen and sent. */
  sentAt: Date
  /** When it closed: signed, ended, declined, expired or withdrawn. */
  closedAt: Date | null
  signers: readonly AgreementSignerSeed[]
  /** The frozen text, its title on the first line, sections numbered at the start of their line. */
  text: string
  /** Who drafted and sent it. */
  author: AgreementStaff
  /** Further columns of the agreement row, as the app writes them (pricing, project, deal). */
  columns?: Record<string, AppCell>
}

/** An agreement's number: `AG-2026-011`. */
export function agreementNumber(year: number, a: Pick<AgreementSeed, "series" | "seq">): string {
  return `${a.series}-${year}-${String(a.seq).padStart(3, "0")}`
}

/** The ids an agreement's rows are keyed on, so a later layer links to them. */
export function agreementIds(ctx: Pick<SeedContext, "id">, key: string) {
  return {
    agreement: ctx.id("agreement", key),
    draft: ctx.id("agreement_draft", key),
    version: ctx.id("agreement_version", `${key}:1`),
    signatureEvent: (i: number) => ctx.id("signature_event", `${key}:${i}`),
    clientAction: (i: number) => ctx.id("client_action", `${key}:${i}`),
    clientActionGroup: ctx.id("client_action_group", key),
  }
}

/** The frozen source of a stand-in version: its title as a heading, each line a paragraph. */
export function blocksOfText(text: string): Array<{ type: string; text: string }> {
  const [title = "", ...lines] = text.split("\n")
  return [
    { type: "heading", text: title },
    ...lines.map((line) => ({ type: "paragraph", text: line })),
  ]
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex")

/** A version row is written once: a re-run leaves the one already there alone. */
async function insertOnce(
  tx: Parameters<typeof insertAppRow>[0],
  table: string,
  row: Record<string, AppCell> & { id: string; org_id: string },
) {
  const found = rowsOf<{ id: string }>(
    await tx.execute(
      sql`SELECT id::text AS id FROM ${sql.identifier(schemaRef("app_agreements"))}.${sql.identifier(table)}
          WHERE id = ${row.id}::uuid LIMIT 1`,
    ),
  )
  if (found.length === 0) await insertAppRow(tx, "agreements", table, row)
}

/** The words a stand-in signature event records: no person signed anything. */
export const STAND_IN_CONSENT_WORDS = "A stand-in for the demo: no signature took place."

/**
 * A stand-in signature event (level `demo`): what a demo world records where a fictional
 * signer "signs". The seal finds only `demo` events and writes a stand-in record: no seal, no
 * signed copy, no timestamp, no copy mail. Written once per id.
 */
export async function writeStandInSignatureEvent(
  tx: Parameters<typeof insertAppRow>[0],
  e: {
    id: string
    orgId: string
    versionId: string
    clientActionId: string
    signerOrder: number | null
    signerContactId: string | null
    signerUserId: string | null
    invitedEmail: string
    invitedBy: string
    typedName: string
    capacity: string
    documentSha256: string
    at: Date
  },
): Promise<void> {
  await insertOnce(tx, "signature_events", {
    id: e.id,
    org_id: e.orgId,
    version_id: e.versionId,
    client_action_id: e.clientActionId,
    signer_order: e.signerOrder,
    signer_contact_id: e.signerContactId,
    signer_user_id: e.signerUserId,
    invited_email: e.invitedEmail,
    invited_by: e.invitedBy,
    typed_name: e.typedName,
    capacity: e.capacity,
    consent_words: STAND_IN_CONSENT_WORDS,
    consent_lang: "en",
    level: "demo",
    document_sha256: e.documentSha256,
    signed_at: e.at.toISOString(),
    created_at: e.at.toISOString(),
  })
}

/**
 * Write the agreements in the order they were sent: each row, its draft, its frozen version,
 * its signature events, the series counters, then every signer's link. `year` numbers them.
 */
export async function seedAgreementHistory(
  ctx: SeedContext,
  input: { year: number; agreements: readonly AgreementSeed[] },
): Promise<void> {
  const ordered = [...input.agreements].sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime())
  await withSystemDb("seed-agreements", async (tx) => {
    for (const a of ordered) {
      const ids = agreementIds(ctx, a.key)
      const signedAt = a.status === "signed" || a.status === "ended" ? a.closedAt : null
      const sentIso = a.sentAt.toISOString()
      const lastIso = (a.closedAt ?? a.sentAt).toISOString()
      const draftedIso = new Date(a.sentAt.getTime() - DAY_MS).toISOString()
      await upsertAppRow(tx, "agreements", "agreements", {
        id: ids.agreement,
        org_id: ctx.orgId,
        number: agreementNumber(input.year, a),
        kind: a.kind,
        status: a.status,
        title: a.title,
        company_id: a.companyId,
        contact_id: a.contactId,
        language: "en",
        fit_tag: "commercial",
        signed_at: signedAt ? signedAt.toISOString() : null,
        org_access: "editor",
        acl_user_ids: jsonCell([]),
        created_by_user_id: a.author.userId,
        created_at: draftedIso,
        updated_at: lastIso,
        ...(a.columns ?? {}),
      })
      await upsertAppRow(tx, "agreements", "agreement_drafts", {
        id: ids.draft,
        org_id: ctx.orgId,
        agreement_id: ids.agreement,
        next_number: 2,
        lock_version: 1,
        updated_by_user_id: a.author.userId,
        created_at: draftedIso,
        updated_at: sentIso,
      })
      const closedSigned = a.status === "signed" || a.status === "ended"
      const digest = sha256(a.text)
      await insertOnce(tx, "agreement_versions", {
        id: ids.version,
        org_id: ctx.orgId,
        agreement_id: ids.agreement,
        number: 1,
        source_text: a.text,
        source: jsonCell({ body: { blocks: blocksOfText(a.text) } }),
        sha256: digest,
        byte_size: Buffer.byteLength(a.text, "utf8"),
        frozen_at: sentIso,
        frozen_by_user_id: a.author.userId,
        source_kind: "generated",
        source_text_origin: "rendered",
        status: closedSigned ? "signed" : "frozen",
        created_at: sentIso,
        updated_at: lastIso,
      })
      for (const [i, s] of a.signers.entries()) {
        if (!s.at) continue
        await writeStandInSignatureEvent(tx, {
          id: ids.signatureEvent(i),
          orgId: ctx.orgId,
          versionId: ids.version,
          clientActionId: ids.clientAction(i),
          signerOrder: i + 1,
          signerContactId: s.staff ? null : s.contactId,
          signerUserId: s.staff?.userId ?? null,
          invitedEmail: s.email,
          invitedBy: a.author.name,
          typedName: s.name,
          capacity: s.capacity,
          documentSha256: digest,
          at: s.at,
        })
      }
    }
  })

  // The next agreement a person makes takes the next number of its series.
  const highest = new Map<string, number>()
  for (const a of input.agreements) {
    const key = `agreements:${a.series}:${input.year}`
    highest.set(key, Math.max(highest.get(key) ?? 0, a.seq))
  }
  await withPrivilegedDb(ctx.orgId, "seed-agreements:sequences", async (tx) => {
    for (const [key, value] of highest) {
      await tx
        .insert(appSequences)
        .values({ orgId: ctx.orgId, appId: "agreements", key, value, updatedAt: sql`now()` })
        .onConflictDoUpdate({
          target: [appSequences.orgId, appSequences.appId, appSequences.key],
          set: {
            value: sql`GREATEST(${appSequences.value}, excluded.value)`,
            updatedAt: sql`now()`,
          },
        })
    }
  })

  // Every signer of every sent agreement holds the link its send left them, in the state the
  // story reached: signed, declined, expired, withdrawn, open for the next signer, or waiting
  // its turn after them. So a page lists each signer, a closed one offers a new link, and the
  // scope check finds who sent a signed agreement.
  await withPrivilegedDb(ctx.orgId, "seed-agreements:signing-links", async (tx) => {
    for (const a of ordered) {
      const ids = agreementIds(ctx, a.key)
      const digest = sha256(a.text)
      const openAt = a.signers.findIndex((s) => !s.at)
      for (const [i, s] of a.signers.entries()) {
        const signed = s.at !== null
        const closedAt = a.closedAt ?? a.sentAt
        const declined = !signed && a.status === "declined" && i === openAt
        const withdrawn = !signed && a.status === "withdrawn"
        const expired = !signed && a.status === "expired"
        // The next signer holds the open link; one after them waits its turn (no token yet).
        const holdsToken = signed || declined || expired || withdrawn || i === openAt
        const id = ids.clientAction(i)
        const inserted = await tx
          .insert(clientActions)
          .values({
            id,
            orgId: ctx.orgId,
            groupId: ids.clientActionGroup,
            kind: "sign",
            targetApp: "agreements",
            targetType: "agreement_version",
            targetId: ids.version,
            targetSha256: digest,
            companyId: s.staff ? null : a.companyId,
            contactId: s.staff ? null : s.contactId,
            signerUserId: s.staff?.userId ?? null,
            invitedEmail: s.email.toLowerCase(),
            invitedName: s.name,
            signOrder: i + 1,
            tokenHash: holdsToken ? hashToken(generateToken(32)) : null,
            expiresAt: expired ? closedAt : new Date(a.sentAt.getTime() + 14 * DAY_MS),
            sentAt: holdsToken ? a.sentAt : null,
            ...(signed && s.at
              ? {
                  decidedAt: s.at,
                  decision: "signed",
                  decidedVia: "link",
                  codeVerifiedAt: s.at,
                  documentShownAt: s.at,
                  typedName: s.name,
                  capacity: s.capacity,
                }
              : {}),
            ...(declined ? { decidedAt: closedAt, decision: "declined", decidedVia: "link" } : {}),
            ...(withdrawn
              ? { revokedAt: closedAt, revokedBy: a.author.userId, revokeReason: "withdrawn" }
              : {}),
            createdByUserId: a.author.userId,
            createdAt: a.sentAt,
          })
          .onConflictDoNothing()
          .returning({ id: clientActions.id })
        if (inserted.length === 0) continue
        await writeClientActionEvent(tx, {
          orgId: ctx.orgId,
          actionId: id,
          event: "created",
          actorKind: "staff",
          actorUserId: a.author.userId,
          meta: { kind: "sign", target: "agreements.agreement_version" },
        })
      }
    }
  })
}
