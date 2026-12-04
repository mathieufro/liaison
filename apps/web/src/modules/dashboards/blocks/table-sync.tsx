// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A row's sync state, as the Tables grid and a dashboard's table block show it (the read-only
// `_sync` cell, one entry per sync rule). Calm: a small neutral pill naming the state ("117
// applied", "Waiting for approval"); hovering or tapping it says why in plain words and what to do.
// A row waiting for someone holding the target's access offers that person "Apply" (it runs as
// them). A change that moved many rows at once waits for the table's owner: one banner above the
// grid lists what would move and lets the owner apply it or skip it.
import { type Component, createSignal, For, Show } from "solid-js"
import { appLabel } from "~/lib/app-label"
import { appDisplayNames } from "~/lib/capability-copy"
import { cn } from "~/lib/cn"
import { type Translate, useI18n } from "~/modules/i18n/i18n-context"
import { Button } from "~/ui/Button"
import {
  applyRowSync,
  confirmSyncChange,
  syncCellsOf,
  type TableRow,
  type TableSyncCell,
  type TableSyncRule,
  type TablesApi,
  tableErrorFrom,
} from "../dashboards-client"

const KNOWN_STATES = new Set([
  "applied",
  "baseline",
  "pending",
  "in_flight",
  "waiting_scope",
  "waiting_approval",
  "waiting_confirmation",
  "refused",
  "error",
  "unknown",
  "suspended",
  "blocked",
])

/** The app a rule's target belongs to, as the reader says it. */
export function syncAppName(rule: Pick<TableSyncRule, "target"> | undefined, t: Translate): string {
  const app = rule?.target.tool.split(":")[0] ?? ""
  return appLabel(app, t, appDisplayNames()[app])
}

/** The columns a live rule reads: changing one of them may move stock. */
export function syncRuleColumns(rules: TableSyncRule[] | undefined): Map<string, TableSyncRule> {
  const out = new Map<string, TableSyncRule>()
  for (const r of rules ?? []) {
    if (!r.enabled || r.suspended) continue
    for (const k of [r.when.column, r.qty.column, r.qty.minus, r.target.link]) {
      if (k && !out.has(k)) out.set(k, r)
    }
  }
  return out
}

export interface SyncBadgeProps {
  tableId: string
  rowId: string
  cell: TableSyncCell
  rule: TableSyncRule | undefined
  /** The reader holds the target's access: a row waiting for it offers Apply. */
  canApply: boolean
  testid: string
  api: Pick<TablesApi, "post">
  /** After an Apply was accepted (the grid reads its rows again). */
  onApplied?: () => void
}

