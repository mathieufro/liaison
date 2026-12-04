// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A table's sync rules (its Settings tab): what each rule does, in one sentence, and for the
// table's owner the form to add, edit, turn off or remove one. A rule says: when a choice column
// takes one of some values, a quantity (minus defects) goes to the item a link column names,
// through a tool an app offers for it (stock received in a shop). The form offers only the
// columns that fit each field, and says in plain words what is missing. Every save is checked by
// the server first (the preview): a refusal reads as the server's reason with the column names;
// a live rule whose meaning changes asks how it continues (keep what was applied, or move the
// difference, with the rows that would move) before anything is saved.
import { type Component, createResource, createSignal, For, Show } from "solid-js"
import { appLabel } from "~/lib/app-label"
import { appDisplayNames } from "~/lib/capability-copy"
import { useI18n } from "~/modules/i18n/i18n-context"
import { useApi } from "~/modules/shell/ApiContext"
import { Button } from "~/ui/Button"
import { TableConfirmDialog } from "./blocks/TableConfirmDialog"
import { rowLabel } from "./blocks/table-cells"
import { personName } from "./blocks/table-people"
import {
  getTable,
  getTableRows,
  listSyncTargets,
  previewSyncRules,
  saveSyncRules,
  type TableColumn,
  type TableInfo,
  type TableSyncMode,
  type TableSyncPreview,
  type TableSyncRule,
  type TableSyncRuleInput,
  type TableSyncTarget,
  type TablesApi,
  tableErrorFrom,
} from "./dashboards-client"

const FIELD =
  "h-8 min-w-0 rounded border border-border bg-bg px-2 text-[13px] text-text outline-none focus:border-accent"
const LABEL = "flex flex-col gap-1 text-[11.5px] text-text-secondary"

interface Draft {
  /** The rule edited (absent: a new one). */
  id?: string
  enabled: boolean
  when: string
  values: string[]
  qty: string
  minus: string
  link: string
  through: string
  tool: string
  location: string
}

/** Waiting for the owner's choice: the rules to save and the edited rules' previews. */
interface Pending {
  rules: TableSyncRuleInput[]
  edits: TableSyncPreview[]
}

