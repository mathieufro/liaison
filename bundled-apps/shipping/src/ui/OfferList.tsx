// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The offer list: one accessible listbox, drawn as a popover from
// the prep cell's collapsed trigger and inline in the shipment draft. One line per offer, scanned
// the way the reference rate pickers read: price at the right edge in tabular figures, then the
// delivery estimate, then the seller. The disclosure footer says which seller gave no offer and
// why, so a list that is missing a backend never looks complete.
//
// Keyboard: arrow keys, Home and End move, Enter or Space picks, Escape closes the popover and
// gives focus back to its trigger, a letter jumps to the next carrier starting with it.
//
// Bundling rule (kit.tsx): explicit props only, no spread onto a host element.

import { hostLocale } from "@liaison/host"
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js"
import { tr } from "./i18n"
import { CaretIcon, CarrierLogo } from "./icon"
import { cx } from "./kit"
import {
  type BackendErrorView,
  buildOfferLines,
  disclosureLine,
  type OfferLike,
  type OfferLine,
  offerKey,
} from "./offer-list"

let listSeq = 0

const CheckIcon: Component = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M2.5 6.2 5 8.5l4.5-5" />
  </svg>
)

/** A tag's words (literal tr calls, so the French check sees them). */
function tagText(tag: "cheapest" | "fastest"): string {
  return tag === "cheapest" ? tr("Cheapest") : tr("Fastest")
}

export interface OfferOptionsProps<T extends OfferLike> {
  offers: readonly T[]
  selectedKey: string | null
  backendErrors?: readonly BackendErrorView[]
  onPick: (offer: T) => void
  /** Escape (popover only): close and give focus back to the trigger. */
  onEscape?: () => void
  /** Tab out of a popover closes it. */
  onTab?: () => void
  disabled?: boolean
  label: string
  testid: string
  /** Testid of one option; defaults to `<testid>-option-<seller>-<code>`. */
  optionTestid?: (offer: T) => string
  /** Focus the list when it mounts (the popover). */
  autofocus?: boolean
  class?: string
  /** A fixed `now` for tests; the live clock otherwise. */
  now?: Date
  /** The listbox element's id (the popover trigger's `aria-controls`); generated otherwise. */
  id?: string
}

