// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DhlConnectionDetails: the DHL Express card of the settings page's "Carriers" section (custom
// block, under the kernel's connections block that connects, replaces and disconnects the key).
// State first, in words: the environment (a badge that says Test or Production, never color
// alone), the account by its last four digits, whether the key was checked, today's API allowance
// with the paused state and its resume time, the "Enabled for quotes" switch (only while Boxtal is
// connected too: with DHL alone there is nothing to choose), and what disconnecting does to the
// shipments still in transit. Nothing at all while DHL is not connected: the connections block
// above already offers Connect. Reads `dhl_connection_status` (no DHL call). This card is DHL's
// whole status: the connections block above carries no status line of its own, so nothing about
// DHL sits between the Boxtal and DHL key lists unnamed.

import { app } from "@liaison/host"
import { type Component, createEffect, createSignal, Show } from "solid-js"
import { tr } from "./i18n"

interface DhlStatus {
  environment: "test" | "production"
  account_hint: string
  state: "active" | "error"
  state_message: string | null
  checked: boolean
  last_checked_at: string | null
  quota: { used: number; per_day: number; exhausted_until: string | null; rates_paused: boolean }
  enabled_for_quotes: boolean
  boxtal_connected: boolean
  live_shipments: number
}

type Read = { kind: "connected"; status: DhlStatus } | { kind: "none" } | { kind: "unavailable" }

function isStatus(v: unknown): v is DhlStatus {
  if (typeof v !== "object" || v === null) return false
  return typeof Reflect.get(v, "account_hint") === "string" && "quota" in v
}

async function readStatus(): Promise<Read> {
  try {
    const res: unknown = await app.invokeTool("dhl_connection_status", {})
    if (isStatus(res)) return { kind: "connected", status: res }
    // `dhl_not_connected` rides back as an answer ({error}), not a failure: draw nothing.
    return { kind: "none" }
  } catch {
    return { kind: "unavailable" }
  }
}

