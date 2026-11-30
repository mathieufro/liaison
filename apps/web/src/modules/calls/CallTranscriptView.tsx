// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A CALL'S TRANSCRIPT, in a tab (D38, CH-CALL-CARD): opened from the call
// card's "Transcript" button by a call member, read from
// `GET /api/calls/:id/transcript` (call members only, the same gate as the
// summary; no Knowledge scope needed). A guest's words are marked as such.
// Everyone else reads why there is nothing to show.

import { type Component, createResource, For, Match, Switch } from "solid-js"
import { ApiError } from "~/lib/api-error"
import { useI18n } from "~/modules/i18n/i18n-context"
import { useApi } from "~/modules/shell/ApiContext"
import { fetchCallTranscript } from "./calls-api"
import type { CallTranscriptView as TranscriptData } from "./types"

type Loaded = TranscriptData | "not_member" | "none"

const CallTranscriptView: Component<{ entityId: string }> = (props) => {
  const i18n = useI18n()
  const api = useApi()
  const [data] = createResource(
    () => props.entityId,
    async (callId): Promise<Loaded> => {
      try {
        return await fetchCallTranscript(api, callId)
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) return "not_member"
        if (err instanceof ApiError && err.status === 404) return "none"
        throw err
      }
    },
  )
  const view = () => {
    const d = data.state === "ready" ? data() : undefined
    return d && typeof d === "object" ? d : null
  }
  const time = (at: string) => {
    const d = new Date(at)
    return Number.isNaN(d.getTime())
      ? ""
      : d.toLocaleTimeString(i18n.locale(), { hour: "2-digit", minute: "2-digit" })
  }

  return (
    <div data-testid="call-transcript" class="h-full overflow-y-auto px-6 py-5">
      <h1 class="mb-4 text-[16px] font-semibold text-text">{i18n.t("calls.ui.transcriptTitle")}</h1>
      <Switch>
        <Match when={data.loading}>
          <p data-testid="call-transcript-loading" class="text-[13px] text-text-tertiary">
            {i18n.t("calls.ui.transcriptLoading")}
          </p>
        </Match>
        <Match when={data.error}>
          <p data-testid="call-transcript-error" class="text-[13px] text-text-tertiary">
            {i18n.t("calls.ui.transcriptFailed")}
          </p>
        </Match>
        <Match when={data.state === "ready" && data() === "not_member"}>
          <p data-testid="call-transcript-members-only" class="text-[13px] text-text-tertiary">
            {i18n.t("calls.ui.transcriptMembersOnly")}
          </p>
        </Match>
        <Match when={(data.state === "ready" && data() === "none") || view()?.lines.length === 0}>
          <p data-testid="call-transcript-empty" class="text-[13px] text-text-tertiary">
            {i18n.t("calls.ui.transcriptEmpty")}
          </p>
        </Match>
        <Match when={view()}>
          {(v) => (
            <ol class="flex max-w-3xl flex-col gap-3">
              <For each={v().lines}>
                {(line) => (
                  <li data-testid="call-transcript-line" data-guest={line.guest ? "true" : "false"}>
                    <div class="flex items-baseline gap-2">
                      <span class="text-[12.5px] font-medium text-text">{line.speaker}</span>
                      {line.guest ? (
                        <span
                          data-testid="call-transcript-guest"
                          class="rounded bg-surface-hover px-1 text-[10.5px] text-text-secondary"
                        >
                          {i18n.t("calls.ui.transcriptGuest")}
                        </span>
                      ) : null}
                      <span class="text-[11px] tabular-nums text-text-tertiary">
                        {time(line.at)}
                      </span>
                    </div>
                    <p class="whitespace-pre-line text-[13px] text-text">{line.text}</p>
                  </li>
                )}
              </For>
            </ol>
          )}
        </Match>
      </Switch>
    </div>
  )
}

export default CallTranscriptView
