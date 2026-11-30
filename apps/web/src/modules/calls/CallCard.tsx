// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALL CARD (CH-CALL-CARD, S11-S13, D13, D16, D25, D38, D39). The message
// the server posts at call start and rewrites as the call moves
// (`metadata.type === "call"`). Every thread member reads who was in it and
// how long. Only the call members (people who joined, D16) read the summary,
// the suggested follow-ups and the transcript, fetched from the call-member
// routes; the message itself never carries that text. Everyone else reads
// "Summary visible to the people in the call". Nothing is created without a
// click: a task follow-up asks for its project (the last one used first), an
// email follow-up opens a draft in the composer.

import { ChevronDown, ChevronUp, FileText, Phone, PhoneMissed } from "lucide-solid"
import {
  type Component,
  createMemo,
  createResource,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js"
import { ApiError } from "~/lib/api-error"
import { userFromToken } from "~/modules/auth/auth-store"
import { useI18n } from "~/modules/i18n/i18n-context"
import { allAccounts, personalAccounts } from "~/modules/mail/mail-account-store"
import { createDraft, saveDraft } from "~/modules/mail/mail-draft-store"
import { projectStore } from "~/modules/projects/project-store"
import { projectsStore } from "~/modules/projects/projects-store"
import { useApi } from "~/modules/shell/ApiContext"
import { openTab } from "~/modules/shell/tab-store"
import { addToast } from "~/modules/shell/toast-store"
import { threadForTab } from "~/modules/threads/thread-tab-names"
import { AvatarStack } from "~/ui/AvatarStack"
import { formatCallDuration } from "./call-status"
import { applyCallFollowup, fetchCallSummary, shareCallSummary } from "./calls-api"
import { callsCapability, callsStore, isInCallOnThread } from "./store"
import type { CallCardMeta, CallFollowup, CallSummaryView } from "./types"

const LAST_PROJECT_KEY = "liaison.calls.lastProjectId"

function readLastProject(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY)
  } catch {
    return null
  }
}

