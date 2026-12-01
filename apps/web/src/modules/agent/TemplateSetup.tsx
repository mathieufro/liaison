// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A routine template's setup, opened in place by its Enable button: the same
// choices the agent's `enable_routine_template` takes (its time, and for Deal
// follow-ups the quiet days and the pipeline), and what it would do with them,
// in the words of the agent's approval card (who approves, what it skips today
// and why). Nothing is turned on until "Turn on".

import { type Component, createResource, createSignal, For, Show } from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { useApi } from "~/modules/shell/ApiContext"
import {
  enableRoutineTemplate,
  previewRoutineTemplate,
  type RoutineTemplateRow,
  type TemplateChoices,
} from "./routines-store"

interface Props {
  template: RoutineTemplateRow
  onDone: () => void
  onCancel: () => void
}

/** The viewer's own zone: a 08:00 run is their 08:00. */
function browserTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

const TemplateSetup: Component<Props> = (props) => {
  const api = useApi()
  const i18n = useI18n()
  // The choices come with the first preview; until a person changes one, the template's own.
  const [time, setTime] = createSignal<string | null>(null)
  const [quietDays, setQuietDays] = createSignal<number | null>(null)
  const [pipelineId, setPipelineId] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [failed, setFailed] = createSignal<string | null>(null)

  const choices = (): TemplateChoices => {
    const tz = browserTimezone()
    const t = time()
    const q = quietDays()
    return {
      ...(t ? { time: t } : {}),
      ...(props.template.kind === "recurring" && tz ? { timezone: tz } : {}),
      ...(q !== null ? { quietDays: q } : {}),
      ...(pipelineId() ? { pipelineId: pipelineId() } : {}),
    }
  }

  const [preview] = createResource(choices, (c) =>
    previewRoutineTemplate(api, props.template.appName, props.template.templateKey, c).catch(
      () => null,
    ),
  )
  const fields = () => preview.latest?.setup ?? []
  const has = (key: string) => fields().some((f) => f.key === key)
  const defaultOf = (key: "time" | "quietDays") => {
    const f = fields().find((x) => x.key === key)
    return f && "default" in f ? f.default : null
  }
  const shownTime = () => time() ?? (defaultOf("time") as string | null) ?? ""
  const shownQuietDays = () => quietDays() ?? (defaultOf("quietDays") as number | null) ?? 7
  /** What Turn on sends: the template's defaults made explicit, so the routine is what was shown. */
  const finalChoices = (): TemplateChoices => ({
    ...choices(),
    ...(has("time") && shownTime() ? { time: shownTime() } : {}),
    ...(has("quietDays") ? { quietDays: shownQuietDays() } : {}),
  })

  async function turnOn() {
    setBusy(true)
    setFailed(null)
    try {
      await enableRoutineTemplate(
        api,
        props.template.appName,
        props.template.templateKey,
        finalChoices(),
      )
      props.onDone()
    } catch (err) {
      setFailed(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const key = () => `${props.template.appName}-${props.template.templateKey}`
  const inputClass =
    "rounded-md border border-border-subtle bg-surface px-2 py-1 text-[12px] text-text"

  return (
    <div
      data-testid={`routine-template-setup-${key()}`}
      class="flex flex-col gap-3 border-b border-border-subtle bg-bg-subtle px-4 py-3"
    >
      <div class="flex flex-wrap items-end gap-3">
        <Show when={has("time")}>
          <label class="flex flex-col gap-1 text-[11px] text-text-secondary">
            {i18n.t("kernel.agents.templateSetupTime")}
            <input
              type="time"
              data-testid={`routine-template-setup-time-${key()}`}
              class={inputClass}
              value={shownTime()}
              onChange={(e) => setTime(e.currentTarget.value)}
            />
          </label>
        </Show>
        <Show when={has("quietDays")}>
          <label class="flex flex-col gap-1 text-[11px] text-text-secondary">
            {i18n.t("kernel.agents.templateSetupQuietDays")}
            <input
              type="number"
              min="1"
              max="365"
              data-testid={`routine-template-setup-quiet-days-${key()}`}
              class={`${inputClass} w-20`}
              value={shownQuietDays()}
              onChange={(e) => {
                const n = Number.parseInt(e.currentTarget.value, 10)
                if (Number.isInteger(n) && n >= 1 && n <= 365) setQuietDays(n)
              }}
            />
          </label>
        </Show>
        <Show when={has("pipelineId")}>
          <label class="flex flex-col gap-1 text-[11px] text-text-secondary">
            {i18n.t("kernel.agents.templateSetupPipeline")}
            <select
              data-testid={`routine-template-setup-pipeline-${key()}`}
              class={inputClass}
              value={pipelineId()}
              onChange={(e) => setPipelineId(e.currentTarget.value)}
            >
              <option value="">{i18n.t("kernel.agents.templateSetupAllPipelines")}</option>
              <For each={preview.latest?.pipelines ?? []}>
                {(p) => <option value={p.id}>{p.name}</option>}
              </For>
            </select>
          </label>
        </Show>
      </div>
      <Show
        when={preview.latest?.card}
        fallback={
          <p class="text-[12px] text-text-tertiary">
            {i18n.t("kernel.agents.templateSetupLoading")}
          </p>
        }
      >
        {(p) => (
          <div data-testid={`routine-template-setup-card-${key()}`} class="text-[12px] text-text">
            <div class="font-medium">{p().title}</div>
            <Show when={p().subtitle}>
              <div class="text-text-secondary">{p().subtitle}</div>
            </Show>
            <ul class="mt-1 list-disc space-y-0.5 pl-4 text-text-secondary">
              <For each={p().lines}>{(line) => <li>{line}</li>}</For>
            </ul>
          </div>
        )}
      </Show>
      <Show when={failed()}>
        {(message) => (
          <p data-testid={`routine-template-setup-error-${key()}`} class="text-[12px] text-danger">
            {i18n.t("kernel.agents.templateSetupFailed", { message: message() })}
          </p>
        )}
      </Show>
      <div class="flex gap-2">
        <button
          type="button"
          data-testid={`routine-template-setup-turn-on-${key()}`}
          disabled={busy() || preview.loading}
          onClick={() => void turnOn()}
          class="rounded-md border border-accent bg-accent-glow px-2 py-1 text-[11px] text-accent hover:opacity-80 disabled:opacity-50"
        >
          {i18n.t("kernel.agents.templateSetupTurnOn")}
        </button>
        <button
          type="button"
          data-testid={`routine-template-setup-cancel-${key()}`}
          onClick={() => props.onCancel()}
          class="rounded-md border border-border-subtle px-2 py-1 text-[11px] text-text-secondary hover:opacity-80"
        >
          {i18n.t("kernel.agents.templateSetupCancel")}
        </button>
      </div>
    </div>
  )
}

export default TemplateSetup
