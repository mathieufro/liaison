// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The call's summary and transcript, emailed to a guest who was asked for it
// (D66). The inviter ticks "Email them the summary and transcript after the
// call" (off by default); the join link keeps when
// (`client_actions.after_call_mail_requested_at`).
//
// WHO: a guest whose link asked for it, who actually joined the call
// (`call_participants.joined_at`), and whose link was not withdrawn. Nobody
// else, and never a member (members read the call's documents in the app).
//
// WHAT, once the call is finalised with a transcript (`calls.document_id`):
// one email covering the whole call, the summary in the body (its points and
// follow-ups) and the transcript attached as plain text. Without a summary
// (the model failed) the email says so and carries the transcript only. A
// call with transcription off, or with nothing transcribed, has no transcript
// document: no email.
//
// ONCE: the sender claims each link (`after_call_mailed_at`, set where it was
// null) in the transaction that reads the call, and the send itself goes
// through the effect ledger keyed by the link (`sendEmailOnce`). The finaliser
// sends right after its commit; the minute calls sweep sends whatever a crash
// left between the two. A finaliser retry finds the call finalised and sends
// nothing; the documents backfill never sends. A send that fails is logged
// (`log.error`) and not retried: an email can't be taken back, so it goes at
// most once. An email, once sent, is outside the call's access control: the
// revocation guarantee (S13) does not reach it.
//
// HOW: customer-facing mail, so the org's own sender in the managed edition
// (`getOrgSenderTransport`), else the default channel (`getEmailProvider`),
// from the org (`getOrgEmailConfig`), Reply-To the inviter.

import type { ShippedLocale } from "@liaison/shared"
import { and, sql as drizzleSql, eq, gt, isNotNull } from "drizzle-orm"
import type { PrivilegedDb } from "~/db"
import { extractRows } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { type Call, callSummaries, calls } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { type EmailMessage, getEmailProvider, sendEmailOnce } from "~/infra/email"
import { renderBrandedEmail } from "~/infra/email-layout"
import { rootLogger } from "~/lib/logger"
import { callWhen, callWith, loadCallNaming } from "~/modules/calls/call-documents"
import { asCallSummary, type CallFollowup, type CallSummary } from "~/modules/calls/summary"
import type { TranscriptLine } from "~/modules/calls/transcript"
import { isDemoModeEnabled } from "~/modules/demo/demo-mode"
import { isDemoFixtureDelivery } from "~/modules/demo/fixture-delivery"
import { serverT } from "~/modules/i18n/server-i18n"
import {
  getOrgDisplayName,
  getOrgEmailConfig,
  getOrgSenderTransport,
} from "~/modules/org/email-from"
import { sweepSkippingMoving } from "~/modules/org/transfer-state/skip-moving"

const log = rootLogger.child({ module: "calls-guest-mail" })

const K = () => drizzleSql.raw(schemaRef("kernel"))

/** The header every such email carries: the join link's id. */
export const CALL_NOTES_MAIL_HEADER = "X-Liaison-Call-Notes"

/** How far back the minute sweep looks for a finalised call whose email a crash left. */
const SWEEP_LOOKBACK_MS = 24 * 60 * 60_000

export interface GuestNotesRecipient {
  linkId: string
  email: string
  name: string
  inviterName: string | null
  inviterEmail: string | null
}

export interface GuestNotesContent {
  locale: ShippedLocale
  orgName: string
  /** "Call with A and B" or the meeting's title. */
  what: string
  /** "1 Dec 2026, 14:30" in the org's zone. */
  when: string
  people: string[]
  lines: TranscriptLine[]
  /** Null when the model gave no summary: the email carries the transcript only. */
  summary: CallSummary | null
  followups: CallFollowup[]
}

export interface GuestNotesMailDeps {
  // Not `send`: the privileged-site tracer matches callers by name, and a bare `send` collides
  // with every other send in the codebase (client-actions/mail.ts, a bridge param's p.send).
  sendNotes: (orgId: string, message: EmailMessage) => Promise<void>
}

export const defaultGuestNotesMailDeps: GuestNotesMailDeps = {
  sendNotes: async (orgId, message) => {
    // On a demo box, a demo workspace's guests are fictional, on reserved domains: recorded as
    // delivered (as their invitation link mail is). With demo mode off every mail is sent.
    if (
      isDemoModeEnabled() &&
      (await isDemoFixtureDelivery(orgId, [message.to, message.replyTo]))
    ) {
      log.info({ orgId, template: message.template }, "call notes recorded as delivered (demo)")
      return
    }
    const orgSender = await getOrgSenderTransport(orgId)
    await sendEmailOnce(orgId, orgSender?.provider ?? getEmailProvider(), {
      ...message,
      ...(orgSender ? { from: orgSender.from } : {}),
    })
  },
}

let depsOverride: Partial<GuestNotesMailDeps> | null = null

