// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Table sync rules, the pure half: what a rule is, how it is checked against the table's columns,
// what a row asks for under it, and which column changes suspend it.
//
// A sync rule turns a row's state into an idempotent call to an app tool that declares a
// `syncTarget` contract (today the stock receipt contract, `stock_receive` v1): while the row's
// `when.column` holds one of `when.in`, the item its `target.link` names should have received
// `qty.column` units (of which `qty.minus` defective); otherwise nothing. The kernel keeps what it
// applied per item in a ledger (sync-ledger.ts) and moves each item by the difference, so an edit
// applies only its delta, leaving the state reverses, and a replay applies nothing twice.
//
// The rule never knows the app: the target tool's manifest says which link entities it takes and
// under which param (`syncTarget.links`), and the tool resolves them itself.

import { z } from "zod"
import type { StoredSyncRule } from "~/db/schema/kernel"
import { type Column, isRowLink, type LinkCell } from "~/modules/dashboards/tables/columns"

export const MAX_SYNC_RULES = 5
export const SYNC_RULE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/
/** Rows one write call may move under a rule before it waits for the owner's confirmation. */
export const BULK_CONFIRM_ROWS = 20

/** A table's sync rule (stored as is in dashboard_tables.sync_rules). */
export type SyncRule = StoredSyncRule

const colKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "a column key of this table")

/** A rule as an owner sends it (the system fields are the kernel's). */
export const syncRuleInputSchema = z
  .object({
    id: z.string().regex(SYNC_RULE_ID_RE, "a rule id is 1-40 of a-z, 0-9, _ and -").optional(),
    enabled: z.boolean().default(true),
    when: z.object({
      column: colKey,
      in: z.array(z.string().min(1).max(200)).min(1).max(20),
    }),
    qty: z.object({ column: colKey, minus: colKey.optional() }),
    target: z.object({
      link: colKey,
      through: colKey.optional(),
      tool: z.string().regex(/^[a-z][a-z0-9_-]*:[a-z][a-z0-9_]*$/, "a tool as <app>:<tool>"),
      location: z.string().min(1).max(200).optional(),
    }),
  })
  .strict()

export type SyncRuleInput = z.infer<typeof syncRuleInputSchema>

/** How an edit of a rule's meaning treats what was applied under the old one (A7). */
export type SyncRuleEditMode = "rebaseline" | "apply_difference"

export class SyncRuleError extends Error {
  constructor(
    message: string,
    readonly ruleId?: string,
  ) {
    super(message)
    this.name = "SyncRuleError"
  }
}

/** The parsed rules of a table row (`sync_rules`); a malformed entry is dropped, never thrown on. */
export function storedSyncRules(raw: unknown): SyncRule[] {
  if (!Array.isArray(raw)) return []
  const out: SyncRule[] = []
  for (const r of raw) {
    const parsed = syncRuleInputSchema
      .extend({
        id: z.string().regex(SYNC_RULE_ID_RE),
        authorId: z.string().optional(),
        enabledAt: z.string().optional(),
        suspended: z.object({ reason: z.string(), at: z.string() }).optional(),
      })
      .safeParse(r)
    if (parsed.success) out.push(parsed.data)
  }
  return out
}

/** The rule is live: on and not suspended. */
export function isLive(rule: SyncRule): boolean {
  return rule.enabled && !rule.suspended
}

/** The fields that give a rule its meaning: changing one is an edit the ledger must follow. */
export function ruleMeaning(rule: Pick<SyncRule, "when" | "qty" | "target">): string {
  return JSON.stringify({
    when: { column: rule.when.column, in: [...rule.when.in].sort() },
    qty: { column: rule.qty.column, minus: rule.qty.minus ?? null },
    target: {
      link: rule.target.link,
      through: rule.target.through ?? null,
      tool: rule.target.tool,
      location: rule.target.location ?? null,
    },
  })
}

export function splitTool(tool: string): { app: string; name: string } {
  const i = tool.indexOf(":")
  return { app: tool.slice(0, i), name: tool.slice(i + 1) }
}

/** What a target tool declares, as the checks need it. */
export interface SyncTargetInfo {
  app: string
  /** Link entity type of the target's own app -> the param the tool takes its id in. */
  links: Record<string, string>
}

/**
 * PURE. The rule's problems against this table's columns (the link's other table is checked by the
 * caller, which can read it). Empty = fine.
 */