function writeLastProject(id: string): void {
  try {
    localStorage.setItem(LAST_PROJECT_KEY, id)
  } catch {
    // A private window: the picker starts on the open project next time.
  }
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []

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
  const api = useApi()
  const meta = createMemo(() => callCardMeta(props.metadata))
  const me = () => userFromToken()?.userId ?? ""
  const live = () => {
    const s = meta()?.status
    return s === "ringing" || s === "active"
  }
  // A call member is someone who joined (D16). The server is the authority:
  // a 403 from /summary reads the same as not being listed here.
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

  const [summary, { mutate }] = createResource(
    () => {
      const m = meta()
      return m && !live() && m.hasSummary && isMember() ? m.callId : null
    },
    async (callId): Promise<CallSummaryView | "not_member" | "none"> => {
      try {
        return await fetchCallSummary(api, callId)
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) return "not_member"
        if (err instanceof ApiError && err.status === 404) return "none"
        throw err
      }
    },
  )
  const view = () => {
    const s = summary.state === "ready" ? summary() : undefined
    return s && typeof s === "object" ? s : null
  }
  const notMember = () => !isMember() || (summary.state === "ready" && summary() === "not_member")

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
  const transcriptOpenable = () => isMember() && !live() && meta()?.transcript === "available"

  const [expanded, setExpanded] = createSignal(false)
  const [sharing, setSharing] = createSignal(false)

  async function share() {
    const m = meta()
    if (!m || sharing()) return
    setSharing(true)
    try {
      await shareCallSummary(api, m.callId)
    } catch {
      addToast({ message: i18n.t("calls.ui.shareFailed"), type: "error" })
    } finally {
      setSharing(false)
    }
  }

  function openTranscript() {
    const m = meta()
    if (!m) return
    openTab({
      type: "kernel:call-transcript",
      entityId: m.callId,
      label: i18n.t("calls.ui.transcriptTitle"),
    })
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
          <Show when={!live() && m().hasSummary}>
            <Show
              when={!notMember()}
              fallback={
                <p data-testid="call-card-members-only" class="mt-1 text-[12px] text-text-tertiary">
                  {i18n.t("calls.ui.summaryMembersOnly")}
                </p>
              }
            >
              <Show when={summary.loading}>
                <p
                  data-testid="call-card-summary-loading"
                  class="mt-1 text-[12px] text-text-tertiary"
                >
                  {i18n.t("calls.ui.summaryLoading")}
                </p>
              </Show>
              <Show when={summary.error}>
                <p
                  data-testid="call-card-summary-error"
                  class="mt-1 text-[12px] text-text-tertiary"
                >
                  {i18n.t("calls.ui.summaryFailed")}
                </p>
              </Show>
              <Show when={view()}>
                {(v) => (
                  <div data-testid="call-card-summary" class="mt-1.5 flex flex-col gap-1.5">
                    <p
                      data-testid="call-card-summary-text"
                      class="whitespace-pre-line text-[13px] text-text"
                      classList={{ "line-clamp-5": !expanded() }}
                    >
                      {v().summary.text}
                    </p>
                    <Show when={expanded() && v().summary.points.length > 0}>
                      <ul class="list-disc pl-5 text-[12.5px] text-text-secondary">
                        <For each={v().summary.points}>{(p) => <li>{p}</li>}</For>
                      </ul>
                    </Show>
                    <button
                      type="button"
                      data-testid="call-card-summary-toggle"
                      class="flex items-center gap-1 self-start text-[12px] text-text-secondary hover:text-text"
                      onClick={() => setExpanded(!expanded())}
                    >
                      <Show when={expanded()} fallback={<ChevronDown size={12} />}>
                        <ChevronUp size={12} />
                      </Show>
                      {expanded() ? i18n.t("calls.ui.showLess") : i18n.t("calls.ui.showMore")}
                    </button>
                    <Show when={v().followups.length > 0}>
                      <div data-testid="call-card-followups" class="flex flex-col gap-1">
                        <p class="text-[11.5px] font-medium text-text-secondary">
                          {i18n.t("calls.ui.followupsTitle")}
                        </p>
                        <For each={v().followups.slice(0, 5)}>
                          {(f) => (
                            <FollowupButton
                              callId={m().callId}
                              followup={f}
                              onApplied={(taskId) =>
                                mutate((prev) =>
                                  prev && typeof prev === "object"
                                    ? {
                                        ...prev,
                                        followups: prev.followups.map((x) =>
                                          x.n === f.n && x.kind === "task"
                                            ? { ...x, appliedTaskId: taskId }
                                            : x,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                            />
                          )}
                        </For>
                      </div>
                    </Show>
                    <div class="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="call-card-share"
                        disabled={sharing()}
                        class="rounded-md px-2 py-1 text-[12px] text-text-secondary hover:bg-surface-hover hover:text-text disabled:opacity-50"
                        onClick={() => void share()}
                      >
                        {i18n.t("calls.ui.shareSummary")}
                      </button>
                    </div>
                  </div>
                )}
              </Show>
            </Show>
          </Show>
          <Show when={transcriptOpenable()}>
            <button
              type="button"
              data-testid="call-card-transcript"
              class="mt-1 flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-text-secondary hover:bg-surface-hover hover:text-text"
              onClick={openTranscript}
            >
              <FileText size={12} />
              {i18n.t("calls.ui.transcript")}
            </button>
          </Show>
        </div>
      )}
    </Show>
  )
}

/**
 * One suggested follow-up: nothing happens until the click (D13). A task asks
 * which project first (D39: the route answers 422 without one), defaulting to
 * the last one used; a second apply answers the first task, so the button
 * then reads "Task created".
 */
const FollowupButton: Component<{
  callId: string
  followup: CallFollowup
  onApplied: (taskId: string) => void
}> = (props) => {
  const i18n = useI18n()
  const api = useApi()
  const [picking, setPicking] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [projectId, setProjectId] = createSignal("")
  const applied = () => (props.followup.kind === "task" ? props.followup.appliedTaskId : undefined)
  const testid = `call-card-followup-${props.followup.n}`

  const projects = () => projectsStore.items.filter((p) => !p.archivedAt)

  function defaultProject(): string {
    const ids = new Set(projects().map((p) => p.id))
    for (const id of [readLastProject(), projectStore.current?.id ?? null]) {
      if (id && ids.has(id)) return id
    }
    return projects()[0]?.id ?? ""
  }

  async function openPicker() {
    setPicking(true)
    if (!projectsStore.loaded && !projectsStore.loading) {
      await projectsStore.load(api).catch(() => {})
    }
    if (!projectId()) setProjectId(defaultProject())
  }

  function openTask(taskId: string) {
    openTab({
      type: "projects:task",
      entityId: taskId,
      label: props.followup.kind === "task" ? props.followup.title : i18n.t("calls.ui.taskCreated"),
      routePath: `/tasks/${taskId}`,
    })
  }

  async function applyTask() {
    const pid = projectId()
    if (!pid || busy()) return
    setBusy(true)
    try {
      const res = await applyCallFollowup(api, props.callId, props.followup.n, pid)
      if (res.kind === "task") {
        writeLastProject(pid)
        props.onApplied(res.taskId)
        setPicking(false)
      }
    } catch {
      addToast({ message: i18n.t("calls.ui.followupFailed"), type: "error" })
    } finally {
      setBusy(false)
    }
  }

  async function applyEmail() {
    if (busy()) return
    setBusy(true)
    try {
      const res = await applyCallFollowup(api, props.callId, props.followup.n)
      if (res.kind !== "email") return
      const accountId = personalAccounts()[0]?.id ?? allAccounts()[0]?.id
      if (!accountId) {
        addToast({ message: i18n.t("calls.ui.followupNoMailbox"), type: "error" })
        return
      }
      const draft = await createDraft(api, { accountId })
      await saveDraft(api, draft.id, {
        to: res.draft.to.map((email) => ({ email })),
        subject: res.draft.subject,
        textBody: res.draft.body,
      })
      openTab({ type: "mail:compose", entityId: draft.id, label: res.draft.subject })
    } catch {
      addToast({ message: i18n.t("calls.ui.followupFailed"), type: "error" })
    } finally {
      setBusy(false)
    }
  }

  const label = () =>
    props.followup.kind === "task"
      ? i18n.t("calls.ui.followupTask", { title: props.followup.title })
      : i18n.t("calls.ui.followupEmail", { subject: props.followup.subject })

  return (
    <div data-testid={testid} data-followup-kind={props.followup.kind} class="flex flex-col gap-1">
      <Show
        when={applied()}
        fallback={
          <button
            type="button"
            data-testid={`${testid}-apply`}
            disabled={busy()}
            class="self-start rounded-md border border-border-subtle px-2 py-1 text-left text-[12px] text-text hover:bg-surface-hover disabled:opacity-50"
            onClick={() => void (props.followup.kind === "task" ? openPicker() : applyEmail())}
          >
            {label()}
          </button>
        }
      >
        {(taskId) => (
          <button
            type="button"
            data-testid={`${testid}-open`}
            class="self-start rounded-md px-2 py-1 text-left text-[12px] text-text-secondary hover:bg-surface-hover hover:text-text"
            onClick={() => openTask(taskId())}
          >
            {i18n.t("calls.ui.taskCreatedOpen", {
              title: props.followup.kind === "task" ? props.followup.title : "",
            })}
          </button>
        )}
      </Show>
      <Show when={picking() && !applied()}>
        <div class="flex flex-wrap items-center gap-1.5">
          <Show
            when={projects().length > 0}
            fallback={
              <span data-testid={`${testid}-no-project`} class="text-[12px] text-text-tertiary">
                {i18n.t("calls.ui.followupNoProject")}
              </span>
            }
          >
            <label class="flex items-center gap-1 text-[12px] text-text-secondary">
              {i18n.t("calls.ui.followupProject")}
              <select
                data-testid={`${testid}-project`}
                class="rounded-md border border-border-subtle bg-surface px-1.5 py-0.5 text-[12px] text-text"
                value={projectId()}
                onChange={(e) => setProjectId(e.currentTarget.value)}
              >
                <For each={projects()}>{(p) => <option value={p.id}>{p.name}</option>}</For>
              </select>
            </label>
            <button
              type="button"
              data-testid={`${testid}-confirm`}
              disabled={busy() || !projectId()}
              class="rounded-md bg-accent px-2 py-0.5 text-[12px] text-accent-foreground disabled:opacity-50"
              onClick={() => void applyTask()}
            >
              {i18n.t("calls.ui.followupCreateTask")}
            </button>
          </Show>
          <button
            type="button"
            data-testid={`${testid}-cancel`}
            class="rounded-md px-2 py-0.5 text-[12px] text-text-secondary hover:bg-surface-hover"
            onClick={() => setPicking(false)}
          >
            {i18n.t("calls.ui.cancel")}
          </button>
        </div>
      </Show>
    </div>
  )
}