export const GuestNotesMailTestAccess = {
  set(overrides: Partial<GuestNotesMailDeps> | null): void {
    depsOverride = overrides
  },
}

function mailDeps(): GuestNotesMailDeps {
  return depsOverride
    ? { ...defaultGuestNotesMailDeps, ...depsOverride }
    : defaultGuestNotesMailDeps
}

// ---------------------------------------------------------------------------
// The words.
// ---------------------------------------------------------------------------

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0")
  const s = String(total % 60).padStart(2, "0")
  return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`
}

/** The attached transcript: plain text, one line per utterance, guests marked as guests. */
export function guestTranscriptText(content: GuestNotesContent): string {
  const t = (key: string, params?: Record<string, string>) => serverT(content.locale, key, params)
  const head = [
    `${content.what}, ${content.when}`,
    `${t("calls.documentPeople")}: ${content.people.join(", ") || "-"}`,
    "",
  ]
  // A guest's name already reads "<name> (guest)" (guestSpeakerName).
  const body = content.lines.map((l) => `[${clock(l.offsetMs)}] ${l.speaker}: ${l.text}`)
  return `${[...head, ...body].join("\n")}\n`
}

function followupText(f: CallFollowup, locale: ShippedLocale): string {
  if (f.kind === "task") return f.description ? `${f.title}: ${f.description}` : f.title
  return serverT(locale, "calls.documentFollowupEmail", { subject: f.subject })
}

export const GUEST_TRANSCRIPT_FILENAME = "transcript.txt"

/** One guest's email: the summary in the body, the transcript attached. */
export function guestNotesMessage(
  content: GuestNotesContent,
  to: GuestNotesRecipient,
  from: { from?: string; replyTo?: string },
): EmailMessage {
  const t = (key: string, params?: Record<string, string>) => serverT(content.locale, key, params)
  const p = { what: content.what, when: content.when, org: content.orgName }
  const withSummary = content.summary !== null
  const subject = t(
    withSummary ? "calls.guestMail.subject" : "calls.guestMail.subjectTranscript",
    p,
  )
  const paragraphs = [
    t(withSummary ? "calls.guestMail.intro" : "calls.guestMail.introTranscript", p),
  ]
  if (content.summary) {
    paragraphs.push(`${t("calls.documentSummary")}:`, content.summary.text)
    for (const point of content.summary.points) paragraphs.push(`- ${point}`)
    if (content.summary.capped) paragraphs.push(t("calls.documentSummaryCapped"))
    if (content.followups.length > 0) {
      paragraphs.push(`${t("calls.documentFollowups")}:`)
      for (const f of content.followups) paragraphs.push(`- ${followupText(f, content.locale)}`)
    }
  } else {
    paragraphs.push(t("calls.guestMail.summaryFailed"))
  }
  paragraphs.push(t("calls.guestMail.attached", { file: GUEST_TRANSCRIPT_FILENAME }))
  const footer = [
    to.inviterName
      ? t("calls.guestMail.whyInviter", { inviter: to.inviterName, org: content.orgName })
      : t("calls.guestMail.why", { org: content.orgName }),
  ]
  const { html, text } = renderBrandedEmail({
    subject,
    locale: content.locale,
    brand: content.orgName,
    heading: t("calls.guestMail.heading", p),
    paragraphs,
    footer,
  })
  return {
    to: to.email,
    ...(from.from ? { from: from.from } : {}),
    ...(from.replyTo ? { replyTo: from.replyTo } : {}),
    subject,
    html,
    text,
    template: "calls.guest-notes",
    idempotencyKey: `call-guest-notes:${to.linkId}`,
    headers: { [CALL_NOTES_MAIL_HEADER]: to.linkId },
    attachments: [
      {
        filename: GUEST_TRANSCRIPT_FILENAME,
        contentType: "text/plain; charset=utf-8",
        content: new TextEncoder().encode(guestTranscriptText(content)),
      },
    ],
  }
}

// ---------------------------------------------------------------------------
// Claim and send.
// ---------------------------------------------------------------------------

/**
 * Claim the links of this call that are owed the email: asked for, joined, not
 * withdrawn, not yet claimed. The claim is the stamp; a second caller gets none.
 */
async function claimRecipients(tx: PrivilegedDb, call: Call): Promise<GuestNotesRecipient[]> {
  const rows = extractRows<{
    id: string
    email: string
    name: string
    inviter_name: string | null
    inviter_email: string | null
  }>(
    await tx.execute(drizzleSql`
      UPDATE ${K()}.client_actions a
         SET after_call_mailed_at = now()
        FROM (
          SELECT a2.id
            FROM ${K()}.client_actions a2
           WHERE a2.org_id = ${call.orgId} AND a2.target_app = 'kernel'
             AND a2.target_type = 'call' AND a2.target_id = ${call.id} AND a2.kind = 'join'
             AND a2.after_call_mail_requested_at IS NOT NULL
             AND a2.after_call_mailed_at IS NULL
             AND a2.revoked_at IS NULL
             AND EXISTS (
               SELECT 1 FROM ${K()}.call_participants p
                WHERE p.call_id = ${call.id} AND p.client_action_id = a2.id
                  AND p.joined_at IS NOT NULL
             )
           FOR UPDATE
        ) owed
       WHERE a.id = owed.id
      RETURNING a.id, a.invited_email AS email,
                coalesce(a.typed_name, a.invited_name) AS name,
                (SELECT u.name FROM ${K()}.users u WHERE u.id = a.created_by_user_id) AS inviter_name,
                (SELECT u.email FROM ${K()}.users u WHERE u.id = a.created_by_user_id) AS inviter_email
    `),
  )
  return rows.map((r) => ({
    linkId: r.id,
    email: r.email,
    name: r.name,
    inviterName: r.inviter_name,
    inviterEmail: r.inviter_email,
  }))
}

/**
 * Email the call's summary and transcript to every guest owed it (see the
 * header). Never throws for a failed send (logged); answers how many went.
 */
export async function mailGuestCallNotes(
  orgId: string,
  callId: string,
  deps: GuestNotesMailDeps = mailDeps(),
): Promise<number> {
  const { namedStoredLines, namingContext } = await import("~/modules/calls/finalise")
  const { locale, timeZone } = await namingContext(orgId)
  const claimed = await withPrivilegedDb(orgId, "calls:guest-notes-claim", async (tx) => {
    const [call] = await tx
      .select()
      .from(calls)
      .where(and(eq(calls.id, callId), eq(calls.orgId, orgId)))
      .limit(1)
    // No transcript document: transcription was off or nothing was transcribed.
    if (!call?.finalisedAt || !call.documentId) return null
    const [stored] = await tx
      .select()
      .from(callSummaries)
      .where(eq(callSummaries.callId, callId))
      .limit(1)
    if (!stored) return null
    const lines = await namedStoredLines(tx, callId, stored.transcript)
    if (lines.length === 0) return null
    const recipients = await claimRecipients(tx, call)
    if (recipients.length === 0) return null
    const naming = await loadCallNaming(tx, call, locale, timeZone)
    const summary = asCallSummary(stored.summary)
    const at = call.startedAt ?? call.createdAt
    return {
      recipients,
      content: {
        locale,
        orgName: "",
        what: naming.title?.trim() || callWith(naming.people, locale),
        when: callWhen(at, locale, timeZone),
        people: naming.people,
        lines,
        summary,
        followups:
          summary && Array.isArray(stored.followups) ? (stored.followups as CallFollowup[]) : [],
      } satisfies GuestNotesContent,
    }
  })
  if (!claimed) return 0
  const [orgName, cfg] = await Promise.all([getOrgDisplayName(orgId), getOrgEmailConfig(orgId)])
  const content = { ...claimed.content, orgName }
  let sent = 0
  for (const to of claimed.recipients) {
    try {
      await deps.sendNotes(
        orgId,
        guestNotesMessage(content, to, {
          from: cfg.from,
          ...(to.inviterEmail ? { replyTo: to.inviterEmail } : {}),
        }),
      )
      sent++
      log.info({ orgId, callId, linkId: to.linkId }, "call notes emailed to a guest")
    } catch (err) {
      log.error({ err, orgId, callId, linkId: to.linkId }, "call notes email to a guest failed")
    }
  }
  return sent
}

/** Calls finalised in the last day whose guest email a crash left between the commit and the send. */
export async function sweepGuestCallNotes(
  deps: GuestNotesMailDeps = mailDeps(),
): Promise<{ sent: number }> {
  const since = new Date(Date.now() - SWEEP_LOOKBACK_MS)
  const owed = await sweepSkippingMoving((notMoving) =>
    withSystemDb("calls:guest-notes-sweep", (db) =>
      db
        .selectDistinct({ orgId: calls.orgId, callId: calls.id })
        .from(calls)
        .where(
          and(
            isNotNull(calls.finalisedAt),
            isNotNull(calls.documentId),
            gt(calls.finalisedAt, since),
            drizzleSql`EXISTS (
            SELECT 1 FROM ${K()}.client_actions a
             WHERE a.org_id = ${calls.orgId} AND a.target_app = 'kernel'
               AND a.target_type = 'call' AND a.target_id = ${calls.id} AND a.kind = 'join'
               AND a.after_call_mail_requested_at IS NOT NULL
               AND a.after_call_mailed_at IS NULL AND a.revoked_at IS NULL
          )`,
            notMoving(calls.orgId),
          ),
        )
        .limit(50),
    ),
  )
  let sent = 0
  for (const row of owed) {
    try {
      sent += await mailGuestCallNotes(row.orgId, row.callId, deps)
    } catch (err) {
      log.error({ err, callId: row.callId }, "call notes sweep failed for a call")
    }
  }
  return { sent }
}
