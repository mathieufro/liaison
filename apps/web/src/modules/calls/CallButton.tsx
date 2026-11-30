// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE THREAD HEADER'S CALL BUTTON (spec C4, S1, S3, D24). Hidden while the
// org cannot call (capability), on a thread that cannot hold a call (an agent
// DM, a sub-run or routine thread: `canCallThread`), and while this device is
// already in this thread's call (the panel below the header is the call then).
//
// 1:1: Call rings the other person. Group: Call starts the call and rings
// nobody (the others see the "Call in progress, Join" bar); the chevron
// beside it opens "Ring…", which starts the call and rings the people picked.
// A call already running here makes the press a join (the server answers a
// start on a live call's thread with that call).

import { Phone } from "lucide-solid"
import { type Component, Show } from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { RingPicker } from "./RingPicker"
import { callsCapability, callsStore, isInCallOnThread } from "./store"
import { canCallThread, isGroupThread, liveCallOnThread, otherHumans } from "./thread-calls"

interface CallButtonProps {
  threadId: string
  threadType?: string
  /** A hidden anchor thread (an entity's discussion): never callable. */
  threadHidden?: boolean
  participants: Array<{ id: string; name: string; participantType?: "user" | "agent" }>
  currentUserId: string
  /** The phone thread bar (F4): an icon-only 44 px tap target. */
  phone?: boolean
}

export const CallButton: Component<CallButtonProps> = (props) => {
  const i18n = useI18n()
  const thread = () => ({
    type: props.threadType,
    hiddenFromList: props.threadHidden,
    participants: props.participants,
  })
  const visible = () =>
    callsStore() !== null &&
    callsCapability()?.available === true &&
    canCallThread(thread(), props.currentUserId) &&
    !isInCallOnThread(props.threadId)
  const group = () => isGroupThread(thread(), props.currentUserId)
  const others = () => otherHumans(props.participants, props.currentUserId)
  const live = () => liveCallOnThread(props.threadId)

  const label = () => {
    if (live()) return i18n.t("calls.ui.joinCall")
    if (group()) return i18n.t("calls.ui.callGroup")
    return i18n.t("calls.ui.callPerson", { name: others()[0]?.name ?? "" })
  }
  const start = (ring?: string[]) => callsStore()?.startCall(props.threadId, ring)

  return (
    <Show when={visible()}>
      <div data-testid="call-button-group" class="flex items-center">
        <button
          type="button"
          data-testid="call-button"
          data-call-kind={group() ? "group" : "direct"}
          aria-label={label()}
          title={label()}
          class="flex items-center gap-1 rounded-md text-text-secondary transition-colors hover:bg-surface-hover hover:text-text"
          classList={{
            "h-7 px-2 text-[12px]": !props.phone,
            "min-h-11 min-w-11 justify-center": props.phone,
            "rounded-r-none pr-1": group() && !live() && !props.phone,
          }}
          onClick={() => void start()}
        >
          <Phone size={props.phone ? 20 : 14} />
          <Show when={!props.phone}>
            <span>{live() ? i18n.t("calls.ui.join") : i18n.t("calls.ui.call")}</span>
          </Show>
        </button>
        <Show when={group() && !live()}>
          <RingPicker
            testid="call-ring-picker"
            variant="chevron"
            candidates={others().map((p) => ({ id: p.id, name: p.name }))}
            actionLabel={i18n.t("calls.ui.ringStartAndRing")}
            onRing={(ids) => start(ids)}
          />
        </Show>
      </div>
    </Show>
  )
}
