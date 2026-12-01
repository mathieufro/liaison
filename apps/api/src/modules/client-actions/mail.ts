// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The three client action mails: the link, the code and the copy. System mail
// only, never a connected mailbox (a link sent from one would be stored in
// app_mail and synced back from Sent, where agents read). From the org, Reply-To
// the sender on the link and the copy, none on the code. Each carries
// `X-Liaison-Action-Mail: <128-bit random>`, the id stored on its event, so a
// synced copy of it is recognised and dropped. No subject holds client text.

import { randomBytes } from "node:crypto"
import { toShippedLocale } from "@liaison/shared"
import { sendSystemEmailObserved } from "~/infra/email"
import { renderBrandedEmail } from "~/infra/email-layout"
import { rootLogger } from "~/lib/logger"
import { orgAppBaseUrl } from "~/lib/org-public-url"
import { civilDayIn } from "~/modules/approvals/group-key"
import { isDemoModeEnabled } from "~/modules/demo/demo-mode"
import { isDemoFixtureDelivery } from "~/modules/demo/fixture-delivery"
import { serverT } from "~/modules/i18n/server-i18n"
import { getOrgEmailConfig } from "~/modules/org/email-from"
import type { ClientActionKind } from "./targets"

const log = rootLogger.child({ module: "client-actions" })

export const ACTION_MAIL_HEADER = "X-Liaison-Action-Mail"

/** A fresh mail id: what the header and the event's `mail_id` hold. */
export function newActionMailId(): string {
  return randomBytes(16).toString("hex")
}

/** `p…@example.com`: what the page shows of the address a mail went to. */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@")
  return `${local.slice(0, 1)}…@${domain}`
}

function tr(locale: string | null | undefined) {
  const lang = toShippedLocale(locale ?? undefined) ?? "en"
  return {
    lang,
    t: (key: string, params: Record<string, string> = {}) =>
      serverT(lang, `client-action.${key}`, params),
  }
}

/** The page's link: the token in the fragment, never sent to a server or a referrer. */
export async function actionLink(orgId: string, token: string): Promise<string> {
  const base = await orgAppBaseUrl(orgId)
  return `${base}/a#t=${encodeURIComponent(token)}`
}

interface Common {
  orgId: string
  to: string
  mailId: string
  title: string
  kind: ClientActionKind
  locale?: string | null
}

async function send(
  orgId: string,
  msg: { to: string; subject: string; html: string; text: string; mailId: string },
  template:
    | "client-action.link"
    | "client-action.code"
    | "client-action.copy"
    | "client-action.staff",
  replyTo: string | null,
): Promise<void> {
  // On a demo box, a demo workspace's clients are fictional, on reserved domains no mailbox can
  // own: a mail whose every recipient (the reply-to included) is on one is recorded as sent, with
  // no network and no provider. One real address and the send goes the usual way, and a demo box
  // refuses it. Never the code mail: a person waits for that code, so a demo box refuses it in
  // words (as the code request does) rather than saying a code went out that nobody can read.
  // With demo mode off (a self-hosted box that seeded a demo workspace) every mail is sent.
  if (
    template !== "client-action.code" &&
    isDemoModeEnabled() &&
    (await isDemoFixtureDelivery(orgId, [msg.to, replyTo]))
  ) {
    log.info(
      { orgId, template, mailId: msg.mailId },
      "client action mail recorded as delivered to a fictional recipient (demo)",
    )
    return
  }
  const cfg = await getOrgEmailConfig(orgId)
  await sendSystemEmailObserved({
    to: msg.to,
    from: cfg.from,
    ...(replyTo ? { replyTo } : {}),
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    template,
    headers: { [ACTION_MAIL_HEADER]: msg.mailId },
  })
}

