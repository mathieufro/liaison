// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A row's sync state, as the Tables grid and a dashboard's table block show it (the read-only
// `_sync` cell, one entry per sync rule). Calm: a small neutral pill naming the state ("117
// applied", "Waiting for approval"); hovering or tapping it says why in plain words and what to do.
// A row waiting for someone holding the target's access offers that person "Apply" (it runs as
// them). A change that moved many rows at once waits for the table's owner: one banner above the
// grid lists what would move and lets the owner apply it or skip it.
import {
  type Component,
  createEffect,
  createSignal,
  For,
  on,
  onMount,
  Show,
  useContext,
} from "solid-js"
import { appLabel } from "~/lib/app-label"
import { appDisplayNames } from "~/lib/capability-copy"
import { cn } from "~/lib/cn"
import { type Translate, useI18n } from "~/modules/i18n/i18n-context"
import { ApiContext } from "~/modules/shell/ApiContext"
import { Button } from "~/ui/Button"
import {
  applyRowSync,
  confirmSyncChange,
  type HeldSyncSet,
  listHeldSync,
  listSyncTargets,
  resolveRowSync,
  syncCellsOf,
  type TableBlockSync,
  type TableCells,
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

/** What a badge reads of a rule: its target tool. */
export interface SyncRuleTarget {
  target: { tool: string }
}

/** The app a rule's target belongs to, as the reader says it. */
export function syncAppName(rule: SyncRuleTarget | undefined, t: Translate): string {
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
  rule: SyncRuleTarget | undefined
  /** The reader holds the target's access: a row waiting for it offers Apply. */
  canApply: boolean
  /** The reader owns the table: a receipt to check offers "It was applied" / "It was not". */
  isOwner?: boolean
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
  /** The answer the owner picked for an unknown receipt, waiting for its confirm. */
  const [answer, setAnswer] = createSignal<"applied" | "not_applied" | null>(null)
  const app = () => syncAppName(p.rule, i18n.t)
  /** The link the app's history names this row by (the reference every receipt carries). */
  const reference = () =>
    `${typeof window === "undefined" ? "" : window.location.origin}/tables/${p.tableId}?row=${encodeURIComponent(p.rowId)}`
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

  async function resolve(outcome: "applied" | "not_applied"): Promise<void> {
    setBusy(true)
    setSaid(null)
    try {
      await resolveRowSync(p.api, p.tableId, p.cell.ruleId, p.rowId, outcome)
      setAnswer(null)
      setSaid(i18n.t("kernel.dashboards.tables.sync.resolved"))
      p.onApplied?.()
    } catch (err) {
      const e = tableErrorFrom(err)
      setSaid(i18n.t("kernel.dashboards.tables.sync.resolveFailed", { reason: e.message ?? "" }))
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
      <Show when={p.cell.state === "unknown"}>
        <span
          data-testid={`${p.testid}-check`}
          class="flex max-w-[18rem] flex-col gap-1 whitespace-normal text-[11.5px] text-text-tertiary"
        >
          <span>{i18n.t("kernel.dashboards.tables.sync.checkHistory", { app: app() })}</span>
          <a
            data-testid={`${p.testid}-check-ref`}
            href={reference()}
            class="truncate underline decoration-border underline-offset-2 hover:text-text-secondary"
          >
            {reference()}
          </a>
          <Show
            when={p.isOwner}
            fallback={
              <span data-testid={`${p.testid}-check-owner`}>
                {i18n.t("kernel.dashboards.tables.sync.resolveOwnerOnly")}
              </span>
            }
          >
            <Show
              when={answer()}
              fallback={
                <span class="flex flex-wrap gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    data-testid={`${p.testid}-was-applied`}
                    disabled={busy()}
                    onClick={() => setAnswer("applied")}
                  >
                    {i18n.t("kernel.dashboards.tables.sync.resolveApplied")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    data-testid={`${p.testid}-was-not-applied`}
                    disabled={busy()}
                    onClick={() => setAnswer("not_applied")}
                  >
                    {i18n.t("kernel.dashboards.tables.sync.resolveNotApplied")}
                  </Button>
                </span>
              }
            >
              {(picked) => (
                <span data-testid={`${p.testid}-resolve-confirm`} class="flex flex-col gap-1">
                  <span>
                    {picked() === "applied"
                      ? i18n.t("kernel.dashboards.tables.sync.resolveConfirmApplied", {
                          app: app(),
                        })
                      : i18n.t("kernel.dashboards.tables.sync.resolveConfirmNotApplied", {
                          app: app(),
                        })}
                  </span>
                  <span class="flex gap-1.5">
                    <Button
                      size="sm"
                      data-testid={`${p.testid}-resolve-yes`}
                      disabled={busy()}
                      onClick={() => void resolve(picked())}
                    >
                      {i18n.t("kernel.dashboards.tables.sync.resolveConfirm")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid={`${p.testid}-resolve-cancel`}
                      disabled={busy()}
                      onClick={() => setAnswer(null)}
                    >
                      {i18n.t("kernel.dashboards.tables.sync.resolveCancel")}
                    </Button>
                  </span>
                </span>
              )}
            </Show>
          </Show>
        </span>
      </Show>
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
  /** The grid's current page: shows its held rows until the whole list is read. */
  rows: TableRow[]
  isOwner: boolean
  /** A row's name as the grid says it. */
  rowName: (row: { id: string; cells: TableCells }) => string
  testid: string
  api: Pick<TablesApi, "get" | "post">
  onDone?: () => void
}

interface HeldItem {
  rowId: string
  cells: TableCells
  applied: number
  appliedDefects: number
  desired: number
  desiredDefects: number
}

/** Rows listed in a banner; the rest are counted. */
const BANNER_ROWS = 12

/**
 * Rows held by a change that moved many at once (A7), one banner per change: what each would
 * move, and for the owner "Apply them" or "Skip". Others read that it waits for the owner. The
 * banner covers every row of the change (read from the server), not only the grid's page.
 */
export const SyncBulkConfirm: Component<SyncBulkConfirmProps> = (p) => {
  const i18n = useI18n()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  /** The whole held changes as the server lists them; null until read (or when unreadable). */
  const [server, setServer] = createSignal<HeldSyncSet[] | null>(null)
  let seq = 0
  async function readHeld(): Promise<void> {
    const mine = ++seq
    try {
      const sets = await listHeldSync(p.api, p.tableId)
      if (mine === seq) setServer(sets)
    } catch {
      // Unreadable: the page's own held rows stay shown.
      if (mine === seq) setServer(null)
    }
  }
  // Read again whenever the grid's rows are read again (a write, a reload, another page).
  createEffect(
    on(
      () => [p.tableId, p.rows] as const,
      () => void readHeld(),
    ),
  )

  /** The page's own held rows, by change: what shows before (or without) the server's list. */
  const fromPage = (): Array<{ changeSet: string; count: number; items: HeldItem[] }> => {
    const sets = new Map<string, HeldItem[]>()
    for (const row of p.rows) {
      for (const cell of syncCellsOf(row.cells)) {
        if (cell.state !== "waiting_confirmation" || !cell.changeSet) continue
        const list = sets.get(cell.changeSet) ?? []
        list.push({ rowId: row.id, cells: row.cells, ...cell })
        sets.set(cell.changeSet, list)
      }
    }
    return [...sets.entries()].map(([changeSet, items]) => ({
      changeSet,
      count: items.length,
      items,
    }))
  }
  const held = () => {
    const all = server()
    if (!all) return fromPage()
    return all.map((s) => ({
      changeSet: s.changeSet,
      count: s.count,
      items: s.rows.map((r) => ({ ...r })),
    }))
  }
  const amount = (qty: number, defects: number) => (defects > 0 ? `${qty} (−${defects})` : `${qty}`)

  async function decide(changeSet: string, decision: "apply" | "skip"): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await confirmSyncChange(p.api, p.tableId, changeSet, decision)
      await readHeld()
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
              ? set.count === 1
                ? i18n.t("kernel.dashboards.tables.sync.bulkTitleOne")
                : i18n.t("kernel.dashboards.tables.sync.bulkTitle", { count: set.count })
              : i18n.t("kernel.dashboards.tables.sync.bulkWaiting", { count: set.count })}
          </p>
          <ul class="flex flex-col text-[12px] text-text-tertiary">
            <For each={set.items.slice(0, BANNER_ROWS)}>
              {(it) => (
                <li data-testid={`${p.testid}-bulk-row-${it.rowId}`}>
                  {i18n.t("kernel.dashboards.tables.sync.bulkRow", {
                    row: p.rowName({ id: it.rowId, cells: it.cells }),
                    from: amount(it.applied, it.appliedDefects),
                    to: amount(it.desired, it.desiredDefects),
                  })}
                </li>
              )}
            </For>
            <Show when={set.count > BANNER_ROWS}>
              <li data-testid={`${p.testid}-bulk-more-${set.changeSet}`}>
                {i18n.t("kernel.dashboards.tables.sync.previewMore", {
                  count: set.count - BANNER_ROWS,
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

/** The tools whose access the viewer holds, read once for a read-only table block. */
export function createHeldTools(api: Pick<TablesApi, "get"> | null): () => Set<string> {
  const [held, setHeld] = createSignal<Set<string>>(new Set())
  onMount(() => {
    if (!api) return
    void listSyncTargets(api)
      .then((ts) => setHeld(new Set(ts.filter((x) => x.holdsScopes).map((x) => x.tool))))
      .catch(() => {})
  })
  return held
}

export interface BlockSyncCellProps {
  sync: TableBlockSync
  /** The row's index in the block. */
  index: number
  heldTools: Set<string>
  testid: string
}

/**
 * A row's sync state in a dashboard's read-only table block (an org-wide reader of a logistics
 * dashboard): the same badge as the grid. Apply shows only to a viewer holding the target's
 * access, and the "it was applied / not applied" answer only to the table's owner.
 */
export const BlockSyncCell: Component<BlockSyncCellProps> = (p) => {
  const client = useContext(ApiContext)
  const cells = () => p.sync.rows[p.index] ?? []
  const rowId = () => p.sync.rowIds[p.index] ?? ""
  return (
    <span class="flex flex-col items-start gap-1">
      <For each={cells()}>
        {(cell) => {
          const tool = () => p.sync.tools[cell.ruleId]
          const rule = () => {
            const t = tool()
            return t ? { target: { tool: t } } : undefined
          }
          return (
            <Show
              when={client}
              fallback={
                <span
                  data-testid={`${p.testid}-${cell.ruleId}`}
                  data-state={cell.state}
                  class="text-[11px] text-text-tertiary"
                >
                  {cell.state}
                </span>
              }
            >
              {(api) => (
                <SyncBadge
                  tableId={p.sync.tableId}
                  rowId={rowId()}
                  cell={cell}
                  rule={rule()}
                  canApply={(() => {
                    const t = tool()
                    return t !== undefined && p.heldTools.has(t)
                  })()}
                  isOwner={p.sync.isOwner}
                  testid={`${p.testid}-${cell.ruleId}`}
                  api={api()}
                />
              )}
            </Show>
          )
        }}
      </For>
    </span>
  )
}
