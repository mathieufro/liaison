// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALL CARD (CH-CALL-CARD, S11-S13, D16). The message the server posts at
// call start and rewrites as the call moves (`metadata.type === "call"`).
// Every thread member reads who was in it and how long. Once the call is
// over, its transcript and its summary are two Knowledge documents shared
// with the call members only (the people who joined, D16): a member gets two
// links that open them in the Knowledge document viewer; everyone else reads
// "Summary visible to the people in the call". The message itself never
// carries the text.

import { FileText, Phone, PhoneMissed } from "lucide-solid"
import { type Component, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { userFromToken } from "~/modules/auth/auth-store"
import { useI18n } from "~/modules/i18n/i18n-context"
import { openTab } from "~/modules/shell/tab-store"
import { threadForTab } from "~/modules/threads/thread-tab-names"
import { AvatarStack } from "~/ui/AvatarStack"
import { formatCallDuration } from "./call-status"
import { callsCapability, callsStore, isInCallOnThread } from "./store"
import type { CallCardMeta } from "./types"

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []

const docId = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null)

/** The card's metadata, read defensively (an older card lacks fields). */
export function callCardMeta(raw: unknown): CallCardMeta | null {
  const m = raw as Partial<CallCardMeta> | null | undefined
  if (m?.type !== "call" || typeof m.callId !== "string") return null
  return {
    type: "call",
    callId: m.callId,
    status: m.status ?? "ended",
    startedBy: m.startedBy ?? null,
    startedAt: m.startedAt ?? null,
    endedAt: m.endedAt ?? null,
    scheduledAt: m.scheduledAt ?? null,
    durationSec: typeof m.durationSec === "number" ? m.durationSec : null,
    participantIds: strings(m.participantIds),
    inCallIds: m.inCallIds === undefined ? undefined : strings(m.inCallIds),
    transcriptionOffAt: m.transcriptionOffAt ?? null,
    hasSummary: m.hasSummary === true,
    transcript: m.transcript,
    transcriptOffReason: m.transcriptOffReason,
    transcriptDocumentId: docId(m.transcriptDocumentId),
    summaryDocumentId: docId(m.summaryDocumentId),
  }
}

/** Mirrors the api's SCHEDULED_JOIN_EARLY_MS (calls/service.ts). */
const SCHEDULED_JOIN_EARLY_MS = 15 * 60_000

interface CallCardProps {
  messageId: string
  threadId: string
  metadata: unknown
}

