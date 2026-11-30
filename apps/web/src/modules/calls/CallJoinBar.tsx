// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "CALL IN PROGRESS, JOIN" (CH-CALL-GROUP-BAR, S3, D10). In a group thread
// whose call runs without this device: who is in it and Join. Quiet by
// design: no sound and nothing of the call's content. Joining presses start
// on the thread, which the server answers with the running call.

import { Phone } from "lucide-solid"
import { type Component, Show } from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { AvatarStack } from "~/ui/AvatarStack"
import { callsCapability, callsStore, isInCallOnThread } from "./store"
import { canCallThread, isGroupThread, liveCallOnThread } from "./thread-calls"

interface CallJoinBarProps {
  threadId: string
  threadType?: string
  /** A hidden anchor thread (an entity's discussion): never callable. */
  threadHidden?: boolean
  participants: Array<{
    id: string
    name: string
    avatarUrl: string | null
    participantType?: "user" | "agent"
  }>
  currentUserId: string
}

export const CallJoinBar: Component<CallJoinBarProps> = (props) => {
  const i18n = useI18n()
  const thread = () => ({
    type: props.threadType,
    hiddenFromList: props.threadHidden,
    participants: props.participants,
  })
  const live = () => liveCallOnThread(props.threadId)
  const visible = () =>
    callsStore() !== null &&
    callsCapability()?.available === true &&
    canCallThread(thread(), props.currentUserId) &&
    isGroupThread(thread(), props.currentUserId) &&
    live() !== null &&
    !isInCallOnThread(props.threadId)
  const inCall = () => {
    const ids = new Set(live()?.participantIds ?? [])
    return props.participants.filter((p) => ids.has(p.id))
  }

  return (
    <Show when={visible()}>
      <div
        data-testid="call-join-bar"
        class="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-surface px-4 py-1.5"
      >
        <Phone size={13} class="shrink-0 text-success" />
        <span class="text-[12.5px] font-medium text-text">{i18n.t("calls.ui.inProgress")}</span>
        <Show when={inCall().length > 0}>
          <AvatarStack users={inCall()} size="sm" />
          <span
            data-testid="call-join-bar-people"
            class="min-w-0 truncate text-[12px] text-text-secondary"
          >
            {i18n.t("calls.ui.inCallWith", {
              names: inCall()
                .map((p) => p.name)
                .join(", "),
            })}
          </span>
        </Show>
        <button
          type="button"
          data-testid="call-join-bar-join"
          class="ml-auto rounded-md bg-accent px-3 py-1 text-[12px] font-medium text-accent-foreground"
          onClick={() => void callsStore()?.startCall(props.threadId)}
        >
          {i18n.t("calls.ui.join")}
        </button>
      </div>
    </Show>
  )
}