/** "just now", "12 min ago", "2 h ago", "3 days ago". */
export function relativeAgo(iso: string, nowMs: number): string {
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return ""
  const minutes = Math.max(0, Math.round((nowMs - at) / 60_000))
  if (minutes < 1) return tr("just now")
  if (minutes < 60) return tr("{{count}} min ago", { count: minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return tr("{{count}} h ago", { count: hours })
  const days = Math.round(hours / 24)
  return days === 1 ? tr("yesterday") : tr("{{count}} days ago", { count: days })
}

function checkedLine(s: DhlStatus, nowMs: number): { text: string; warn: boolean } {
  if (s.state === "error") {
    return {
      text: tr("Needs attention: {{reason}}", {
        reason: s.state_message ?? tr("DHL refused the key"),
      }),
      warn: true,
    }
  }
  if (!s.checked) {
    return {
      text: tr("Not checked yet: set the ship-from address; the first quote checks the key"),
      warn: true,
    }
  }
  if (!s.last_checked_at) return { text: tr("Key checked when saved"), warn: false }
  return {
    text: tr("Key checked {{when}}", { when: relativeAgo(s.last_checked_at, nowMs) }),
    warn: false,
  }
}

const Line: Component<{ testid: string; warn?: boolean; children: string }> = (props) => (
  <p
    data-testid={props.testid}
    class={`text-[12.5px] ${props.warn ? "text-warning" : "text-text-secondary"}`}
  >
    {props.children}
  </p>
)

export const DhlConnectionDetails: Component<{ now?: () => number }> = (props) => {
  const now = () => (props.now ? props.now() : Date.now())
  const [read] = app.createResource(readStatus)
  const [enabled, setEnabled] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [toggleError, setToggleError] = createSignal<string | null>(null)

  const status = (): DhlStatus | null => {
    const r = read()
    return r?.kind === "connected" ? r.status : null
  }
  createEffect(() => {
    const s = status()
    if (s) setEnabled(s.enabled_for_quotes)
  })

  async function toggle(): Promise<void> {
    if (saving()) return
    const next = !enabled()
    setEnabled(next)
    setSaving(true)
    setToggleError(null)
    try {
      await app.invokeTool("settings_dhl_set", {
        backends_enabled: next ? ["boxtal", "dhl_express"] : ["boxtal"],
      })
    } catch (err) {
      setEnabled(!next)
      const reason = err instanceof Error && err.message ? err.message : tr("try again")
      setToggleError(tr("Could not save: {{reason}}", { reason }))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Show when={read()?.kind === "unavailable"}>
        <p data-testid="boxtal-dhl-card-unavailable" class="text-[12.5px] text-text-secondary">
          {tr("The DHL Express details could not be read. Reload the page to try again.")}
        </p>
      </Show>
      <Show when={status()}>
        {(s) => {
          const q = () => s().quota
          const pct = () =>
            q().per_day > 0 ? Math.min(100, Math.round((q().used / q().per_day) * 100)) : 0
          const checked = () => checkedLine(s(), now())
          return (
            <section
              data-testid="boxtal-dhl-card"
              aria-label={tr("DHL Express account")}
              class="flex flex-col gap-3 rounded-md border border-border-subtle px-4 py-3"
            >
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-[13px] font-medium text-text">{tr("DHL Express")}</span>
                <span
                  data-testid="boxtal-dhl-card-environment"
                  class={
                    s().environment === "test"
                      ? "rounded-sm border border-warning-border bg-warning-glow/40 px-1.5 text-[11px] font-medium text-warning"
                      : "rounded-sm border border-border-subtle px-1.5 text-[11px] text-text-secondary"
                  }
                >
                  {s().environment === "test" ? tr("Test") : tr("Production")}
                </span>
                <span
                  data-testid="boxtal-dhl-card-account"
                  class="text-[12.5px] text-text-secondary tabular-nums"
                >
                  {s().account_hint.startsWith("ending ")
                    ? tr("Account ending {{digits}}", {
                        digits: s().account_hint.replace(/^\D+/, ""),
                      })
                    : tr("Account number hidden")}
                </span>
              </div>

              <Show when={s().environment === "test"}>
                <Line testid="boxtal-dhl-card-test-note" warn>
                  {tr("Test environment: shipments are not tracked there")}
                </Line>
              </Show>

              <Line testid="boxtal-dhl-card-checked" warn={checked().warn}>
                {checked().text}
              </Line>

              <div data-testid="boxtal-dhl-card-usage" class="flex flex-col gap-1">
                <div class="flex items-baseline justify-between gap-2 text-[12.5px]">
                  <span class="text-text-secondary tabular-nums">
                    {tr("{{used}} of {{total}} DHL API calls today", {
                      used: q().used,
                      total: q().per_day,
                    })}
                  </span>
                </div>
                {/* biome-ignore lint/a11y/useSemanticElements: a styled bar; <meter> cannot take the app's tokens across browsers */}
                <div
                  role="meter"
                  aria-label={tr("DHL API calls today")}
                  aria-valuemin={0}
                  aria-valuemax={q().per_day}
                  aria-valuenow={q().used}
                  class="h-1.5 w-full overflow-hidden rounded-full bg-border-subtle"
                >
                  <div
                    class={`h-full rounded-full ${q().rates_paused ? "bg-warning" : "bg-accent"}`}
                    style={{ width: `${pct()}%` }}
                  />
                </div>
                <Show when={q().rates_paused && q().exhausted_until}>
                  {(until) => (
                    <span class="text-[12px] text-warning">
                      {tr("DHL rates paused until {{time}} UTC: today's allowance is used", {
                        time: until().slice(11, 16),
                      })}
                    </span>
                  )}
                </Show>
              </div>

              <Show when={s().boxtal_connected}>
                <div class="flex flex-col gap-1">
                  <div class="flex items-center justify-between gap-3">
                    <span id="boxtal-dhl-quotes-label" class="text-[12.5px] text-text">
                      {tr("Enabled for quotes")}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      data-testid="boxtal-dhl-card-toggle"
                      aria-labelledby="boxtal-dhl-quotes-label"
                      aria-checked={enabled()}
                      disabled={saving()}
                      onClick={() => void toggle()}
                      class={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60 ${enabled() ? "bg-accent" : "bg-border"}`}
                    >
                      <span
                        class={`inline-block h-4 w-4 rounded-full bg-surface shadow transition-transform ${enabled() ? "translate-x-4" : "translate-x-0.5"}`}
                      />
                    </button>
                  </div>
                  <span class="text-[12px] text-text-tertiary">
                    {enabled()
                      ? tr("Quotes compare DHL Express direct with Boxtal's offers")
                      : tr(
                          "Quotes come from Boxtal only; DHL shipments already bought stay tracked",
                        )}
                  </span>
                  <Show when={toggleError()}>
                    {(msg) => (
                      <span
                        data-testid="boxtal-dhl-card-toggle-error"
                        role="alert"
                        class="text-[12px] text-warning"
                      >
                        {msg()}
                      </span>
                    )}
                  </Show>
                </div>
              </Show>

              <Show when={s().live_shipments > 0}>
                <Line testid="boxtal-dhl-card-live">
                  {s().live_shipments === 1
                    ? tr(
                        "1 DHL shipment is in transit: disconnecting pauses its tracking. Nothing is deleted.",
                      )
                    : tr(
                        "{{count}} DHL shipments are in transit: disconnecting pauses their tracking. Nothing is deleted.",
                        { count: s().live_shipments },
                      )}
                </Line>
              </Show>
            </section>
          )
        }}
      </Show>
    </>
  )
}