/** One rule's state for one row: a quiet pill, the reason on hover or tap, Apply when it waits. */
export const SyncBadge: Component<SyncBadgeProps> = (p) => {
  const i18n = useI18n()
  const [open, setOpen] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [said, setSaid] = createSignal<string | null>(null)
  const app = () => syncAppName(p.rule, i18n.t)
  const known = () => KNOWN_STATES.has(p.cell.state)
  const label = () => {
    const s = p.cell.state
    if (s === "applied") {
      return p.cell.appliedDefects > 0
        ? i18n.t("kernel.dashboards.tables.sync.state.appliedDefects", {
            qty: p.cell.applied,
            defects: p.cell.appliedDefects,
          })
        : i18n.t("kernel.dashboards.tables.sync.state.applied", { qty: p.cell.applied })
    }
    return known()
      ? i18n.t(`kernel.dashboards.tables.sync.state.${s}`)
      : i18n.t("kernel.dashboards.tables.sync.state.other", { state: s })
  }
  const hint = () => {
    const s = p.cell.state
    const base = known()
      ? i18n.t(`kernel.dashboards.tables.sync.hint.${s}`, { app: app(), qty: p.cell.applied })
      : i18n.t("kernel.dashboards.tables.sync.hint.other", { state: s })
    // The kernel's own note names the precise cause (an empty quantity, a refused location).
    return p.cell.note && s !== "applied" && s !== "baseline" ? `${base} ${p.cell.note}` : base
  }
  // Attention states read a shade stronger, never alarming: urgency is the order, not the colour.
  const needsSomeone = () =>
    p.cell.state === "waiting_scope" ||
    p.cell.state === "waiting_confirmation" ||
    p.cell.state === "unknown" ||
    p.cell.state === "suspended" ||
    p.cell.state === "refused"

  async function apply(): Promise<void> {
    setBusy(true)
    setSaid(null)
    try {
      await applyRowSync(p.api, p.tableId, p.cell.ruleId, p.rowId)
      setSaid(i18n.t("kernel.dashboards.tables.sync.applied"))
      p.onApplied?.()
    } catch (err) {
      const e = tableErrorFrom(err)
      setSaid(i18n.t("kernel.dashboards.tables.sync.applyFailed", { reason: e.message ?? "" }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <span class="flex flex-col items-start gap-1">
      <span class="flex items-center gap-1.5">
        <button
          type="button"
          data-testid={p.testid}
          data-state={p.cell.state}
          title={hint()}
          aria-expanded={open()}
          onClick={() => setOpen((o) => !o)}
          class={cn(
            "inline-flex max-w-[14rem] items-center truncate rounded-full border px-2 py-0.5 text-[11px]",
            needsSomeone()
              ? "border-border text-text-secondary"
              : "border-border-subtle text-text-tertiary",
          )}
        >
          {label()}
        </button>
        <Show when={p.cell.state === "waiting_scope" && p.canApply}>
          <Button
            variant="outline"
            size="sm"
            data-testid={`${p.testid}-apply`}
            aria-label={i18n.t("kernel.dashboards.tables.sync.applyLabel", { app: app() })}
            disabled={busy()}
            onClick={() => void apply()}
          >
            {i18n.t("kernel.dashboards.tables.sync.apply")}
          </Button>
        </Show>
      </span>
      <Show when={open()}>
        <span
          data-testid={`${p.testid}-hint`}
          role="note"
          class="max-w-[16rem] whitespace-normal text-[11.5px] text-text-tertiary"
        >
          {hint()}
        </span>
      </Show>
      <Show when={said()}>
        <span data-testid={`${p.testid}-said`} class="text-[11.5px] text-text-tertiary">
          {said()}
        </span>
      </Show>
    </span>
  )
}

export interface SyncBulkConfirmProps {
  tableId: string
  rows: TableRow[]
  isOwner: boolean
  /** A row's name as the grid says it. */
  rowName: (row: TableRow) => string
  testid: string
  api: Pick<TablesApi, "post">
  onDone?: () => void
}

/**
 * Rows held by a change that moved many at once (A7), one banner per change: what each would
 * move, and for the owner "Apply them" or "Skip". Others read that it waits for the owner.
 */
export const SyncBulkConfirm: Component<SyncBulkConfirmProps> = (p) => {
  const i18n = useI18n()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const held = () => {
    const sets = new Map<string, Array<{ row: TableRow; cell: TableSyncCell }>>()
    for (const row of p.rows) {
      for (const cell of syncCellsOf(row.cells)) {
        if (cell.state !== "waiting_confirmation" || !cell.changeSet) continue
        const list = sets.get(cell.changeSet) ?? []
        list.push({ row, cell })
        sets.set(cell.changeSet, list)
      }
    }
    return [...sets.entries()].map(([changeSet, items]) => ({ changeSet, items }))
  }
  const amount = (qty: number, defects: number) => (defects > 0 ? `${qty} (−${defects})` : `${qty}`)

  async function decide(changeSet: string, decision: "apply" | "skip"): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await confirmSyncChange(p.api, p.tableId, changeSet, decision)
      p.onDone?.()
    } catch (err) {
      setError(
        i18n.t("kernel.dashboards.tables.sync.bulkFailed", {
          reason: tableErrorFrom(err).message ?? "",
        }),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <For each={held()}>
      {(set) => (
        <section
          data-testid={`${p.testid}-bulk-${set.changeSet}`}
          aria-label={i18n.t("kernel.dashboards.tables.sync.title")}
          class="flex flex-col gap-1.5 rounded-md border border-border-subtle bg-surface-hover/40 p-2 text-[12.5px]"
        >
          <p class="text-text-secondary">
            {p.isOwner
              ? set.items.length === 1
                ? i18n.t("kernel.dashboards.tables.sync.bulkTitleOne")
                : i18n.t("kernel.dashboards.tables.sync.bulkTitle", { count: set.items.length })
              : i18n.t("kernel.dashboards.tables.sync.bulkWaiting", { count: set.items.length })}
          </p>
          <ul class="flex flex-col text-[12px] text-text-tertiary">
            <For each={set.items.slice(0, 12)}>
              {(it) => (
                <li data-testid={`${p.testid}-bulk-row-${it.row.id}`}>
                  {i18n.t("kernel.dashboards.tables.sync.bulkRow", {
                    row: p.rowName(it.row),
                    from: amount(it.cell.applied, it.cell.appliedDefects),
                    to: amount(it.cell.desired, it.cell.desiredDefects),
                  })}
                </li>
              )}
            </For>
            <Show when={set.items.length > 12}>
              <li>
                {i18n.t("kernel.dashboards.tables.sync.previewMore", {
                  count: set.items.length - 12,
                })}
              </li>
            </Show>
          </ul>
          <Show when={p.isOwner}>
            <div class="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                data-testid={`${p.testid}-bulk-apply`}
                disabled={busy()}
                onClick={() => void decide(set.changeSet, "apply")}
              >
                {i18n.t("kernel.dashboards.tables.sync.bulkApply")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                data-testid={`${p.testid}-bulk-skip`}
                disabled={busy()}
                onClick={() => void decide(set.changeSet, "skip")}
              >
                {i18n.t("kernel.dashboards.tables.sync.bulkSkip")}
              </Button>
              <span class="text-[11.5px] text-text-tertiary">
                {i18n.t("kernel.dashboards.tables.sync.bulkSkipHint")}
              </span>
            </div>
          </Show>
          <Show when={error()}>
            <p data-testid={`${p.testid}-bulk-error`} class="text-[12px] text-error">
              {error()}
            </p>
          </Show>
        </section>
      )}
    </For>
  )
}
