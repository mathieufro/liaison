// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Why a table column or cell is empty on this read, as a dashboard table says it: a column whose
// read failed is "Not available", a lookup cell no tool row matched is "No match"; hovering shows
// the reason. Shared by the Tables grid (EditableTableBlock) and the dashboard table block.
import type { Component } from "solid-js"
import { cn } from "~/lib/cn"
import { useI18n } from "~/modules/i18n/i18n-context"

/** A column's read failed: "Not available", the reason on hover. */
export const ColumnNoteBadge: Component<{ note: string; testid: string; class?: string }> = (p) => {
  const i18n = useI18n()
  return (
    <span
      data-testid={p.testid}
      role="note"
      title={p.note}
      class={cn("text-[11px] font-normal text-text-tertiary", p.class)}
    >
      {i18n.t("kernel.dashboards.tables.lookupUnavailable")}
    </span>
  )
}

/** One lookup cell matched no tool row: "No match", the value on hover. */
export const CellNoteBadge: Component<{ note: string; testid: string }> = (p) => {
  const i18n = useI18n()
  return (
    <span data-testid={p.testid} role="note" title={p.note} class="text-[11px] text-text-tertiary">
      {i18n.t("kernel.dashboards.tables.lookupNoMatch")}
    </span>
  )
}
