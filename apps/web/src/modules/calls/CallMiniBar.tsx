// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE MINI CALL BAR (CH-CALL-MINIBAR, S29, D27). While this device is in a
// call and its thread is not on screen (neither the active tab nor an open
// chat dock window, call-surface.ts): the thread's name, the
// duration ("Reconnecting…" while LiveKit recovers the connection, S7), mute, leave and "Back to call", with the Transcribing badge when
// on. One band in the main panel's flow under the tab bar (beside the offline
// and server notices), so it covers nothing, the composer's Send included.
// The call itself lives in the shell's store: this bar only reads it.

import { Mic, MicOff, PhoneOff } from "lucide-solid"
import { type Component, Show } from "solid-js"
import { userFromToken } from "~/modules/auth/auth-store"
import { useI18n } from "~/modules/i18n/i18n-context"
import { conversationDisplayName } from "~/modules/threads/conversation-display"
import { getThread } from "~/modules/threads/thread-store"
import { openCallThread } from "./CallShellLayer"
import {
  callElapsedSeconds,
  createSecondClock,
  formatCallDuration,
  transcriptionBadge,
} from "./call-status"
import { visibleCallSurface } from "./call-surface"
import { activeCall, callsStore } from "./store"

export const CallMiniBar: Component = () => {
  const i18n = useI18n()
  const clock = createSecondClock()
  const away = () => {
    const call = activeCall()
    if (!call) return null
    // The thread shown anywhere (its tab, or its open dock window) carries
    // its own panel: no second call UI.
    return visibleCallSurface(call.threadId) ? null : call
  }
  const threadName = (threadId: string) => {
    const thread = getThread(threadId)
    if (!thread) return i18n.t("calls.ui.panelLabel")
    return conversationDisplayName(thread, userFromToken()?.userId ?? "")
  }

  return (
    <Show when={away()}>
      {(call) => (
        <section
          data-testid="call-mini-bar"
          data-call-id={call().callId}
          aria-label={i18n.t("calls.ui.miniBarLabel", { thread: threadName(call().threadId) })}
          class="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-accent-wash px-3 py-1"
        >
          <span
            data-testid="call-mini-bar-thread"
            class="min-w-0 truncate text-[12.5px] font-medium text-text"
          >
            {threadName(call().threadId)}
          </span>
          <span
            data-testid="call-mini-bar-duration"
            data-call-phase={call().phase}
            class="shrink-0 text-[12px] tabular-nums text-text-secondary"
          >
            {(() => {
              if (call().phase === "reconnecting") return i18n.t("calls.ui.reconnecting")
              const elapsed = callElapsedSeconds(call(), clock(), callsStore()?.clockOffset() ?? 0)
              return elapsed === null ? "" : formatCallDuration(elapsed)
            })()}
          </span>
          <Show when={transcriptionBadge(call()).kind === "on"}>
            <span
              data-testid="call-mini-bar-transcribing"
              class="shrink-0 rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent"
            >
              {i18n.t("calls.ui.transcribing")}
            </span>
          </Show>
          <div class="ml-auto flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="call-mini-bar-mute"
              aria-pressed={!call().micEnabled}
              aria-label={call().micEnabled ? i18n.t("calls.ui.mute") : i18n.t("calls.ui.unmute")}
              title={call().micEnabled ? i18n.t("calls.ui.mute") : i18n.t("calls.ui.unmute")}
              class="flex h-7 w-7 items-center justify-center rounded-full text-text-secondary hover:bg-surface-hover"
              onClick={() => void callsStore()?.setMicrophoneEnabled(!call().micEnabled)}
            >
              <Show when={call().micEnabled} fallback={<MicOff size={14} />}>
                <Mic size={14} />
              </Show>
            </button>
            <button
              type="button"
              data-testid="call-mini-bar-back"
              class="rounded-md px-2 py-0.5 text-[12px] font-medium text-accent hover:bg-surface-hover"
              onClick={() => openCallThread(call().threadId, threadName(call().threadId))}
            >
              {i18n.t("calls.ui.backToCall")}
            </button>
            <button
              type="button"
              data-testid="call-mini-bar-leave"
              aria-label={i18n.t("calls.ui.leave")}
              title={i18n.t("calls.ui.leave")}
              class="flex h-7 w-7 items-center justify-center rounded-full bg-danger text-white"
              onClick={() => void callsStore()?.leave()}
            >
              <PhoneOff size={13} />
            </button>
          </div>
        </section>
      )}
    </Show>
  )
}