export const SyncRulesSettings: Component<{
  table: TableInfo
  onChanged: (table: TableInfo) => void
}> = (props) => {
  const i18n = useI18n()
  const api = useApi() as unknown as TablesApi & { put: TablesApi["post"] }
  const [draft, setDraft] = createSignal<Draft | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [pending, setPending] = createSignal<Pending | null>(null)
  const [mode, setMode] = createSignal<TableSyncMode>("rebaseline")
  const [removing, setRemoving] = createSignal<TableSyncRule | null>(null)
  // The rows a preview names, by id: their label as the grid shows it.
  const [rowNames, setRowNames] = createSignal<Record<string, string>>({})
  const rowName = (id: string) => rowNames()[id] || id

  const isOwner = () => props.table.myRole === "owner"
  const rules = () => props.table.syncRules ?? []
  const [targets] = createResource(
    () => (isOwner() ? props.table.id : null),
    () => listSyncTargets(api).catch(() => [] as TableSyncTarget[]),
  )
  const cols = () => props.table.columns
  const colLabel = (key: string | undefined) =>
    cols().find((c) => c.key === key)?.label ?? key ?? ""
  const choiceCols = () => cols().filter((c) => c.type === "choice")
  const numberCols = () => cols().filter((c) => c.type === "number")
  const linkCols = () => cols().filter((c) => c.type === "link")
  const targetOf = (tool: string) => targets()?.find((t) => t.tool === tool)
  /** The draft's target: the one offered when there is only one and none was picked. */
  const toolOf = (d: Draft | null) => {
    if (d?.tool) return d.tool
    const offered = targets() ?? []
    return offered.length === 1 ? (offered[0]?.tool ?? "") : ""
  }
  const targetLabel = (tool: string) => {
    const [app = "", name = ""] = tool.split(":")
    return i18n.t("kernel.dashboards.tables.sync.targetLabel", {
      app: appLabel(app, i18n.t, appDisplayNames()[app]),
      tool: name.replace(/_/g, " "),
    })
  }
  /** The link column chosen links another table's rows: its own link columns, read once. */
  const linkedTableId = () => cols().find((c) => c.key === draft()?.link)?.linkTo?.table
  const [linkedTable] = createResource(linkedTableId, (id) => getTable(api, id).catch(() => null))

  function summary(r: TableSyncRule): string {
    const qty = r.qty.minus
      ? i18n.t("kernel.dashboards.tables.sync.qtyMinus", {
          qty: colLabel(r.qty.column),
          minus: colLabel(r.qty.minus),
        })
      : i18n.t("kernel.dashboards.tables.sync.qtyPlain", { qty: colLabel(r.qty.column) })
    return i18n.t("kernel.dashboards.tables.sync.summary", {
      when: colLabel(r.when.column),
      values: r.when.in.join(", "),
      qty,
      target: targetLabel(r.target.tool),
      link: colLabel(r.target.link),
    })
  }

  /** A server refusal in the reader's words: column keys read as their labels, no rule id. */
  function plain(message: string | undefined): string {
    let m = (message ?? "").replace(/^rule (?:\d+|'[^']*'): /, "")
    m = m.replace(/^(?:when|qty(?:\.minus|\.column)?|target(?:\.\w+)?): /, "")
    for (const c of cols()) m = m.split(`'${c.key}'`).join(`“${c.label}”`)
    return i18n.t("kernel.dashboards.tables.sync.refused", { reason: m })
  }

  function startNew(): void {
    setError(null)
    setPending(null)
    setDraft({
      enabled: true,
      when: choiceCols()[0]?.key ?? "",
      values: [],
      qty: numberCols()[0]?.key ?? "",
      minus: "",
      link: linkCols()[0]?.key ?? "",
      through: "",
      tool: "",
      location: "",
    })
  }

  function startEdit(r: TableSyncRule): void {
    setError(null)
    setPending(null)
    setDraft({
      id: r.id,
      enabled: r.enabled,
      when: r.when.column,
      values: [...r.when.in],
      qty: r.qty.column,
      minus: r.qty.minus ?? "",
      link: r.target.link,
      through: r.target.through ?? "",
      tool: r.target.tool,
      location: r.target.location ?? "",
    })
  }

  /** The draft as a rule, or the first thing it misses, in words. */
  function ruleFrom(d: Draft): TableSyncRuleInput | string {
    if (!d.when) return i18n.t("kernel.dashboards.tables.sync.needWhen")
    if (d.values.length === 0) return i18n.t("kernel.dashboards.tables.sync.needValues")
    if (!d.qty) return i18n.t("kernel.dashboards.tables.sync.needQty")
    if (!d.link) return i18n.t("kernel.dashboards.tables.sync.needLink")
    const tool = toolOf(d)
    if (!tool) return i18n.t("kernel.dashboards.tables.sync.needTarget")
    return {
      ...(d.id ? { id: d.id } : {}),
      enabled: d.enabled,
      when: { column: d.when, in: d.values },
      qty: { column: d.qty, ...(d.minus && d.minus !== d.qty ? { minus: d.minus } : {}) },
      target: {
        link: d.link,
        ...(linkedTableId() && d.through ? { through: d.through } : {}),
        tool,
        ...(d.location.trim() ? { location: d.location.trim() } : {}),
      },
    }
  }

  async function reread(): Promise<void> {
    await getTable(api, props.table.id)
      .then(props.onChanged)
      .catch(() => {})
  }

  /** Checks a rule set (the server's preview); saves it, or asks how edited rules continue. */
  async function submit(next: TableSyncRuleInput[]): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const preview = await previewSyncRules(api, props.table.id, next)
      const edits = preview.filter((p) => p.change === "edit")
      if (edits.length > 0) {
        if (edits.some((e) => e.rows.length > 0)) {
          const page = await getTableRows(api, props.table.id, { limit: 200 }).catch(() => null)
          const o = { locale: i18n.locale(), personName, t: i18n.t }
          setRowNames(
            Object.fromEntries((page?.rows ?? []).map((r) => [r.id, rowLabel(cols(), r.cells, o)])),
          )
        }
        setMode("rebaseline")
        setPending({ rules: next, edits })
        return
      }
      await save(next)
    } catch (err) {
      setError(plain(tableErrorFrom(err).message))
    } finally {
      setBusy(false)
    }
  }

  async function save(next: TableSyncRuleInput[], modes?: Record<string, TableSyncMode>) {
    try {
      await saveSyncRules(api, props.table.id, props.table.version, next, modes)
      setDraft(null)
      setPending(null)
      await reread()
    } catch (err) {
      const e = tableErrorFrom(err)
      if (e.code === "version_conflict") {
        setError(i18n.t("kernel.dashboards.tables.sync.conflict"))
        await reread()
      } else {
        setError(plain(e.message))
      }
    }
  }

  async function confirmMode(): Promise<void> {
    const p = pending()
    if (!p) return
    setBusy(true)
    const modes = Object.fromEntries(p.edits.map((e) => [e.ruleId, mode()]))
    await save(p.rules, modes)
    setBusy(false)
  }

  function saveDraft(): void {
    const d = draft()
    if (!d) return
    const rule = ruleFrom(d)
    if (typeof rule === "string") {
      setError(rule)
      return
    }
    const next = d.id ? rules().map((r) => (r.id === d.id ? rule : r)) : [...rules(), rule]
    void submit(next)
  }

  const amount = (qty: number, defects: number) => (defects > 0 ? `${qty} (−${defects})` : `${qty}`)

  return (
    <section data-testid="table-sync-rules" class="flex flex-col gap-2">
      <h3 class="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-text-tertiary">
        {i18n.t("kernel.dashboards.tables.sync.title")}
      </h3>
      <p class="text-[12px] text-text-tertiary">{i18n.t("kernel.dashboards.tables.sync.intro")}</p>

      <Show
        when={rules().length > 0}
        fallback={
          <p data-testid="table-sync-rules-none" class="text-[13px] text-text-secondary">
            {i18n.t("kernel.dashboards.tables.sync.none")}
          </p>
        }
      >
        <ul class="flex flex-col">
          <For each={rules()}>
            {(r) => (
              <li
                data-testid={`table-sync-rule-${r.id}`}
                data-enabled={r.enabled ? "true" : "false"}
                class="flex flex-col gap-1 border-b border-border-subtle py-2 text-[13px]"
              >
                <span class="text-text">{summary(r)}</span>
                <Show when={r.target.location}>
                  <span class="text-[12px] text-text-tertiary">
                    {i18n.t("kernel.dashboards.tables.sync.atLocation", {
                      location: r.target.location ?? "",
                    })}
                  </span>
                </Show>
                <Show when={!r.enabled}>
                  <span
                    data-testid={`table-sync-rule-off-${r.id}`}
                    class="text-[12px] text-text-tertiary"
                  >
                    {i18n.t("kernel.dashboards.tables.sync.off")}
                  </span>
                </Show>
                <Show when={r.suspended}>
                  {(s) => (
                    <span
                      data-testid={`table-sync-rule-suspended-${r.id}`}
                      class="text-[12px] text-text-secondary"
                    >
                      {i18n.t("kernel.dashboards.tables.sync.suspended", { reason: s().reason })}
                    </span>
                  )}
                </Show>
                <Show when={isOwner()}>
                  <div class="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid={`table-sync-rule-edit-${r.id}`}
                      disabled={busy()}
                      onClick={() => startEdit(r)}
                    >
                      {i18n.t("kernel.dashboards.tables.sync.edit")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid={`table-sync-rule-toggle-${r.id}`}
                      disabled={busy()}
                      onClick={() =>
                        void submit(
                          rules().map((x) => (x.id === r.id ? { ...x, enabled: !x.enabled } : x)),
                        )
                      }
                    >
                      {r.enabled
                        ? i18n.t("kernel.dashboards.tables.sync.turnOff")
                        : i18n.t("kernel.dashboards.tables.sync.turnOn")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid={`table-sync-rule-remove-${r.id}`}
                      disabled={busy()}
                      onClick={() => setRemoving(r)}
                    >
                      {i18n.t("kernel.dashboards.tables.sync.remove")}
                    </Button>
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Show when={!isOwner()}>
        <p data-testid="table-sync-rules-owner-only" class="text-[12px] text-text-tertiary">
          {i18n.t("kernel.dashboards.tables.sync.ownerOnly")}
        </p>
      </Show>

      <Show when={error()}>
        <p data-testid="table-sync-error" role="alert" class="text-[12.5px] text-error">
          {error()}
        </p>
      </Show>

      <Show when={isOwner() && !draft() && !pending()}>
        <div>
          <Button
            variant="outline"
            size="sm"
            data-testid="table-sync-add"
            disabled={busy()}
            onClick={startNew}
          >
            {i18n.t("kernel.dashboards.tables.sync.add")}
          </Button>
        </div>
      </Show>

      <Show when={isOwner() && draft() && !pending()}>
        <form
          data-testid="table-sync-form"
          class="flex flex-col gap-3 rounded-md border border-border-subtle p-3"
          onSubmit={(e) => {
            e.preventDefault()
            saveDraft()
          }}
        >
          <Show when={choiceCols().length === 0}>
            <p data-testid="table-sync-missing-choice" class="text-[12px] text-text-secondary">
              {i18n.t("kernel.dashboards.tables.sync.noChoiceColumn")}
            </p>
          </Show>
          <Show when={numberCols().length === 0}>
            <p data-testid="table-sync-missing-number" class="text-[12px] text-text-secondary">
              {i18n.t("kernel.dashboards.tables.sync.noNumberColumn")}
            </p>
          </Show>
          <Show when={linkCols().length === 0}>
            <p data-testid="table-sync-missing-link" class="text-[12px] text-text-secondary">
              {i18n.t("kernel.dashboards.tables.sync.noLinkColumn")}
            </p>
          </Show>
          <Show when={targets.state === "ready" && (targets() ?? []).length === 0}>
            <p data-testid="table-sync-no-targets" class="text-[12px] text-text-secondary">
              {i18n.t("kernel.dashboards.tables.sync.noTargets")}
            </p>
          </Show>

          <div class="flex flex-wrap items-end gap-2">
            <ColumnSelect
              label={i18n.t("kernel.dashboards.tables.sync.whenColumn")}
              testid="table-sync-when"
              columns={choiceCols()}
              value={draft()?.when ?? ""}
              onChange={(v) => setDraft((d) => (d ? { ...d, when: v, values: [] } : d))}
            />
            <fieldset class={LABEL}>
              <legend class="pb-1">{i18n.t("kernel.dashboards.tables.sync.whenValues")}</legend>
              <div class="flex flex-wrap gap-2">
                <For each={cols().find((c) => c.key === draft()?.when)?.choices ?? []}>
                  {(v) => (
                    <label class="flex h-8 items-center gap-1.5 text-[12.5px] text-text">
                      <input
                        type="checkbox"
                        data-testid={`table-sync-value-${v}`}
                        checked={draft()?.values.includes(v) ?? false}
                        onChange={(e) => {
                          const on = e.currentTarget.checked
                          setDraft((d) =>
                            d
                              ? {
                                  ...d,
                                  values: on ? [...d.values, v] : d.values.filter((x) => x !== v),
                                }
                              : d,
                          )
                        }}
                      />
                      {v}
                    </label>
                  )}
                </For>
              </div>
            </fieldset>
          </div>

          <div class="flex flex-wrap items-end gap-2">
            <ColumnSelect
              label={i18n.t("kernel.dashboards.tables.sync.qtyColumn")}
              testid="table-sync-qty"
              columns={numberCols()}
              value={draft()?.qty ?? ""}
              onChange={(v) => setDraft((d) => (d ? { ...d, qty: v } : d))}
            />
            <ColumnSelect
              label={i18n.t("kernel.dashboards.tables.sync.minusColumn")}
              testid="table-sync-minus"
              columns={numberCols().filter((c) => c.key !== draft()?.qty)}
              value={draft()?.minus ?? ""}
              optional
              onChange={(v) => setDraft((d) => (d ? { ...d, minus: v } : d))}
            />
          </div>

          <div class="flex flex-wrap items-end gap-2">
            <ColumnSelect
              label={i18n.t("kernel.dashboards.tables.sync.linkColumn")}
              testid="table-sync-link"
              columns={linkCols()}
              value={draft()?.link ?? ""}
              onChange={(v) => setDraft((d) => (d ? { ...d, link: v, through: "" } : d))}
            />
            <Show when={linkedTableId()}>
              <ColumnSelect
                label={i18n.t("kernel.dashboards.tables.sync.throughColumn")}
                testid="table-sync-through"
                columns={(linkedTable()?.columns ?? []).filter(
                  (c) => c.type === "link" && !c.linkTo?.table,
                )}
                value={draft()?.through ?? ""}
                onChange={(v) => setDraft((d) => (d ? { ...d, through: v } : d))}
              />
            </Show>
            <label class={LABEL}>
              {i18n.t("kernel.dashboards.tables.sync.target")}
              <select
                data-testid="table-sync-target"
                class={FIELD}
                value={toolOf(draft())}
                onChange={(e) => {
                  const v = e.currentTarget.value
                  setDraft((d) => (d ? { ...d, tool: v } : d))
                }}
              >
                <option value="">{i18n.t("kernel.dashboards.tables.sync.choose")}</option>
                <For each={targets() ?? []}>
                  {(t) => (
                    <option value={t.tool} title={t.description}>
                      {targetLabel(t.tool)}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <label class={LABEL}>
              {i18n.t("kernel.dashboards.tables.sync.location")}
              <input
                data-testid="table-sync-location"
                class={`${FIELD} w-56`}
                value={draft()?.location ?? ""}
                onInput={(e) => {
                  const v = e.currentTarget.value
                  setDraft((d) => (d ? { ...d, location: v } : d))
                }}
              />
            </label>
          </div>
          <Show when={toolOf(draft()) && targetOf(toolOf(draft()))?.holdsScopes === false}>
            <p data-testid="table-sync-no-scopes" class="text-[12px] text-text-secondary">
              {i18n.t("kernel.dashboards.tables.sync.noScopes", {
                target: targetLabel(toolOf(draft())),
              })}
            </p>
          </Show>

          <div class="flex items-center gap-2">
            <Button type="submit" size="sm" data-testid="table-sync-save" disabled={busy()}>
              {i18n.t("kernel.dashboards.tables.sync.save")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="table-sync-cancel"
              onClick={() => {
                setDraft(null)
                setError(null)
              }}
            >
              {i18n.t("kernel.common.cancel")}
            </Button>
          </div>
        </form>
      </Show>

      <Show when={pending()}>
        {(p) => (
          <div
            data-testid="table-sync-mode"
            class="flex flex-col gap-2 rounded-md border border-border-subtle p-3 text-[13px]"
          >
            <p class="text-text">{i18n.t("kernel.dashboards.tables.sync.modeTitle")}</p>
            <label class="flex items-start gap-2">
              <input
                type="radio"
                name="table-sync-mode"
                data-testid="table-sync-mode-rebaseline"
                checked={mode() === "rebaseline"}
                onChange={() => setMode("rebaseline")}
              />
              <span class="flex flex-col">
                <span class="text-text">{i18n.t("kernel.dashboards.tables.sync.rebaseline")}</span>
                <span class="text-[12px] text-text-tertiary">
                  {i18n.t("kernel.dashboards.tables.sync.rebaselineHint")}
                </span>
              </span>
            </label>
            <label class="flex items-start gap-2">
              <input
                type="radio"
                name="table-sync-mode"
                data-testid="table-sync-mode-difference"
                checked={mode() === "apply_difference"}
                onChange={() => setMode("apply_difference")}
              />
              <span class="flex flex-col">
                <span class="text-text">
                  {i18n.t("kernel.dashboards.tables.sync.applyDifference")}
                </span>
                <span class="text-[12px] text-text-tertiary">
                  {i18n.t("kernel.dashboards.tables.sync.applyDifferenceHint")}
                </span>
              </span>
            </label>
            <For each={p().edits}>
              {(edit) => (
                <div data-testid={`table-sync-preview-${edit.ruleId}`} class="text-[12px]">
                  <Show
                    when={edit.rows.length > 0}
                    fallback={
                      <p class="text-text-tertiary">
                        {i18n.t("kernel.dashboards.tables.sync.previewNone")}
                      </p>
                    }
                  >
                    <p class="text-text-secondary">
                      {edit.rows.length === 1
                        ? i18n.t("kernel.dashboards.tables.sync.previewCountOne")
                        : i18n.t("kernel.dashboards.tables.sync.previewCount", {
                            count: edit.rows.length,
                          })}
                    </p>
                    <ul class="text-text-tertiary">
                      <For each={edit.rows.slice(0, 20)}>
                        {(row) => (
                          <li data-testid={`table-sync-preview-row-${row.rowId}`}>
                            {row.blocked
                              ? i18n.t("kernel.dashboards.tables.sync.previewBlocked", {
                                  row: rowName(row.rowId),
                                  reason: row.blocked,
                                })
                              : i18n.t("kernel.dashboards.tables.sync.previewRow", {
                                  row: rowName(row.rowId),
                                  from: amount(row.applied.qty, row.applied.defects),
                                  to: amount(row.desired.qty, row.desired.defects),
                                })}
                          </li>
                        )}
                      </For>
                      <Show when={edit.rows.length > 20}>
                        <li>
                          {i18n.t("kernel.dashboards.tables.sync.previewMore", {
                            count: edit.rows.length - 20,
                          })}
                        </li>
                      </Show>
                    </ul>
                  </Show>
                </div>
              )}
            </For>
            <div class="flex items-center gap-2">
              <Button
                size="sm"
                data-testid="table-sync-mode-save"
                disabled={busy()}
                onClick={() => void confirmMode()}
              >
                {i18n.t("kernel.dashboards.tables.sync.confirmSave")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                data-testid="table-sync-mode-cancel"
                onClick={() => setPending(null)}
              >
                {i18n.t("kernel.common.cancel")}
              </Button>
            </div>
          </div>
        )}
      </Show>

      <TableConfirmDialog
        open={removing() !== null}
        title={i18n.t("kernel.dashboards.tables.sync.removeTitle")}
        body={i18n.t("kernel.dashboards.tables.sync.removeBody")}
        confirmLabel={i18n.t("kernel.dashboards.tables.sync.remove")}
        testid="table-sync-remove-dialog"
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const r = removing()
          setRemoving(null)
          if (r) void submit(rules().filter((x) => x.id !== r.id))
        }}
      />
    </section>
  )
}

/** A select over the columns that fit one field of a rule (optional: "None" first). */
const ColumnSelect: Component<{
  label: string
  testid: string
  columns: TableColumn[]
  value: string
  optional?: boolean
  onChange: (key: string) => void
}> = (p) => {
  const i18n = useI18n()
  return (
    <label class={LABEL}>
      {p.label}
      <select
        data-testid={p.testid}
        class={FIELD}
        value={p.value}
        onChange={(e) => p.onChange(e.currentTarget.value)}
      >
        <option value="">
          {p.optional
            ? i18n.t("kernel.dashboards.tables.sync.noColumn")
            : i18n.t("kernel.dashboards.tables.sync.choose")}
        </option>
        <For each={p.columns}>{(c) => <option value={c.key}>{c.label}</option>}</For>
      </select>
    </label>
  )
}