/** The link mail. Resolves when sent; the caller does not await it on a mint. */
export async function sendLinkMail(
  input: Common & {
    token: string
    /** The person it is for, named beside the address: two signers may share one. */
    name?: string
    orgName: string
    senderName: string
    senderEmail: string | null
    expiresAt: Date
    /** The organisation's time zone: the last day is stated on its calendar. */
    calendarZone: string
    message?: string | null
    /** Asked for from the page of an earlier link. */
    resend?: boolean
    /** The sender's reminder: a new link that says it is a reminder, not that someone asked. */
    remind?: boolean
  },
): Promise<void> {
  const { t } = tr(input.locale)
  const verb = t(`verb.${input.kind}`)
  const p = {
    org: input.orgName,
    sender: input.senderName,
    verb,
    title: input.title,
    email:
      input.name && input.name.toLowerCase() !== input.to
        ? `${input.name} (${input.to})`
        : input.to,
    // The last day the link works, on the organisation's calendar (as its page says), never the
    // UTC date: a link ending at 23:59 in Paris read "until" the day before (B2b-13).
    until: civilDayIn(input.expiresAt, input.calendarZone),
    message: input.message ?? "",
  }
  const href = await actionLink(input.orgId, input.token)
  // A call guest's link (kind join) invites to a call, not to a document.
  const again = input.remind ? "remind" : input.resend ? "resend" : null
  const join = input.kind === "join" && !again
  const subject =
    again === "remind"
      ? t("mail.remind.subject", p)
      : again === "resend"
        ? t("mail.resend.subject", p)
        : join
          ? t("mail.join.subject", p)
          : t("mail.link.subject", p)
  const paragraphs = join
    ? [
        t("mail.join.body", p),
        ...(input.message ? [t("mail.link.message", p)] : []),
        t("mail.join.safety", p),
      ]
    : again
      ? [t(`mail.${again}.body`, p), t("mail.link.safety", p)]
      : [
          t("mail.link.body", p),
          ...(input.message ? [t("mail.link.message", p)] : []),
          t("mail.link.safety", p),
        ]
  const { html, text } = renderBrandedEmail({
    subject,
    brand: input.orgName,
    eyebrow: t("mail.link.eyebrow", p),
    heading: input.title,
    paragraphs,
    cta: {
      label: again
        ? t(`mail.${again}.cta`, p)
        : join
          ? t("mail.join.cta", p)
          : t("mail.link.cta", p),
      href,
    },
    footer: [t("mail.link.footer", p)],
  })
  await send(
    input.orgId,
    { to: input.to, subject, html, text, mailId: input.mailId },
    "client-action.link",
    input.senderEmail,
  )
}

/** The code mail: names the document and what entering the code means; no Reply-To. */
export async function sendCodeMail(
  input: Common & {
    code: string
    orgName: string
    /** The person the code is for: an address may be shared by two signers. */
    name: string
  },
): Promise<void> {
  const { t } = tr(input.locale)
  const p = {
    name: input.name,
    org: input.orgName,
    verb: t(`verb.${input.kind}`),
    title: input.title,
    code: input.code,
  }
  const subject = t("mail.code.subject", p)
  const { html, text } = renderBrandedEmail({
    subject,
    brand: input.orgName,
    eyebrow: t("mail.code.eyebrow", p),
    heading: input.title,
    code: input.code,
    paragraphs: [t("mail.code.body", p), t("mail.code.for", p), t("mail.code.safety", p)],
    footer: [t("mail.code.footer", p)],
  })
  await send(
    input.orgId,
    { to: input.to, subject, html, text, mailId: input.mailId },
    "client-action.code",
    null,
  )
}

/** The copy of a decision, to the invited address only. */
export async function sendCopyMail(
  input: Common & {
    orgName: string
    decision: string
    decidedAt: Date
    senderEmail: string | null
  },
): Promise<void> {
  const { t } = tr(input.locale)
  const p = {
    org: input.orgName,
    title: input.title,
    decision: t(`decision.${input.decision}`),
    at: input.decidedAt.toISOString().slice(0, 10),
  }
  const subject = t("mail.copy.subject", p)
  const { html, text } = renderBrandedEmail({
    subject,
    brand: input.orgName,
    heading: input.title,
    paragraphs: [t("mail.copy.body", p)],
    footer: [t("mail.copy.footer", p)],
  })
  await send(
    input.orgId,
    { to: input.to, subject, html, text, mailId: input.mailId },
    "client-action.copy",
    input.senderEmail,
  ).catch((err) => {
    log.error({ err, orgId: input.orgId }, "client action copy mail failed")
    throw err
  })
}

/**
 * A member of the org who is a signer gets no link by mail: this says "Open
 * Liaison, Read and sign" and nothing else. Their link is made in their own
 * signed-in session (`my-link`), so a forwarded or synced copy opens nothing.
 */
export async function sendStaffTurnMail(
  input: Common & { orgName: string; senderName: string },
): Promise<void> {
  const { t } = tr(input.locale)
  const p = {
    org: input.orgName,
    sender: input.senderName,
    verb: t(`verb.${input.kind}`),
    title: input.title,
  }
  const subject = t("mail.staff.subject", p)
  const { html, text } = renderBrandedEmail({
    subject,
    brand: input.orgName,
    heading: input.title,
    paragraphs: [t("mail.staff.body", p)],
    footer: [t("mail.staff.footer", p)],
  })
  await send(
    input.orgId,
    { to: input.to, subject, html, text, mailId: input.mailId },
    "client-action.staff",
    null,
  )
}
