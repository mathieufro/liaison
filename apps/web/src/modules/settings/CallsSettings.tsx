// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Workspace > Calls (CH-CALL-SETTINGS, S20, D14, D23): calls on or off for the
// organisation, the media server's health with the reason and how to fix it,
// transcripts on by default, the transcription model (the one dictation uses,
// set in AI > Models: linked, never repeated here), why transcripts are off,
// and "Phones will not ring" when the server has no APNs or FCM credentials.
// Everything comes from `GET /api/settings/calls`; a change PATCHes it and
// shows what the server answered.

import { A } from "@solidjs/router"
import { type Component, createResource, createSignal, For, Show } from "solid-js"
import { fetchCallSettings, patchCallSettings } from "~/modules/calls/calls-api"
import type { CallSettingsView } from "~/modules/calls/types"
import { useI18n } from "~/modules/i18n/i18n-context"
import { useApi } from "~/modules/shell/ApiContext"
import { addToast } from "~/modules/shell/toast-store"
import { Switch } from "~/ui/Switch"
import { SettingsPageHeader, SettingsPageSection } from "./SettingsPageParts"

/** The self-hosting page's media server section. */
export const CALLS_DOCS_URL =
  "https://github.com/liaison-sh/liaison/blob/main/docs/self-hosting/calls.md"

const CallsSettings: Component = () => {
  const i18n = useI18n()
  const api = useApi()
  const [view, { mutate }] = createResource(() => fetchCallSettings(api))
  const [saving, setSaving] = createSignal(false)

  async function change(patch: { enabled?: boolean; transcriptionDefault?: boolean }) {
    if (saving()) return
    setSaving(true)
    try {
      mutate(await patchCallSettings(api, patch))
    } catch {
      addToast({ message: i18n.t("calls.settings.saveFailed"), type: "error" })
    } finally {
      setSaving(false)
    }
  }

  const healthLine = (v: CallSettingsView) => {
    if (v.available) return i18n.t("calls.settings.healthOk")
    switch (v.reason) {
      case "not_configured":
        return i18n.t("calls.settings.healthNotConfigured")
      case "needs_tls":
        return i18n.t("calls.settings.healthNeedsTls")
      case "media_server_unhealthy":
        return i18n.t("calls.settings.healthUnhealthy", {
          reason: v.healthReason ?? i18n.t("calls.settings.healthReasonUnknown"),
        })
      case "health_unknown":
        return i18n.t("calls.settings.healthUnknown")
      case "disabled_by_admin":
        return i18n.t("calls.settings.healthDisabled")
      default:
        return i18n.t("calls.settings.healthUnknown")
    }
  }
  const serverDown = (v: CallSettingsView) => !v.available && v.reason !== "disabled_by_admin"
  const phonesSilent = (v: CallSettingsView) => !v.ringing.apns && !v.ringing.fcm
  const reasonKey = {
    off_by_default: "calls.settings.transcriptOffDefault",
    no_transcription_model: "calls.settings.transcriptNoModel",
    knowledge_app_off: "calls.settings.transcriptNoKnowledge",
  } as const

  return (
    <div data-testid="calls-settings-page">
      <SettingsPageHeader
        title={i18n.t("calls.settings.title")}
        intro={i18n.t("calls.settings.intro")}
      />
      <Show when={view.error}>
        <p data-testid="calls-settings-load-failed" class="text-[13px] text-text-secondary">
          {i18n.t("calls.settings.loadFailed")}
        </p>
      </Show>
      <Show when={view()}>
        {(v) => (
          <>
            <SettingsPageSection
              data-testid="calls-settings-section-calls"
              title={i18n.t("calls.settings.callsTitle")}
              scope="org"
            >
              <div class="flex items-center justify-between gap-4">
                <span class="text-sm text-text">{i18n.t("calls.settings.enabled")}</span>
                <Switch
                  data-testid="calls-settings-enabled"
                  checked={v().settings.enabled}
                  disabled={saving()}
                  label={i18n.t("calls.settings.enabled")}
                  onChange={(next) => void change({ enabled: next })}
                />
              </div>
              <div
                data-testid="calls-settings-health"
                data-health={v().available ? "ok" : (v().reason ?? "unknown")}
                class="mt-3 flex flex-col gap-1"
              >
                <p class="text-[13px] text-text-secondary">{healthLine(v())}</p>
                <Show when={serverDown(v())}>
                  <a
                    href={CALLS_DOCS_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="calls-settings-docs"
                    class="self-start text-xs underline"
                  >
                    {i18n.t("calls.settings.docsLink")}
                  </a>
                </Show>
              </div>
              <Show when={phonesSilent(v())}>
                <p
                  data-testid="calls-settings-no-push"
                  class="mt-3 text-[13px] text-text-secondary"
                >
                  {i18n.t("calls.settings.phonesWillNotRing")}
                </p>
              </Show>
            </SettingsPageSection>
            <SettingsPageSection
              data-testid="calls-settings-section-transcripts"
              title={i18n.t("calls.settings.transcriptsTitle")}
              description={i18n.t("calls.settings.transcriptsHelp")}
              scope="org"
            >
              <div class="flex items-center justify-between gap-4">
                <span class="text-sm text-text">
                  {i18n.t("calls.settings.transcriptionDefault")}
                </span>
                <Switch
                  data-testid="calls-settings-transcription-default"
                  checked={v().settings.transcriptionDefault}
                  disabled={saving()}
                  label={i18n.t("calls.settings.transcriptionDefault")}
                  onChange={(next) => void change({ transcriptionDefault: next })}
                />
              </div>
              <p class="mt-3 text-[13px] text-text-secondary">
                {i18n.t("calls.settings.modelHelp")}{" "}
                <A
                  href="/settings/ai-models"
                  data-testid="calls-settings-model-link"
                  class="underline"
                >
                  {i18n.t("calls.settings.modelLink")}
                </A>
              </p>
              <Show
                when={v().transcription.reasons.filter((r) => r !== "off_by_default").length > 0}
              >
                <ul
                  data-testid="calls-settings-transcript-reasons"
                  class="mt-2 flex flex-col gap-1"
                >
                  <For each={v().transcription.reasons.filter((r) => r !== "off_by_default")}>
                    {(r) => (
                      <li
                        data-testid={`calls-settings-transcript-reason-${r}`}
                        class="text-[13px] text-text-secondary"
                      >
                        {i18n.t(reasonKey[r])}
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </SettingsPageSection>
          </>
        )}
      </Show>
    </div>
  )
}

export default CallsSettings