export const CallCard: Component<CallCardProps> = (props) => {
  const i18n = useI18n()
  const meta = createMemo(() => callCardMeta(props.metadata))
  const me = () => userFromToken()?.userId ?? ""
  const live = () => {
    const s = meta()?.status
    return s === "ringing" || s === "active"
  }
  // A call member is someone who joined (D16). The documents' sharing is the
  // authority: a document the viewer cannot read answers 404 in the viewer.
  const isMember = () => meta()?.participantIds.includes(me()) === true
  const people = () => {
    const m = meta()
    if (!m) return []
    const ids = new Set(live() && m.inCallIds ? m.inCallIds : m.participantIds)
    const thread = threadForTab(props.threadId)
    return [...ids].map((id) => {
      const p = thread?.participants.find((x) => x.id === id)
      return { id, name: p?.name ?? "", avatarUrl: p?.avatarUrl ?? null }
    })
  }

  const statusLabel = () => {
    const m = meta()
    if (!m) return ""
    if (m.status === "ringing") return i18n.t("calls.ui.cardRinging")
    if (m.status === "active") return i18n.t("calls.ui.inProgress")
    if (m.status === "missed") return i18n.t("calls.ui.cardMissed")
    if (m.status === "declined") return i18n.t("calls.ui.cardDeclined")
    if (m.status === "failed") return i18n.t("calls.ui.cardFailed")
    if (m.status === "scheduled") {
      const at = m.scheduledAt ? new Date(m.scheduledAt) : null
      return at && !Number.isNaN(at.getTime())
        ? i18n.t("calls.ui.cardScheduled", {
            when: at.toLocaleString(i18n.locale(), {
              weekday: "short",
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            }),
          })
        : i18n.t("calls.ui.cardTitle")
    }
    return m.durationSec !== null
      ? i18n.t("calls.ui.cardDuration", { duration: formatCallDuration(m.durationSec) })
      : i18n.t("calls.ui.cardTitle")
  }
  // A scheduled meeting can be joined from 15 minutes before its start (the
  // server's SCHEDULED_JOIN_EARLY_MS, calls/service.ts): Join presses Call,
  // which joins the meeting's call and so starts it (S16).
  const [now, setNow] = createSignal(Date.now())
  const tick = setInterval(() => setNow(Date.now()), 30_000)
  onCleanup(() => clearInterval(tick))
  const canJoinScheduled = () => {
    const m = meta()
    if (m?.status !== "scheduled" || !m.scheduledAt) return false
    const at = new Date(m.scheduledAt).getTime()
    return (
      !Number.isNaN(at) &&
      now() >= at - SCHEDULED_JOIN_EARLY_MS &&
      callsStore() !== null &&
      callsCapability()?.available === true &&
      !isInCallOnThread(props.threadId)
    )
  }
  const transcribedUntil = () => {
    const at = meta()?.transcriptionOffAt
    if (!at) return null
    const d = new Date(at)
    if (Number.isNaN(d.getTime())) return null
    return d.toLocaleTimeString(i18n.locale(), { hour: "2-digit", minute: "2-digit" })
  }
  const docsVisible = () =>
    !live() && (meta()?.hasSummary === true || meta()?.transcript === "available")
  const memberDoc = (id: string | null | undefined) => (isMember() && !live() ? (id ?? null) : null)
  const transcriptDoc = () => memberDoc(meta()?.transcriptDocumentId)
  const summaryDoc = () => memberDoc(meta()?.summaryDocumentId)

  function openDocument(id: string, label: string) {
    openTab({ type: "knowledge:document", entityId: id, label })
  }

  return (
    <Show when={meta()}>
      {(m) => (
        <div
          data-testid="call-card"
          data-message-id={props.messageId}
          data-call-id={m().callId}
          data-call-status={m().status}
          class="mx-auto mt-2 w-full max-w-md rounded-lg border border-border-subtle bg-surface px-3 py-2"
        >
          <div class="flex items-center gap-2">
            <Show
              when={m().status === "missed" || m().status === "declined"}
              fallback={<Phone size={14} class="shrink-0 text-text-secondary" />}
            >
              <PhoneMissed size={14} class="shrink-0 text-text-secondary" />
            </Show>
            <span data-testid="call-card-status" class="text-[13px] font-medium text-text">
              {statusLabel()}
            </span>
            <Show when={people().length > 0}>
              <span data-testid="call-card-people" class="ml-auto">
                <AvatarStack users={people()} size="sm" />
              </span>
            </Show>
          </div>
          <Show when={canJoinScheduled()}>
            <button
              type="button"
              data-testid="call-card-join"
              class="mt-2 inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1 text-[12px] font-medium text-accent-foreground"
              onClick={() => void callsStore()?.startCall(props.threadId)}
            >
              <Phone size={12} />
              {i18n.t("calls.ui.join")}
            </button>
          </Show>
          <Show when={transcribedUntil()}>
            {(time) => (
              <p
                data-testid="call-card-transcribed-until"
                class="mt-1 text-[12px] text-text-tertiary"
              >
                {i18n.t("calls.ui.transcribedUntil", { time: time() })}
              </p>
            )}
          </Show>
          <Show when={docsVisible() && !isMember()}>
            <p data-testid="call-card-members-only" class="mt-1 text-[12px] text-text-tertiary">
              {i18n.t("calls.ui.summaryMembersOnly")}
            </p>
          </Show>
          <Show when={transcriptDoc() || summaryDoc()}>
            <div class="mt-1 flex flex-wrap items-center gap-1">
              <Show when={transcriptDoc()}>
                {(id) => (
                  <button
                    type="button"
                    data-testid="call-card-transcript"
                    class="flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-text-secondary hover:bg-surface-hover hover:text-text"
                    onClick={() => openDocument(id(), i18n.t("calls.ui.transcript"))}
                  >
                    <FileText size={12} />
                    {i18n.t("calls.ui.transcript")}
                  </button>
                )}
              </Show>
              <Show when={summaryDoc()}>
                {(id) => (
                  <button
                    type="button"
                    data-testid="call-card-summary"
                    class="flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-text-secondary hover:bg-surface-hover hover:text-text"
                    onClick={() => openDocument(id(), i18n.t("calls.ui.summary"))}
                  >
                    <FileText size={12} />
                    {i18n.t("calls.ui.summary")}
                  </button>
                )}
              </Show>
            </div>
          </Show>
        </div>
      )}
    </Show>
  )
}