export function ruleColumnProblems(
  rule: Pick<SyncRule, "when" | "qty" | "target">,
  columns: Column[],
  target: SyncTargetInfo,
): string[] {
  const problems: string[] = []
  const col = (key: string) => columns.find((c) => c.key === key)
  const when = col(rule.when.column)
  if (!when) problems.push(`when: no column '${rule.when.column}'`)
  else if (when.type !== "choice") {
    problems.push(`when: '${rule.when.column}' must be a choice column`)
  } else {
    const missing = rule.when.in.filter((v) => !(when.choices ?? []).includes(v))
    if (missing.length) {
      problems.push(`when: '${missing.join("', '")}' is not a choice of '${rule.when.column}'`)
    }
  }
  for (const [what, key] of [
    ["qty", rule.qty.column],
    ["qty.minus", rule.qty.minus],
  ] as const) {
    if (key === undefined) continue
    const c = col(key)
    if (!c) problems.push(`${what}: no column '${key}'`)
    else if (c.type !== "number") problems.push(`${what}: '${key}' must be a number column`)
  }
  if (rule.qty.minus !== undefined && rule.qty.minus === rule.qty.column) {
    problems.push("qty.minus: must be another column than qty")
  }
  const link = col(rule.target.link)
  if (!link) problems.push(`target.link: no column '${rule.target.link}'`)
  else if (link.type !== "link") {
    problems.push(`target.link: '${rule.target.link}' must be a link column`)
  } else if (isRowLink(link)) {
    if (!rule.target.through) {
      problems.push(
        `target.through: '${rule.target.link}' links another table's rows; name that table's link column to the item`,
      )
    }
  } else {
    if (rule.target.through) {
      problems.push(`target.through: only for a link to another table's rows`)
    }
    problems.push(...entityLinkProblems("target.link", link, target))
  }
  return problems
}

/** PURE. A link column fit to name the target's item: an entity of the target's app it takes. */
export function entityLinkProblems(what: string, link: Column, target: SyncTargetInfo): string[] {
  if (link.type !== "link" || isRowLink(link)) return [`${what}: '${link.key}' must link a record`]
  const entities = Object.keys(target.links)
  if (link.linkTo?.app !== target.app || !link.linkTo.entityType) {
    return [
      `${what}: '${link.key}' must link a ${target.app} record (${entities.join(", ") || "none accepted"})`,
    ]
  }
  if (!entities.includes(link.linkTo.entityType)) {
    return [`${what}: the target takes a ${entities.join(" or ")}, not a ${link.linkTo.entityType}`]
  }
  return []
}

/** What a row asks for under a rule. */
export interface RowDesired {
  /** The row is in one of the rule's states. */
  inState: boolean
  /** The item link: `<app>:<entityType>:<id>` and the param it goes in; null = no link. */
  link: { key: string; param: string; id: string } | null
  qty: number
  defects: number
  /** Why nothing can be applied though the row is in state (an empty quantity or link): applied
   *  amounts then stay as they are and the row shows this. */
  blocked: string | null
  /** When the rule's link goes through another table: the linked row the item was read from. */
  throughRow?: string | null
}

const label = (columns: Column[], key: string) => columns.find((c) => c.key === key)?.label ?? key

function isLinkCell(v: unknown): v is LinkCell {
  return (
    v !== null &&
    typeof v === "object" &&
    typeof (v as LinkCell).app === "string" &&
    typeof (v as LinkCell).entityType === "string" &&
    typeof (v as LinkCell).id === "string"
  )
}

/**
 * PURE. The row's desired state. `cells` null = the row is deleted. `through` is the linked row's
 * cells when the link goes through another table (null when that row is gone or unreadable).
 */
