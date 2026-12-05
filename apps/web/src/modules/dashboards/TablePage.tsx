// SPDX-License-Identifier: FSL-1.1-ALv2
//
// ONE TABLE, FULL WIDTH (`/dashboard-table/:id`), beside the Dashboards sidebar: its name, then
// three tabs at the top. Grid is the editable table (every column, 50 rows a page), Settings its
// columns, sharing and the agent-approval switch, History every change to its rows, with Undo.
// A table backed by a project names it under the title.
import { Link2 } from "lucide-solid"
import { type Component, createSignal, For, Match, onMount, Show, Switch } from "solid-js"
import { cn } from "~/lib/cn"
import { useI18n } from "~/modules/i18n/i18n-context"
import { useApi } from "~/modules/shell/ApiContext"
import { tabStore } from "~/modules/shell/tab-store"
import { Skeleton } from "~/ui/Skeleton"
import { EditableTableBlock } from "./blocks/EditableTableBlock"
import { RowHistoryPanel } from "./blocks/RowHistoryPanel"
import { getTable, type TableInfo, type TablesApi } from "./dashboards-client"
import { TableSettings } from "./TableSettings"
import { backingName } from "./table-backing"
import { rememberTable, TABLE_TAB_TYPE } from "./tables-store"
import { queryOf } from "./time-range"

type PageTab = "grid" | "settings" | "history"
const TABS: PageTab[] = ["grid", "settings", "history"]

export const TablePage: Component<{ entityId: string }> = (props) => {
  const i18n = useI18n()
  const [tab, setTab] = createSignal<PageTab>("grid")
  const [table, setTable] = createSignal<TableInfo | null>(null)
  // A settings change (a new column, a renamed one) makes the grid read the table again.
  const [gridKey, setGridKey] = createSignal(0)

  const api = useApi() as unknown as TablesApi
  // A link to one row (`/tables/<id>?row=<rowId>`, the reference an app's history shows for a
  // change a sync rule made): the grid opens on that row's page with the row marked.
  const focusRowId = () => {
    const tab = tabStore.tabs.find(
      (t) => t.type === TABLE_TAB_TYPE && t.entityId === props.entityId,
    )
    return new URLSearchParams(queryOf(tab?.routePath)).get("row") ?? undefined
  }
  // A read that started before a newer change landed (the first read, slow, answering after
  // a column was added) is older than what the page holds: it is dropped, never shown over it.
  const seen = (t: TableInfo) => {
    const held = table()
    if (held && held.id === t.id && t.version < held.version) return
    setTable(t)
    rememberTable(t)
  }
  // The grid reads it too; this read names the tab even when Settings or History opens first.
  // A table with no column yet (just created) opens on Settings, where columns are added.
  onMount(() => {
    void getTable(api, props.entityId)
      .then((t) => {
        seen(t)
        if (
          t.columns.length === 0 &&
          !focusRowId() &&
          (t.myRole === "editor" || t.myRole === "owner")
        ) {
          setTab("settings")
        }
      })
      .catch(() => {})
  })

  return (
    <div data-testid="table-page" class="flex h-full min-h-0 flex-col">
      <header class="flex flex-col gap-2 border-b border-border-subtle px-4 pb-0 pt-3">
        <div class="flex min-w-0 items-baseline gap-2">
          <h1 data-testid="table-page-title" class="truncate text-[15px] font-semibold text-text">
            {table()?.name ?? i18n.t("kernel.dashboards.tables.table")}
          </h1>
          <Show when={table()?.description}>
            <p class="truncate text-[12.5px] text-text-tertiary">{table()?.description}</p>
          </Show>
          <Show when={table()?.backing}>
            {(b) => (
              <p
                data-testid="table-page-backing"
                class="flex min-w-0 items-center gap-1 truncate text-[12.5px] text-text-tertiary"
              >
                <Link2 size={12} class="shrink-0" />
                <span class="truncate">
                  {backingName(api, b()) ?? i18n.t("kernel.dashboards.tables.fromProjectShort")}
                </span>
              </p>
            )}
          </Show>
        </div>
        <div
          role="tablist"
          aria-label={i18n.t("kernel.dashboards.tables.table")}
          class="flex gap-1"
        >
          <For each={TABS}>
            {(t) => (
              <button
                type="button"
                role="tab"
                data-testid={`table-page-tab-${t}`}
                aria-selected={tab() === t}
                onClick={() => setTab(t)}
                class={cn(
                  "-mb-px border-b-2 px-3 py-1.5 text-[13px] transition-colors",
                  tab() === t
                    ? "border-accent font-medium text-text"
                    : "border-transparent text-text-secondary hover:text-text",
                )}
              >
                {i18n.t(`kernel.dashboards.tables.tab.${t}`)}
              </button>
            )}
          </For>
        </div>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <Switch>
          <Match when={tab() === "grid"}>
            <EditableTableBlock
              tableId={props.entityId}
              reloadKey={gridKey()}
              onTable={seen}
              focusRowId={focusRowId()}
              testid="table-page-grid"
            />
          </Match>
          <Match when={tab() === "settings"}>
            <Show when={table()} fallback={<Skeleton class="h-5 w-1/2" />}>
              {(t) => (
                <TableSettings
                  table={t()}
                  onChanged={(next) => {
                    seen(next)
                    setGridKey((k) => k + 1)
                  }}
                />
              )}
            </Show>
          </Match>
          <Match when={tab() === "history"}>
            <RowHistoryPanel
              tableId={props.entityId}
              columns={table()?.columns ?? []}
              title={i18n.t("kernel.dashboards.tables.history")}
              canUndo={table()?.myRole === "editor" || table()?.myRole === "owner"}
              testid="table-page-history"
              onUndone={() => setGridKey((k) => k + 1)}
            />
          </Match>
        </Switch>
      </div>
    </div>
  )
}

export default TablePage