/** The listbox itself, shared by the popover and the inline draft list. */
export function OfferOptions<T extends OfferLike>(props: OfferOptionsProps<T>): JSX.Element {
  const id = props.id ?? `boxtal-offer-list-${++listSeq}`
  const lines = createMemo(() =>
    buildOfferLines(props.offers, props.now ?? new Date(), hostLocale() || "en"),
  )
  const selectedIndex = () => lines().findIndex((l) => l.key === props.selectedKey)
  const [active, setActive] = createSignal(0)
  createEffect(
    on(
      () => [lines(), props.selectedKey] as const,
      () => setActive(Math.max(0, selectedIndex())),
    ),
  )
  const optionId = (i: number) => `${id}-opt-${i}`
  let listEl: HTMLDivElement | undefined
  let typed = ""
  let typedAt = 0

  const scrollActive = (i: number) => {
    const el = listEl?.querySelector<HTMLElement>(`#${optionId(i)}`)
    el?.scrollIntoView?.({ block: "nearest" })
  }
  const move = (i: number) => {
    const n = lines().length
    if (n === 0) return
    const next = Math.min(n - 1, Math.max(0, i))
    setActive(next)
    scrollActive(next)
  }
  const pick = (line: OfferLine<T> | undefined) => {
    if (!line || props.disabled) return
    props.onPick(line.offer)
  }
  const typeAhead = (ch: string) => {
    const now = Date.now()
    typed = now - typedAt > 700 ? ch : typed + ch
    typedAt = now
    const all = lines()
    const start = typed.length === 1 ? active() + 1 : active()
    for (let k = 0; k < all.length; k++) {
      const i = (start + k) % all.length
      if (all[i]?.offer.carrier.toLowerCase().startsWith(typed)) {
        move(i)
        return
      }
    }
  }
  const onKeyDown = (e: KeyboardEvent) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault()
        move(active() + 1)
        return
      case "ArrowUp":
        e.preventDefault()
        move(active() - 1)
        return
      case "Home":
        e.preventDefault()
        move(0)
        return
      case "End":
        e.preventDefault()
        move(lines().length - 1)
        return
      case "Enter":
      case " ":
        e.preventDefault()
        pick(lines()[active()])
        return
      case "Escape":
        if (props.onEscape) {
          e.preventDefault()
          e.stopPropagation()
          props.onEscape()
        }
        return
      case "Tab":
        props.onTab?.()
        return
      default:
        if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
          typeAhead(e.key.toLowerCase())
        }
    }
  }
  if (props.autofocus) {
    queueMicrotask(() => {
      listEl?.focus()
      scrollActive(active())
    })
  }

  const disclosures = () => props.backendErrors ?? []
  return (
    <div class={cx("flex flex-col", props.class)}>
      <div
        ref={listEl}
        id={id}
        role="listbox"
        tabIndex={0}
        aria-label={props.label}
        aria-activedescendant={lines().length > 0 ? optionId(active()) : undefined}
        aria-disabled={props.disabled ? "true" : undefined}
        data-testid={props.testid}
        class="flex flex-col gap-px rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent-tint"
        onKeyDown={onKeyDown}
      >
        <For each={lines()}>
          {(line, i) => {
            const selected = () => line.key === props.selectedKey
            const isActive = () => i() === active()
            const tagsId = `${optionId(i())}-tags`
            return (
              // The listbox keeps the focus and names the active option (aria-activedescendant):
              // an option is not a tab stop, and the list's own keydown picks it (WAI-ARIA listbox).
              // biome-ignore lint/a11y/useFocusableInteractive: option of an activedescendant listbox
              // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox handles Enter and Space
              <div
                id={optionId(i())}
                role="option"
                aria-selected={selected()}
                aria-label={line.label}
                aria-describedby={line.tags.length > 0 ? tagsId : undefined}
                data-testid={
                  props.optionTestid
                    ? props.optionTestid(line.offer)
                    : `${props.testid}-option-${offerKey(line.offer)}`
                }
                data-offer-key={line.key}
                class={cx(
                  "grid cursor-pointer grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-md px-2.5 py-2 text-left transition-colors",
                  isActive() ? "bg-surface-hover" : "",
                  selected() ? "bg-accent-tint" : "",
                  props.disabled ? "cursor-not-allowed opacity-60" : "",
                )}
                onMouseMove={() => setActive(i())}
                onClick={() => {
                  setActive(i())
                  pick(line)
                }}
              >
                <span class="flex h-3.5 w-3.5 items-center justify-center text-accent">
                  <Show when={selected()}>
                    <CheckIcon />
                  </Show>
                </span>
                <span class="flex min-w-0 flex-col gap-1">
                  <span class="flex min-w-0 items-center gap-2">
                    <CarrierLogo
                      carrier={line.offer.carrier}
                      seller={line.seller ?? undefined}
                      class="shrink-0"
                    />
                    <span
                      class="truncate text-[12.5px] font-medium text-text"
                      title={line.title}
                      data-testid={`${props.testid}-service-${offerKey(line.offer)}`}
                    >
                      {line.name}
                    </span>
                  </span>
                  <span class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-text-secondary">
                    <Show when={line.eta}>
                      {(eta) => <span class="whitespace-nowrap">{eta()}</span>}
                    </Show>
                    <span
                      class={cx(
                        "rounded px-1 text-[10.5px] font-medium",
                        line.offer.is_pickup_point
                          ? "bg-warning-glow text-warning"
                          : "bg-surface-hover text-text-secondary",
                      )}
                    >
                      {line.offer.is_pickup_point ? tr("Relay") : tr("Home")}
                    </span>
                    <Show when={line.seller}>
                      {(seller) => (
                        <span
                          class="whitespace-nowrap rounded border border-border-subtle px-1 text-[10.5px] text-text-secondary"
                          data-testid={`${props.testid}-seller-${offerKey(line.offer)}`}
                        >
                          {seller()}
                        </span>
                      )}
                    </Show>
                  </span>
                </span>
                <span class="flex flex-col items-end gap-1">
                  <span class="whitespace-nowrap font-mono text-[12.5px] font-medium tabular-nums text-text">
                    {line.price}
                  </span>
                  <Show when={line.tags.length > 0}>
                    <span id={tagsId} class="flex gap-1">
                      <For each={line.tags}>
                        {(tag) => (
                          <span
                            class={cx(
                              "whitespace-nowrap rounded px-1 text-[10px] font-semibold uppercase tracking-wide",
                              tag === "cheapest"
                                ? "bg-success-glow text-success"
                                : "bg-accent-tint text-accent",
                            )}
                            data-testid={`${props.testid}-tag-${tag}`}
                          >
                            {tagText(tag)}
                          </span>
                        )}
                      </For>
                    </span>
                  </Show>
                </span>
              </div>
            )
          }}
        </For>
      </div>
      <Show when={disclosures().length > 0}>
        <ul
          class="mt-1 flex flex-col gap-1 border-t border-border-subtle px-2.5 pt-2 pb-1 text-[11px] text-text-secondary"
          data-testid={`${props.testid}-disclosure`}
          aria-label={tr("Sellers with no offer")}
        >
          <For each={disclosures()}>
            {(err) => (
              <li class="flex items-start gap-1.5" title={err.message}>
                <span
                  class="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
                  aria-hidden="true"
                />
                <span>{disclosureLine(err)}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  )
}

/**
 * The collapsed trigger plus its popover list (the prep cell). The trigger keeps today's look:
 * the content the caller draws (mark, seller tag) and a caret; it is a real button that names
 * the chosen offer. The popover sits in the top layer when the browser has one, so the grid's
 * scroll box never clips it, and it is placed under the trigger's right edge.
 */
export function OfferPopover<T extends OfferLike>(props: {
  offers: readonly T[]
  selectedKey: string | null
  backendErrors?: readonly BackendErrorView[]
  disabled?: boolean
  testid: string
  triggerLabel: string
  triggerTitle: string
  triggerClass?: string
  children: JSX.Element
  onSelect: (offer: T) => void
  now?: Date
}): JSX.Element {
  const [open, setOpen] = createSignal(false)
  const [pos, setPos] = createSignal<{ top: number; right: number; above: boolean }>({
    top: 0,
    right: 0,
    above: false,
  })
  const listId = `boxtal-offer-popover-list-${++listSeq}`
  let trigger: HTMLButtonElement | undefined
  let pop: HTMLDivElement | undefined

  // Under the trigger when the list fits there (or there is more room below than above), else
  // above it; always clamped inside the viewport, so a row near the bottom of the grid never
  // opens its options off screen. Before the popover is measured its height is the
  // list's cap (min(420px, 70vh)) plus the popover's padding and border.
  const place = () => {
    if (!trigger) return
    const r = trigger.getBoundingClientRect()
    const vw = window.innerWidth || document.documentElement.clientWidth
    const vh = window.innerHeight || document.documentElement.clientHeight
    const measured = pop?.offsetHeight ?? 0
    const h = measured > 0 ? measured : Math.min(420, vh * 0.7) + 10
    const below = vh - r.bottom - 8
    const above = r.top - 8
    const up = below < h && above > below
    const wanted = up ? r.top - 4 - h : r.bottom + 4
    const top = Math.max(8, Math.min(wanted, vh - h - 8))
    setPos({ top, right: Math.max(8, vw - r.right), above: up })
  }
  const close = (refocus: boolean) => {
    if (!open()) return
    setOpen(false)
    if (refocus) trigger?.focus()
  }
  const show = () => {
    if (props.disabled || props.offers.length === 0) return
    place()
    setOpen(true)
  }
  const onDocPointer = (e: PointerEvent) => {
    const t = e.target
    if (!(t instanceof Node)) return
    if (pop?.contains(t) || trigger?.contains(t)) return
    close(false)
  }
  const onViewport = () => place()
  createEffect(() => {
    if (!open()) return
    document.addEventListener("pointerdown", onDocPointer, true)
    window.addEventListener("resize", onViewport)
    window.addEventListener("scroll", onViewport, true)
    const el = pop as (HTMLDivElement & { showPopover?: () => void }) | undefined
    if (el && typeof el.showPopover === "function") {
      try {
        el.showPopover()
      } catch {
        // Already shown, or no top layer: the fixed position still holds.
      }
    }
    // Placed again once the popover has its real height.
    queueMicrotask(place)
    onCleanup(() => {
      document.removeEventListener("pointerdown", onDocPointer, true)
      window.removeEventListener("resize", onViewport)
      window.removeEventListener("scroll", onViewport, true)
    })
  })

  return (
    <span class="relative inline-flex">
      <button
        ref={trigger}
        type="button"
        class={props.triggerClass}
        data-testid={`${props.testid}-trigger-button`}
        aria-haspopup="listbox"
        aria-expanded={open()}
        aria-controls={open() ? listId : undefined}
        aria-label={props.triggerLabel}
        title={props.triggerTitle}
        disabled={props.disabled || props.offers.length === 0}
        onClick={() => (open() ? close(false) : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault()
            show()
          }
        }}
      >
        {props.children}
        <Show when={props.offers.length > 0}>
          <CaretIcon class="shrink-0 text-text-tertiary transition-colors group-hover/offer:text-text" />
        </Show>
      </button>
      <Show when={open()}>
        <div
          ref={pop}
          popover="manual"
          class="m-0 w-[360px] max-w-[calc(100vw-16px)] overflow-hidden rounded-lg border border-border bg-surface p-1 text-text shadow-lg"
          style={{
            position: "fixed",
            inset: "auto",
            top: `${pos().top}px`,
            right: `${pos().right}px`,
            "z-index": 60,
          }}
          data-testid={`${props.testid}-popover`}
          data-placement={pos().above ? "above" : "below"}
        >
          <OfferOptions
            id={listId}
            offers={props.offers}
            selectedKey={props.selectedKey}
            backendErrors={props.backendErrors}
            label={tr("Offers for this shipment")}
            testid={`${props.testid}-list`}
            class="max-h-[min(420px,70vh)] overflow-y-auto"
            autofocus
            now={props.now}
            onEscape={() => close(true)}
            onTab={() => close(false)}
            onPick={(offer) => {
              close(true)
              if (offerKey(offer) !== props.selectedKey) props.onSelect(offer)
            }}
          />
        </div>
      </Show>
    </span>
  )
}