export function desiredOf(
  rule: Pick<SyncRule, "when" | "qty" | "target">,
  columns: Column[],
  cells: Record<string, unknown> | null,
  target: SyncTargetInfo,
  through?: { cells: Record<string, unknown> | null; label: string } | null,
): RowDesired {
  const none: RowDesired = { inState: false, link: null, qty: 0, defects: 0, blocked: null }
  if (!cells) return none
  const state = cells[rule.when.column]
  if (typeof state !== "string" || !rule.when.in.includes(state)) return none
  const blocked = (why: string): RowDesired => ({ ...none, inState: true, blocked: why })
  const qty = cells[rule.qty.column]
  if (qty === undefined || qty === null || qty === "") {
    return blocked(`not applied: ${label(columns, rule.qty.column)} is empty`)
  }
  if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 0) {
    return blocked(`not applied: ${label(columns, rule.qty.column)} is not a whole number`)
  }
  let defects = 0
  if (rule.qty.minus !== undefined) {
    const d = cells[rule.qty.minus]
    if (d !== undefined && d !== null && d !== "") {
      if (typeof d !== "number" || !Number.isInteger(d) || d < 0) {
        return blocked(`not applied: ${label(columns, rule.qty.minus)} is not a whole number`)
      }
      if (d > qty) {
        return blocked(
          `not applied: ${label(columns, rule.qty.minus)} (${d}) is more than ${label(columns, rule.qty.column)} (${qty})`,
        )
      }
      defects = d
    }
  }
  let link: unknown = cells[rule.target.link]
  if (!isLinkCell(link)) return blocked(`not applied: ${label(columns, rule.target.link)} is empty`)
  if (rule.target.through) {
    if (!through?.cells) {
      return blocked(`not applied: the linked ${label(columns, rule.target.link)} row is gone`)
    }
    link = through.cells[rule.target.through]
    if (!isLinkCell(link)) {
      return blocked(`not applied: the linked row's ${through.label} is empty`)
    }
  }
  const param = link.app === target.app ? target.links[link.entityType] : undefined
  if (!param) {
    return blocked(`not applied: a ${link.app} ${link.entityType} is not an item this rule moves`)
  }
  return {
    inState: true,
    link: { key: `${link.app}:${link.entityType}:${link.id}`, param, id: link.id },
    qty,
    defects,
    blocked: null,
  }
}

/**
 * PURE. Why a column change suspends each live rule it touches (A7): a rule column dropped or
 * retyped, a state value no longer a choice, the link pointing elsewhere. Rules not listed are fine.
 */
/**
 * PURE. The rules of OTHER tables whose link goes through `tableId` and whose `through` column of
 * it was removed, retyped or re-pointed by this column change: suspended like a rule whose own
 * column changed (a later row edit must never move stock from one item to another unasked).
 */
export function throughSuspensions(
  tableId: string,
  others: Array<{ id: string; columns: Column[]; rules: SyncRule[] }>,
  before: Column[],
  after: Column[],
): Array<{ tableId: string; ruleId: string; reason: string }> {
  const out: Array<{ tableId: string; ruleId: string; reason: string }> = []
  for (const other of others) {
    for (const rule of other.rules) {
      if (!isLive(rule) || !rule.target.through) continue
      const link = other.columns.find((c) => c.key === rule.target.link)
      if (link?.linkTo?.table !== tableId) continue
      const key = rule.target.through
      const was = before.find((c) => c.key === key)
      const now = after.find((c) => c.key === key)
      const reason = !now
        ? `the column '${was?.label ?? key}' of the linked table was removed`
        : was &&
            (was.type !== now.type ||
              JSON.stringify(was.linkTo ?? null) !== JSON.stringify(now.linkTo ?? null))
          ? `the column '${now.label}' of the linked table changed`
          : null
      if (reason) out.push({ tableId: other.id, ruleId: rule.id, reason })
    }
  }
  return out
}

export function suspensions(
  rules: SyncRule[],
  before: Column[],
  after: Column[],
): Array<{ ruleId: string; reason: string }> {
  const out: Array<{ ruleId: string; reason: string }> = []
  for (const rule of rules) {
    if (!isLive(rule)) continue
    const keys = [rule.when.column, rule.qty.column, rule.qty.minus, rule.target.link].filter(
      (k): k is string => typeof k === "string",
    )
    let reason: string | null = null
    for (const key of keys) {
      const was = before.find((c) => c.key === key)
      const now = after.find((c) => c.key === key)
      if (!now) {
        reason = `the column '${was?.label ?? key}' was removed`
        break
      }
      if (was && was.type !== now.type) {
        reason = `the column '${now.label}' changed type`
        break
      }
      if (was && JSON.stringify(was.linkTo ?? null) !== JSON.stringify(now.linkTo ?? null)) {
        reason = `the column '${now.label}' links something else now`
        break
      }
    }
    if (!reason) {
      const when = after.find((c) => c.key === rule.when.column)
      const gone = rule.when.in.filter((v) => !(when?.choices ?? []).includes(v))
      if (gone.length) {
        reason = `the choice '${gone.join("', '")}' of '${when?.label ?? rule.when.column}' was renamed or removed`
      }
    }
    if (reason) out.push({ ruleId: rule.id, reason })
  }
  return out
}
