// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "RING…" (D24, S3): pick the human members of a group thread to ring. The
// candidates are the thread's own human members, the only people the server
// lets a call ring (service.ts `ringUsers`): filtered by name, several picked
// at once, rung with one press. Agents are never listed (CH-CALL-RING).

import { Check, ChevronDown, Search } from "lucide-solid"
import { type Component, createSignal, For, Show } from "solid-js"
import { foldName } from "~/lib/name-collision"
import { useI18n } from "~/modules/i18n/i18n-context"
import { avatarColors } from "~/ui/avatar-palette"
import { FloatingPanel } from "~/ui/FloatingPanel"

export interface RingCandidate {
  id: string
  name: string
}

interface RingPickerProps {
  /** People who can be rung (human thread members, not the reader). */
  candidates: RingCandidate[]
  /** The press: ring these people. */
  onRing: (userIds: string[]) => void | Promise<void>
  /** The confirm button's words (Ring, or Call and ring). */
  actionLabel: string
  testid: string
  /** The trigger: a "Ring…" label, else a chevron beside the Call button. */
  variant: "label" | "chevron"
}

export const RingPicker: Component<RingPickerProps> = (props) => {
  const i18n = useI18n()
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set())

  const shown = () => {
    const q = foldName(query().trim())
    return q ? props.candidates.filter((c) => foldName(c.name).includes(q)) : props.candidates
  }
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setQuery("")
      setPicked(new Set<string>())
    }
  }
  const confirm = async () => {
    const ids = [...picked()]
    if (ids.length === 0) return
    onOpenChange(false)
    await props.onRing(ids)
  }

  return (
    <FloatingPanel open={open()} onOpenChange={onOpenChange}>
      <FloatingPanel.Trigger
        data-testid={`${props.testid}-trigger`}
        aria-label={props.variant === "chevron" ? i18n.t("calls.ui.moreCallOptions") : undefined}
        title={props.variant === "chevron" ? i18n.t("calls.ui.moreCallOptions") : undefined}
        class={
          props.variant === "chevron"
            ? "flex h-7 w-5 items-center justify-center rounded-r-md text-text-tertiary transition-colors hover:bg-surface-hover hover:text-text-secondary"
            : "flex h-7 items-center rounded-md px-2 text-[12px] text-text-secondary transition-colors hover:bg-surface-hover"
        }
      >
        <Show when={props.variant === "chevron"} fallback={i18n.t("calls.ui.ringMenu")}>
          <ChevronDown size={12} />
        </Show>
      </FloatingPanel.Trigger>
      <FloatingPanel.Content class="w-64 p-2">
        <div data-testid={props.testid} class="flex flex-col gap-1.5">
          <p class="px-1 text-[11.5px] font-medium text-text-secondary">
            {i18n.t("calls.ui.ringPickerTitle")}
          </p>
          <div class="flex items-center gap-1.5 rounded-md border border-border-subtle bg-surface px-2 py-1.5">
            <Search size={12} class="shrink-0 text-text-tertiary" />
            <input
              type="text"
              data-testid={`${props.testid}-filter`}
              placeholder={i18n.t("calls.ui.ringPickerFilter")}
              aria-label={i18n.t("calls.ui.ringPickerFilter")}
              class="w-full bg-transparent text-[12px] text-text outline-none placeholder:text-text-tertiary"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          </div>
          <div class="max-h-48 overflow-y-auto">
            <For
              each={shown()}
              fallback={
                <p class="px-2 py-1.5 text-[11px] text-text-tertiary">
                  {i18n.t("calls.ui.ringPickerEmpty")}
                </p>
              }
            >
              {(c) => (
                <label class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus-within:bg-surface-hover hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    data-testid={`${props.testid}-option-${c.id}`}
                    class="sr-only"
                    checked={picked().has(c.id)}
                    onChange={() => toggle(c.id)}
                  />
                  <span
                    class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium"
                    style={{
                      "background-color": avatarColors(c.id).bg,
                      color: avatarColors(c.id).text,
                    }}
                  >
                    {c.name.charAt(0)}
                  </span>
                  <span class="min-w-0 flex-1 truncate text-[12px] text-text">{c.name}</span>
                  <Show when={picked().has(c.id)}>
                    <Check size={12} class="shrink-0 text-accent" />
                  </Show>
                </label>
              )}
            </For>
          </div>
          <button
            type="button"
            data-testid={`${props.testid}-confirm`}
            disabled={picked().size === 0}
            class="rounded-md bg-accent px-2 py-1 text-[12px] text-accent-foreground disabled:opacity-50"
            onClick={() => void confirm()}
          >
            {props.actionLabel}
          </button>
        </div>
      </FloatingPanel.Content>
    </FloatingPanel>
  )
}
