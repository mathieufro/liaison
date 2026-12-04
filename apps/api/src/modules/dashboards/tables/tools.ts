// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The agent's dashboard table tools (S9), registered with the dashboard tools:
//  - tables_list, tables_get, tables_query: reads, under the person's RLS (a table not shared
//    with them does not exist for their agent). tables_query is also a dashboard source.
//  - tables_rows_write: up to 50 row ops, all or none. Applies at once, unless the table's
//    "agent row writes need approval" switch is on: then one card lists every op. Its readers
//    are the table's (scope taint judges the write by them, `sinkReadersResource`).
//  - tables_edit: create a table, change its columns or settings, delete it. Always waits for a
//    person's approval when an agent asks (A6); a person's own REST call never does.
// Deciders: the table's owner while it is restricted to some people or roles, the dashboards
// admins when the whole organisation sees it (as for dashboards, tools.ts restrictedDecider).

import { and, eq } from "drizzle-orm"
import { z } from "zod"
import type { RlsClient } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { dashboards, dashboardTables } from "~/db/schema/kernel"
import {
  type ApprovalSummarizer,
  approvalResourceOwnerRegistry,
  tableBackingRegistry,
  toolRegistry,
} from "~/modules/apps/app-registries"
import { registerApprovalSummarizer } from "~/modules/apps/approval-summarizers"
import type { ToolOrigin } from "~/modules/apps/execute-tool"
import { backingProvider, backingSchema, parseBacking } from "~/modules/dashboards/tables/backing"
import {
  type Column,
  columnOptionsOpSchema,
  columnSchema,
  DEFAULT_MONTHS_HORIZON,
  type Emphasis,
  isMonthly,
  type RollupDef,
} from "~/modules/dashboards/tables/columns"
import { OWNERLESS_MESSAGE } from "~/modules/dashboards/tables/ownerless"
import {
  ADMIN_SCOPE,
  type ColumnOptionsOp,
  type CreateTableInput,
  checkCreateTable,
  checkUpdateTable,
  createTable,
  deleteTable,
  getTable,
  getTableSharing,
  listRows,
  listTables,
  MAX_OPS_PER_WRITE,
  READ_SCOPE,
  type Row,
  type RowOp,
  TABLE_ERROR_STATUS,
  TABLE_RESOURCE,
  TableError,
  type UpdateTableInput,
  updateTable,
  WRITE_SCOPE,
  writeRows,
} from "~/modules/dashboards/tables/service"
import {
  checkSyncRuleSet,
  listSyncTargets,
  previewSyncRules,
  type SetSyncRulesInput,
  setSyncRules,
} from "~/modules/dashboards/tables/sync-api"
import { isLedgerCurrent } from "~/modules/dashboards/tables/sync-ledger"
import { MAX_SYNC_RULES } from "~/modules/dashboards/tables/sync-rules"
import { viewerOf } from "~/modules/dashboards/tools"
import { ownerOnlyText } from "~/modules/permissions/refusal"

/** Where a table's rows live: the scope taint's write target for row writes. */
const ROWS_SINK = "kernel.app_documents"
const TABLES_SINK = "kernel.dashboard_tables"

interface HandlerCtx {
  userId: string
  orgId: string
  db: RlsClient
  scopes?: string[]
  dimensionGrants?: Record<string, string[]>
  /** Set on an approved re-entry: the approval the change is recorded under. */
  approvalRequestId?: string
  /** Where the call came from (execute-tool.ts sets it on every kernel handler's ctx). */
  origin?: ToolOrigin
  /** The app that made this call app-to-app (execute-tool.ts), when one did. */
  callerApp?: string
}

type Handler = (params: unknown, ctx: any) => Promise<unknown>

/** A refusal as the tool's error, with the column or row it names. */
function asToolError(err: unknown) {
  if (!(err instanceof TableError)) throw err
  return {
    error: {
      code: err.code,
      message: err.message,
      retryable: err.code === "invalid_cell" || err.code === "version_conflict",
      status: TABLE_ERROR_STATUS[err.code],
      ...(err.details.column || err.details.rowId || err.details.current
        ? {
            body: {
              ...(err.details.column ? { column: err.details.column } : {}),
              ...(err.details.rowId ? { rowId: err.details.rowId } : {}),
              ...(err.details.current ? { current: compactRow(err.details.current) } : {}),
            },
          }
        : {}),
    },
  }
}

async function guarded<T>(fn: () => Promise<T>) {
  try {
    return await fn()
  } catch (err) {
    return asToolError(err)
  }
}

function compactRow(r: Row) {
  return {
    id: r.id,
    version: r.version,
    ...(r.recordVersion !== undefined ? { recordVersion: r.recordVersion } : {}),
    cells: r.cells,
    updatedAt: r.updatedAt,
    updatedBy: r.updatedBy.label,
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface StoredTable {
  name: string
  orgAccess: "none" | "viewer" | "editor"
  ownerUserId: string | null
  agentWritesNeedApproval: boolean
  backing: unknown
}

/** A table's sharing and switch, read for the gate and its routing (before the handler runs). */
async function storedTable(orgId: string, id: unknown): Promise<StoredTable | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null
  return withPrivilegedDb(orgId, "dashboard-table-gate", async (tx) => {
    const [row] = await tx
      .select({
        name: dashboardTables.name,
        orgAccess: dashboardTables.orgAccess,
        ownerUserId: dashboardTables.ownerUserId,
        agentWritesNeedApproval: dashboardTables.agentWritesNeedApproval,
        backing: dashboardTables.backing,
      })
      .from(dashboardTables)
      .where(and(eq(dashboardTables.id, id), eq(dashboardTables.orgId, orgId)))
      .limit(1)
    return row ?? null
  })
}

/**
 * A row write that changes a backed table's read-through cells lands in the backing app's records,
 * which every reader of those records reads, whoever the table is shared with: the scope taint
 * judges it as the app's own write tool (`writeTool`), exactly as a direct call of it. A write of
 * the table's own columns only (or of a plain table) is judged by the table's sharing.
 */
async function backedWriteJudgedAs(orgId: string, params: unknown): Promise<string | null> {
  const p = (params ?? {}) as { tableId?: unknown; ops?: unknown }
  const backing = parseBacking((await storedTable(orgId, p.tableId))?.backing)
  if (!backing) return null
  const ops = Array.isArray(p.ops) ? (p.ops as Array<{ op?: unknown; cells?: unknown }>) : []
  const writesRecord = ops.some(
    (op) =>
      op?.op === "add" ||
      (op?.cells !== null &&
        typeof op?.cells === "object" &&
        Object.keys(op.cells as object).some((k) => backing.fields.includes(k))),
  )
  if (!writesRecord) return null
  const provider = await backingProvider(orgId, backing)
  // No provider: an undeclared target, so a tainted write parks (fails closed).
  return provider ? `${backing.app}:${provider.writeTool}` : "undeclared"
}

/**
 * Who decides an agent's change to a table: null (the dashboards admins) when the whole
 * organisation sees it; its owner while it is restricted (else the requester), so nobody who
 * cannot see it reads its card.
 */
async function tableDecider(
  orgId: string,
  id: unknown,
  requestedBy: string,
): Promise<string | null> {
  const stored = await storedTable(orgId, id)
  if (!stored) return requestedBy
  if (stored.orgAccess !== "none") return null
  // An ownerless restricted table never reaches here for a gated call (refused first by
  // `ownerlessRefusal`); were it to, its decider is nobody the requester could stand in for.
  if (!stored.ownerUserId) throw new TableError("forbidden", OWNERLESS_MESSAGE)
  return stored.ownerUserId
}

/**
 * A gated change to a restricted table with no owner (its owner was erased) has no decider: the
 * requester must never decide it for their own agent. Refused before any approval is staged.
 */
async function ownerlessRefusal(orgId: string, id: unknown, gated: boolean) {
  if (!gated) return null
  const stored = await storedTable(orgId, id)
  if (stored?.orgAccess !== "none" || stored.ownerUserId) return null
  return asToolError(new TableError("forbidden", OWNERLESS_MESSAGE))
}

/** Who decides a new table: the requester for their own, the admins for an org-wide one. */
async function createDecider(
  orgId: string,
  params: Record<string, unknown>,
  requestedBy: string,
): Promise<string | null> {
  if (params.orgAccess === "viewer" || params.orgAccess === "editor") return null
  const from = params.fromDashboardId
  if (typeof from !== "string" || !UUID.test(from)) return requestedBy
  const dash = await withPrivilegedDb(orgId, "dashboard-table-create-gate", async (tx) => {
    const [d] = await tx
      .select({ orgAccess: dashboards.orgAccess, ownerUserId: dashboards.ownerUserId })
      .from(dashboards)
      .where(and(eq(dashboards.id, from), eq(dashboards.orgId, orgId)))
      .limit(1)
    return d ?? null
  })
  if (!dash) return requestedBy
  return dash.orgAccess !== "none" ? null : (dash.ownerUserId ?? requestedBy)
}

// ── Cards ───────────────────────────────────────────────────────────────────

const cellText = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "(empty)"
  if (Array.isArray(v)) return v.join(", ")
  if (typeof v === "object") return String((v as { label?: unknown }).label ?? JSON.stringify(v))
  return String(v)
}

function cellsWords(cells: Record<string, unknown> | undefined, labels: Map<string, string>) {
  return Object.entries(cells ?? {})
    .map(([k, v]) => `${labels.get(k) ?? k} = ${cellText(v)}`)
    .join(", ")
    .slice(0, 450)
}

async function cardTable(tx: RlsClient, id: unknown) {
  if (typeof id !== "string" || !UUID.test(id)) return null
  const [row] = await tx
    .select({ name: dashboardTables.name, columns: dashboardTables.columns })
    .from(dashboardTables)
    .where(eq(dashboardTables.id, id))
    .limit(1)
  return row ?? null
}

/** Each stored column's label by key, read from the jsonb row as it is (a card never throws). */
function columnLabels(columns: Record<string, unknown>[] | undefined): Map<string, string> {
  const out = new Map<string, string>()
  for (const c of columns ?? []) {
    if (typeof c.key === "string" && typeof c.label === "string") out.set(c.key, c.label)
  }
  return out
}

const summarizeRowsWrite: ApprovalSummarizer = async (raw, ctx) => {
  const p = (raw ?? {}) as { tableId?: string; ops?: RowOp[] }
  const table = await cardTable(ctx.tx, p.tableId)
  const labels = columnLabels(table?.columns)
  const ops = Array.isArray(p.ops) ? p.ops.slice(0, 50) : []
  return {
    kind: "dashboard_table_rows",
    title:
      `Change ${ops.length} row${ops.length === 1 ? "" : "s"} of the table "${table?.name ?? "a table"}"`.slice(
        0,
        200,
      ),
    subtitle: "All changes apply together. Every change is recorded and can be undone.",
    impact: "internal",
    lines: ops.map((op, i) => {
      const n = `${i + 1}. `
      if (op.op === "add") return `${n}Add a row: ${cellsWords(op.cells, labels)}`
      if (op.op === "update") return `${n}Row ${op.id.slice(0, 8)}: ${cellsWords(op.cells, labels)}`
      return `${n}Delete row ${String((op as { id?: string }).id ?? "").slice(0, 8)}`
    }),
  }
}

const COLUMN_TYPE_WORDS: Record<string, string> = {
  text: "text",
  number: "number",
  amount: "amount",
  date: "date",
  choice: "one choice",
  choices: "several choices",
  checkbox: "checkbox",
  person: "person",
  link: "link to a record",
  months: "a number per month",
  lookup: "lookup",
  rollup: "rollup",
  formula: "formula",
}

/** An app's name as people read it: "shopify" is "Shopify". */
function appWords(app: string): string {
  const words = app.replace(/[-_]+/g, " ").trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A link column in words: "link to a Shopify product", "link to an Invoicing record". */
export function linkWords(
  linkTo: { app: string; entityType?: string; table?: string } | undefined,
): string {
  if (!linkTo) return "link to a record"
  if (linkTo.table) return `link to a row of the table ${linkTo.table}`
  const what = `${appWords(linkTo.app)} ${linkTo.entityType ? linkTo.entityType.replace(/[-_]+/g, " ") : "record"}`
  return `link to ${/^[aeiou]/i.test(what) ? "an" : "a"} ${what}`
}

function columnWords(c: Partial<Column>): string {
  const type =
    c.type === "link"
      ? linkWords(c.linkTo)
      : c.type === "lookup" && c.lookup
        ? `${c.lookup.valueType} read live from ${c.lookup.source.tool} (its ${c.lookup.value}, matched on ${c.lookup.match.on})`
        : c.type === "rollup" && c.rollup
          ? rollupWords(c.rollup)
          : c.type === "formula" && c.formula
            ? `formula ${c.formula.expr}`
            : (COLUMN_TYPE_WORDS[String(c.type)] ?? String(c.type))
  const extra =
    c.type === "amount" && c.currency
      ? ` in ${c.currency}`
      : (c.type === "choice" || c.type === "choices") && c.choices
        ? ` (${c.choices.join(", ")})`
        : isMonthly({ type: c.type ?? "text", ...(c.rollup ? { rollup: c.rollup } : {}) }) ||
            (c.type === "formula" && (c.horizon !== undefined || c.fromOffset !== undefined))
          ? `, ${c.horizon ?? DEFAULT_MONTHS_HORIZON} months from ${c.fromOffset === 1 ? "next" : "this"} month`
          : ""
  const emphasis = c.emphasis ? `, ${emphasisWords(c.emphasis)}` : ""
  return `"${String(c.label ?? c.key)}" (${String(c.key)}): ${type}${extra}${emphasis}${c.required ? ", required" : ""}`
}

/** A rollup in words: "the sum of qty of the rows of table <id> linking here by product". */
function rollupWords(r: RollupDef): string {
  const what = r.agg === "count" ? "the count" : `the sum of ${r.value}`
  const where = r.where && Object.keys(r.where).length ? ` where ${JSON.stringify(r.where)}` : ""
  const month = r.byMonth ? `, by month of ${r.byMonth}` : ""
  return `${what} of the rows of the table ${r.table} linking here by ${r.link}${where}${month}`
}

function emphasisWords(e: Emphasis): string {
  return e === "nonzero" ? "values other than 0 stand out" : "values below 0 stand out"
}

/** One setOptions change as a card line names it. */
function optionsWords(o: ColumnOptionsOp, label: string): string {
  const parts = [
    ...(o.horizon !== undefined ? [`${o.horizon} months shown`] : []),
    ...(o.fromOffset !== undefined
      ? [o.fromOffset === 1 ? "from next month" : "from this month"]
      : []),
    ...(o.emphasis === null ? ["no emphasis"] : o.emphasis ? [emphasisWords(o.emphasis)] : []),
  ]
  return `Column "${label}": ${parts.join(", ") || "no change"}`
}

const summarizeEdit: ApprovalSummarizer = async (raw, ctx) => {
  const p = (raw ?? {}) as EditParams
  if (p.action === "create") {
    const cols = Array.isArray(p.columns) ? (p.columns as Partial<Column>[]) : []
    const shared =
      p.fromDashboardId !== undefined
        ? "Shared like the dashboard it is made from."
        : p.orgAccess && p.orgAccess !== "none"
          ? `Everyone in the organisation gets ${p.orgAccess} access.`
          : "Only you see it until you share it."
    return {
      kind: "dashboard_table_edit",
      title: `Create the table "${String(p.name ?? "")}"`.slice(0, 200),
      subtitle: shared,
      impact: "internal",
      lines: [
        ...cols.slice(0, 40).map((c, i) => `${i + 1}. Column ${columnWords(c)}`),
        ...(p.agentWritesNeedApproval ? ["Agents' row changes will wait for an approval."] : []),
      ].slice(0, 50),
    }
  }
  const table = await cardTable(ctx.tx, p.tableId)
  const name = table?.name ?? "a table"
  if (p.action === "delete") {
    return {
      kind: "dashboard_table_edit",
      title: `Delete the table "${name}"`.slice(0, 200),
      impact: "internal",
      lines: [
        "Its rows are deleted with it, and every block reading it shows an error.",
        "Its change history is kept for retention only.",
      ],
    }
  }
  const labels = columnLabels(table?.columns)
  const cols = (p.columns ?? {}) as {
    add?: Partial<Column>[]
    rename?: { key: string; label: string }[]
    setChoices?: { key: string; choices: string[] }[]
    setOptions?: ColumnOptionsOp[]
    drop?: string[]
  }
  const lines = [
    ...(p.name !== undefined ? [`Rename it "${p.name}"`] : []),
    ...(p.description !== undefined ? ["Change its description"] : []),
    ...(p.agentWritesNeedApproval !== undefined
      ? [
          p.agentWritesNeedApproval
            ? "Agents' row changes will wait for an approval"
            : "Agents' row changes apply at once (recorded, undoable)",
        ]
      : []),
    ...(cols.add ?? []).map((c) => `Add the column ${columnWords(c)}`),
    ...(cols.rename ?? []).map(
      (r) => `Rename the column "${labels.get(r.key) ?? r.key}" to "${r.label}"`,
    ),
    ...(cols.setChoices ?? []).map(
      (c) => `Choices of "${labels.get(c.key) ?? c.key}": ${c.choices.join(", ")}`,
    ),
    ...(cols.setOptions ?? []).map((o) => optionsWords(o, labels.get(o.key) ?? o.key)),
    ...(cols.drop ?? []).map(
      (k) => `Drop the column "${labels.get(k) ?? k}" (its values stay in the history)`,
    ),
  ]
  return {
    kind: "dashboard_table_edit",
    title: `Change the table "${name}"`.slice(0, 200),
    impact: "internal",
    lines: lines.map((l, i) => `${i + 1}. ${l}`.slice(0, 500)).slice(0, 50),
  }
}

// ── Params ──────────────────────────────────────────────────────────────────

const cells = z
  .record(z.string(), z.unknown())
  .describe(
    '{columnKey: value}: text and dates (YYYY-MM-DD) as strings, numbers and amounts as numbers, a choice as one of its choices, choices as a list, a checkbox as true/false, a person as a user id (kernel__users_search), a link as {app, entityType, id, label}, a months cell as {"YYYY-MM": number or null} naming only the months to change (null clears that month, the others stay). null empties a cell.',
  )
const rowOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), cells }).strict(),
  z
    .object({
      op: z.literal("update"),
      id: z.string().min(1).max(200),
      // 0: a backed table's row whose own cells were never written (tables/backing.ts).
      ifVersion: z.number().int().min(0).describe("The row's version from kernel__tables_query"),
      cells,
      ifRecordVersion: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe(
          "A backed table: the row's recordVersion from kernel__tables_query, needed to change a read-through cell",
        ),
    })
    .strict(),
  z
    .object({
      op: z.literal("delete"),
      id: z.string().min(1).max(200),
      ifVersion: z.number().int().min(1),
    })
    .strict(),
])

const columnOps = z
  .object({
    add: z.array(columnSchema).max(40).optional(),
    rename: z
      .array(z.object({ key: z.string(), label: z.string().min(1).max(80) }).strict())
      .max(40)
      .optional(),
    setChoices: z
      .array(
        z
          .object({ key: z.string(), choices: z.array(z.string().min(1).max(80)).min(1).max(100) })
          .strict(),
      )
      .max(40)
      .optional(),
    setOptions: z.array(columnOptionsOpSchema).max(40).optional(),
    drop: z.array(z.string()).max(40).optional(),
  })
  .strict()

const editVariants = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("create"),
      name: z.string().trim().min(1).max(120),
      description: z.string().max(2000).optional(),
      columns: z.array(columnSchema).max(40),
      agentWritesNeedApproval: z.boolean().optional(),
      fromDashboardId: z
        .string()
        .uuid()
        .optional()
        .describe("Share the table exactly like this dashboard (the one it will show on)"),
      orgAccess: z.enum(["none", "viewer", "editor"]).optional(),
      backing: backingSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("alter"),
      tableId: z.string().uuid(),
      ifVersion: z.number().int().min(1),
      name: z.string().trim().min(1).max(120).optional(),
      description: z.string().max(2000).nullable().optional(),
      agentWritesNeedApproval: z.boolean().optional(),
      columns: columnOps.optional(),
      backing: backingSchema.nullable().optional(),
    })
    .strict(),
  z.object({ action: z.literal("delete"), tableId: z.string().uuid() }).strict(),
])
type EditVariant = z.infer<typeof editVariants>

/** A create call as the service takes it (the handler and the check before the gate alike). */
function createInput(p: Extract<EditVariant, { action: "create" }>): CreateTableInput {
  return {
    name: p.name,
    ...(p.description ? { description: p.description } : {}),
    columns: p.columns,
    ...(p.agentWritesNeedApproval !== undefined
      ? { agentWritesNeedApproval: p.agentWritesNeedApproval }
      : {}),
    ...(p.fromDashboardId ? { fromDashboardId: p.fromDashboardId } : {}),
    ...(p.orgAccess ? { orgAccess: p.orgAccess } : {}),
    ...(p.backing ? { backing: p.backing } : {}),
  }
}

/** An alter call as the service takes it. */
function updateInput(p: Extract<EditVariant, { action: "alter" }>): UpdateTableInput {
  return {
    ifVersion: p.ifVersion,
    ...(p.name !== undefined ? { name: p.name } : {}),
    ...(p.description !== undefined ? { description: p.description } : {}),
    ...(p.agentWritesNeedApproval !== undefined
      ? { agentWritesNeedApproval: p.agentWritesNeedApproval }
      : {}),
    ...(p.columns ? { columns: p.columns } : {}),
    ...(p.backing !== undefined ? { backing: p.backing } : {}),
  }
}

/** The params a model sees: one object (a tool's params must be an object schema), each
 *  call checked against its action's variant above. */
const editParams = z
  .object({
    action: z.enum(["create", "alter", "delete"]),
    tableId: z.string().uuid().optional().describe("alter, delete"),
    ifVersion: z.number().int().min(1).optional().describe("alter: the table's version"),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).nullable().optional(),
    columns: z
      .union([z.array(columnSchema).max(40), columnOps])
      .optional()
      .describe("create: the columns; alter: {add?, rename?, setChoices?, setOptions?, drop?}"),
    agentWritesNeedApproval: z.boolean().optional(),
    fromDashboardId: z
      .string()
      .uuid()
      .optional()
      .describe("create: share the table exactly like this dashboard (the one it will show on)"),
    orgAccess: z.enum(["none", "viewer", "editor"]).optional().describe("create"),
    backing: backingSchema
      .nullable()
      .optional()
      .describe(
        "create, alter: make the rows the records of one parent record of an app that offers it (the tool's description lists them; the app's instructions name the fields); null (alter) makes it plain",
      ),
  })
  .strict()
  .superRefine((value, ctx) => {
    const variant = editVariants.safeParse(value)
    if (!variant.success) for (const issue of variant.error.issues) ctx.addIssue({ ...issue })
  })
/** The params as the card reads them (validated by the time a card is made, loosely typed here). */
interface EditParams {
  action?: "create" | "alter" | "delete"
  tableId?: string
  name?: string
  description?: string | null
  agentWritesNeedApproval?: boolean
  fromDashboardId?: string
  orgAccess?: "none" | "viewer" | "editor"
  columns?: unknown
  backing?: unknown
}

const TABLES_EDIT_DESCRIPTION =
  'Create a dashboard table, change it, or delete it; always waits for a person\'s approval. {action:"create", name, columns:[{key, label, type, required?, choices?, currency?, linkTo?, lookup?, rollup?, formula?, horizon?, fromOffset?, emphasis?}], fromDashboardId? (shared like that dashboard), agentWritesNeedApproval?}; {action:"alter", tableId, ifVersion, name?, description?, agentWritesNeedApproval?, columns?: {add?, rename?: [{key,label}], setChoices?: [{key,choices}], setOptions?: [{key, horizon?, fromOffset?, emphasis? (null removes it)}], drop?: [keys]}}; {action:"delete", tableId}. backing (create, alter) {app, entity, parentId, fields:[...]} makes the rows the records of one parent record of an app: fields names the record values read through (the app\'s instructions list them), edits to them change the record in its app (pass the row\'s recordVersion as ifRecordVersion), and columns are only the table\'s own, kept per record: never repeat a key that is in backing.fields (give an own column another key). Column types: text, number, amount (+currency), date, choice, choices, checkbox, person, link, lookup, months, rollup, formula. A link column linking the rows of another dashboard table has linkTo {app:"kernel", entityType:"table_row", table:<table id>} (you must be able to read that table); its cell is {app:"kernel", entityType:"table_row", id:<row id>, label:<the row\'s first text column>}, and a link to a row deleted since reads with missing:true. A rollup column is read-only, computed on every read from the rows of another table that link to each row of this one, as each reader (empty with a note in columnNotes for a reader who cannot read that table): {key, label, type:"rollup", rollup:{table:<other table id>, link:<its link column whose linkTo.table is this table>, value:<its number or amount column>|null, agg:"sum"|"count" (count: value null), where?:<a tables_query where on that table>, byMonth?:<its date column>}}, optional emphasis; without byMonth the cell is a number (0 when no row links), with byMonth it is {"YYYY-MM": number} like a months column, shown over horizon and fromOffset (setOptions changes them). Add a rollup with alter once the other table has its link column; it cannot be written, required, filtered or sorted on. A lookup column is read-only, read live from an app\'s read tool as each reader (their access; empty with a note for a reader who may not run it): {key, label, type:"lookup", lookup:{source:{tool:"<app>:<tool>", params?, rowsPath?}, match:{field:<path in the tool\'s rows>, on:<this table\'s column key>}, value:<path in the matched row>, valueType:"number"|"text"}}; the tool must be a dashboard source (kernel__dashboards_sources) you may call, read once per table read; a link column matches by its record id, another by its text (case-insensitive); several matching tool rows add up (number) or join (text); a lookup cannot be written, required, filtered or sorted on, and to change one drop it and add another key. A months column holds one number per month, typed by people (planned deliveries per month, a monthly budget): horizon 1-12 months shown (default 3), fromOffset 0 starts at the current month (default), 1 at the next, in the organisation timezone; its cell is {"YYYY-MM": number}, and tables_get gives each months column its current months. A formula column is read-only, computed on every read from the other columns of its row: {key, label, type:"formula", formula:{expr:"stock - sold + cumsum(expected)"}, horizon?, fromOffset?, emphasis?}; expr uses + - * / and parentheses, numbers, and the keys of the number, amount, number lookup, rollup, months and formula columns of the table; functions min, max, abs, round(x, decimals), cumsum(x) (running sum across the months shown), ifempty(x, fallback) (the fallback where x is empty, e.g. ifempty(shop_stock, stock); a lookup with no matching row is empty, a lookup whose read failed is not: the formula is then empty with a note). A formula that reads a months column, a rollup by month or calls cumsum is months-shaped: its cell is {"YYYY-MM": number} over its own horizon/fromOffset (default 3 months from this month), computed month by month, single numbers applied to every month. An empty number operand empties the result; a month without a value in a months operand counts as 0; a division by zero empties that value. Unknown keys, text or date columns, and formulas reading each other in a circle are refused; a formula cannot be written, required, filtered or sorted on. emphasis on a number, amount, months, rollup or formula column draws a value bold in the accent colour: "nonzero" (any value but 0) or "negative" (below 0). A key is lowercase a-z, 0-9, _ and never changes. To show a table on a dashboard, add a block with source {kind:"table", table:<id>} (map.editable true for a table people edit) with kernel__dashboards_edit in the same turn: both wait on one card.'

/**
 * The table backings the org's apps declare (`entities.<e>.tableBacking`), as tables_edit names
 * them: read from the registry, so the kernel's own text names no app.
 */
export function backingHint(orgId: string): string {
  const offered = [...tableBackingRegistry.snapshotUnder([orgId]).entries()].map(([raw, decl]) => {
    const [, app, entity] = raw.split("\0")
    return `{app:"${app}", entity:"${entity}", parentId:<its ${decl.parent}'s id>}`
  })
  return offered.length > 0 ? ` Backings offered here: ${offered.join(", ")}.` : ""
}

// ── Sync rules ──────────────────────────────────────────────────────────────

const syncRulesSetParams = z.object({
  tableId: z.string().uuid(),
  ifVersion: z.number().int().min(1),
  rules: z.array(z.record(z.string(), z.unknown())).max(MAX_SYNC_RULES),
  modes: z.record(z.string(), z.enum(["rebaseline", "apply_difference"])).optional(),
  dryRun: z.boolean().optional(),
})
type SyncRulesSetParams = z.infer<typeof syncRulesSetParams>

const setInput = (p: SyncRulesSetParams): SetSyncRulesInput => ({
  ifVersion: p.ifVersion,
  rules: p.rules,
  ...(p.modes ? { modes: p.modes } : {}),
})

/** One rule, as its card reads it: when it acts, what it moves, where. */
export function syncRuleWords(raw: unknown, labels: Map<string, string>): string {
  const r = (raw ?? {}) as {
    id?: unknown
    enabled?: unknown
    when?: { column?: unknown; in?: unknown }
    qty?: { column?: unknown; minus?: unknown }
    target?: { link?: unknown; tool?: unknown; location?: unknown }
  }
  const col = (k: unknown) => `"${labels.get(String(k)) ?? String(k ?? "")}"`
  const listed = r.when?.in
  const values = Array.isArray(listed) ? listed.map(String).join(", ") : ""
  const qty = r.qty?.minus ? `${col(r.qty?.column)} minus ${col(r.qty?.minus)}` : col(r.qty?.column)
  const where = r.target?.location ? ` at ${String(r.target.location)}` : ""
  const off = r.enabled === false ? " (off)" : ""
  return `Rule ${r.id ? `'${String(r.id)}'` : "(new)"}${off}: when ${col(r.when?.column)} is ${values}, ${String(r.target?.tool ?? "")} receives ${qty} for the item in ${col(r.target?.link)}${where}`
}

const summarizeSyncRulesSet: ApprovalSummarizer = async (raw, ctx) => {
  const p = (raw ?? {}) as Partial<SyncRulesSetParams>
  const table = await cardTable(ctx.tx, p.tableId)
  const labels = columnLabels(table?.columns)
  const rules = Array.isArray(p.rules) ? p.rules : []
  const modes = Object.entries(p.modes ?? {}).map(([id, m]) =>
    m === "rebaseline"
      ? `Rule '${id}' changed: what was applied stands for the new rule (nothing moves now)`
      : `Rule '${id}' changed: rows move by the difference with what was applied`,
  )
  return {
    kind: "dashboard_table_edit",
    title: `Change the sync rules of the table "${table?.name ?? "a table"}"`.slice(0, 200),
    subtitle: "A rule moves stock (or another app's records) when a row reaches a state.",
    impact: "internal",
    lines: [
      ...(rules.length === 0 ? ["Remove every sync rule (nothing applied is reversed)"] : []),
      ...rules.map((r) => syncRuleWords(r, labels)),
      ...modes,
    ]
      .map((l, i) => `${i + 1}. ${l}`.slice(0, 500))
      .slice(0, 50),
  }
}

const SYNC_RULES_SET_DESCRIPTION = `Set the sync rules of a dashboard table you own (the whole list, up to ${MAX_SYNC_RULES}): a rule turns a row's state into a change in another app, such as stock received when a delivery row is marked arrived. Waits for a person's approval when an agent asks. Read the table, its current rules and the tools a rule may target with kernel__tables_sync_rules_get first. A rule: {id? (keep an existing rule's id to edit it), enabled?, when:{column:<a choice column>, in:[its values]}, qty:{column:<a number column>, minus?:<a number column of defects>}, target:{link:<a link column naming the item, or a link to another table's rows>, through?:<that other table's link column naming the item>, tool:<a target from tables_sync_rules_get>, location?:<the target's location id when the app has several>}}. A new or re-enabled rule records the rows already in state as its baseline (nothing moves for them); enabled:false freezes a rule; a rule left out is removed (nothing it applied is reversed). Changing a live rule's columns, values or target needs modes {<rule id>: "rebaseline" (what was applied stands for the new rule) | "apply_difference" (rows move by the difference)}: call with dryRun:true first to see, per rule, the rows that would move (applied vs desired); a dry run changes nothing and needs no approval. Refused in plain words when a column is missing or of the wrong type, the target is not offered, you do not hold its scopes, the app needs a location, or the table changed since ifVersion.`

// ── Registration ────────────────────────────────────────────────────────────

export function registerTableTools(orgId: string): void {
  // The read a sync target makes before sending a change a table sync rule asked for
  // (contract `stock_receive` v1, sync-ledger.ts): is that ledger entry still at this version?
  // Answered only to the app a rule targets, about that rule's own entries: anyone else (a
  // person, an agent, another app) would read it as an oracle on tables it may not read.
  toolRegistry.set([orgId, "kernel", "table_sync_check"], {
    appName: "kernel",
    name: "table_sync_check",
    readOnly: true,
    deferLoading: true,
    description:
      "For apps only: whether a table sync rule's ledger entry (entryId, ruleId, rowId, itemRef) is still at ledgerVersion. A sync target calls it right before sending a change; a stale entry means the row or the rule changed since and the change must do nothing.",
    searchKeywords: ["table", "sync"],
    requiredScopes: [READ_SCOPE],
    params: z.object({
      entryId: z.string().uuid(),
      ruleId: z.string().min(1).max(40),
      rowId: z.string().min(1).max(200),
      itemRef: z.string().min(1).max(500),
      ledgerVersion: z.number().int().min(0),
    }),
    handler: (async (params: unknown, ctx: HandlerCtx) => {
      const p = params as {
        entryId: string
        ruleId: string
        rowId: string
        itemRef: string
        ledgerVersion: number
      }
      if (!ctx.callerApp) {
        return asToolError(
          new TableError("forbidden", "table_sync_check answers only the app a sync rule targets"),
        )
      }
      return { current: await isLedgerCurrent(ctx.orgId, p, ctx.callerApp) }
    }) as Handler,
  })

  toolRegistry.set([orgId, "kernel", "tables_list"], {
    appName: "kernel",
    name: "tables_list",
    readOnly: true,
    deferLoading: true,
    description:
      "List the dashboard tables you can see (org data people and agents keep, such as inbound batches or repairs): id, name, columns, your access and row count.",
    searchKeywords: ["table", "tableau", "rows", "lignes", "suivi", "tracker", "list"],
    requiredScopes: [READ_SCOPE],
    params: z.object({}),
    handler: (async (_p: unknown, ctx: HandlerCtx) =>
      guarded(async () => ({
        tables: (await listTables(await viewerOf(ctx), ctx.db)).map((t) => ({
          id: t.id,
          name: t.name,
          ...(t.description ? { description: t.description } : {}),
          columns: t.columns.map((c) => ({ key: c.key, label: c.label, type: c.type })),
          myRole: t.myRole,
          rowCount: t.rowCount,
          agentWritesNeedApproval: t.agentWritesNeedApproval,
        })),
      }))) as Handler,
  })

  toolRegistry.set([orgId, "kernel", "tables_get"], {
    appName: "kernel",
    name: "tables_get",
    readOnly: true,
    deferLoading: true,
    description:
      "Read one dashboard table: its columns (key, label, type, choices, required; a months column, a rollup by month or a months-shaped formula also its months, the YYYY-MM it shows now), version, row count, your access and who it is shared with.",
    searchKeywords: ["table", "tableau", "columns", "colonnes"],
    requiredScopes: [READ_SCOPE],
    params: z.object({ tableId: z.string().uuid() }),
    handler: (async (params: unknown, ctx: HandlerCtx) =>
      guarded(async () => {
        const viewer = await viewerOf(ctx)
        const id = (params as { tableId: string }).tableId
        const info = await getTable(viewer, id, ctx.db)
        const sharing = await getTableSharing(viewer, id, ctx.db)
        return {
          ...info,
          sharing: {
            orgAccess: sharing.orgAccess,
            owner: sharing.ownerName,
            people: sharing.users.map((u) => ({ name: u.name, access: u.role })),
            roles: sharing.roles.map((r) => ({ name: r.name, access: r.role })),
          },
        }
      })) as Handler,
  })

  toolRegistry.set([orgId, "kernel", "tables_query"], {
    appName: "kernel",
    name: "tables_query",
    readOnly: true,
    // Cells are free text people and agents wrote, some from outside the organisation.
    taintSource: true,
    // The read files the table itself as a taint origin (scope-taint.ts, rule 15): a table shared
    // with some people only narrows where the turn may write without an approval.
    readsFromTable: TABLE_RESOURCE,
    targetRowParam: "tableId",
    resultRowPath: "tableId",
    deferLoading: true,
    description:
      'Read rows of a dashboard table: each with its id, version (pass it as ifVersion to change the row), recordVersion in a backed table (pass it as ifRecordVersion to change a read-through cell), cells (a months cell as {"YYYY-MM": number} with every month kept; the months shown are those of its column in kernel__tables_get, and a shown month without a value is still to fill) and who changed it last. A formula column\'s cells are computed on read (a number, or {"YYYY-MM": number} over its months when months-shaped; empty when a number it reads is empty). A lookup column\'s cells are read live from its app, a rollup column\'s computed from another table\'s rows (a number, or {"YYYY-MM": number} by month); columnNotes says why one is empty (its read failed, you may not run its tool or read that table; a formula reading such a column is empty too, ifempty included, and columnNotes names the column); cellNotes {<row id>: {<lookup key>: "no match for <value>"}} marks a lookup cell whose value the tool has no row for (the read worked). A link to a row of another table carries that row\'s label now, or missing:true when the row is gone. Filter with where on column keys ({status: "arrived"}, {qty: {gte: 5}}, {status: {in: ["a","b"]}}), sort by a column key or updated_at, page with cursor. Also a dashboard source.',
    searchKeywords: ["table", "rows", "lignes", "query", "lire"],
    requiredScopes: [READ_SCOPE],
    params: z.object({
      tableId: z.string().uuid(),
      where: z.record(z.string(), z.unknown()).optional(),
      q: z.string().max(100).optional().describe("Rows holding this text in a cell"),
      sort: z.string().max(40).optional(),
      dir: z.enum(["asc", "desc"]).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().max(4096).optional(),
    }),
    handler: (async (params: unknown, ctx: HandlerCtx) =>
      guarded(async () => {
        const p = params as {
          tableId: string
          where?: Record<string, never>
          q?: string
          sort?: string
          dir?: "asc" | "desc"
          limit?: number
          cursor?: string
        }
        const page = await listRows(
          await viewerOf(ctx),
          p.tableId,
          {
            ...(p.where ? { where: p.where } : {}),
            ...(p.q ? { q: p.q } : {}),
            ...(p.sort ? { sort: p.sort } : {}),
            ...(p.dir ? { dir: p.dir } : {}),
            ...(p.limit ? { limit: p.limit } : {}),
            ...(p.cursor ? { cursor: p.cursor } : {}),
          },
          ctx.db,
        )
        return {
          tableId: p.tableId,
          rows: page.rows.map(compactRow),
          nextCursor: page.nextCursor,
          ...(page.truncated ? { truncated: true } : {}),
          ...(page.columnNotes ? { columnNotes: page.columnNotes } : {}),
          ...(page.cellNotes ? { cellNotes: page.cellNotes } : {}),
        }
      })) as Handler,
  })

  toolRegistry.set([orgId, "kernel", "tables_rows_write"], {
    appName: "kernel",
    name: "tables_rows_write",
    deferLoading: true,
    description: `Add, change or delete rows of a dashboard table, up to ${MAX_OPS_PER_WRITE} operations applied together (all or none): {op:"add", cells}, {op:"update", id, ifVersion, cells} (only the cells given change; in a months cell only the months given change, as {"2026-11": 40, "2026-12": null}), {op:"delete", id, ifVersion}. Read the columns with kernel__tables_get and the rows' ids and versions with kernel__tables_query first. Applies at once and is recorded (people can undo it), unless the table asks for approval of agents' row changes. A row changed since your read is refused naming it: read it again and retry. In a table backed by an app's records, changing a read-through cell also takes ifRecordVersion, the row's recordVersion; a row cannot be deleted there.`,
    searchKeywords: ["table", "row", "ligne", "add", "ajouter", "update", "statut"],
    requiredScopes: [WRITE_SCOPE],
    params: z.object({
      tableId: z.string().uuid(),
      ops: z.array(rowOp).min(1).max(MAX_OPS_PER_WRITE),
    }),
    handler: (async (params: unknown, ctx: HandlerCtx) =>
      guarded(async () => {
        const p = params as { tableId: string; ops: RowOp[] }
        const rows = await writeRows(await viewerOf(ctx), p.tableId, p.ops, {
          tx: ctx.db,
          via: {
            ...(ctx.approvalRequestId ? { approvalId: ctx.approvalRequestId } : {}),
            // Who the write is for a table sync rule (tables/sync-ledger.ts): an MCP client's
            // or a job's write is never a person's own, whatever token it holds.
            ...(ctx.origin ? { origin: ctx.origin } : {}),
          },
        })
        return {
          rows: rows.map((r) =>
            "deleted" in r ? r : { id: r.id, version: r.version, cells: r.cells },
          ),
        }
      })) as Handler,
    writesToTable: ROWS_SINK,
    sinkReadersResource: { type: TABLE_RESOURCE, idParam: "tableId" },
    taintJudgedAs: (params: unknown, { orgId: o }: { orgId: string }) =>
      backedWriteJudgedAs(o, params),
    taintCardPlace: async (params: unknown, { orgId: o }: { orgId: string }) => {
      const t = await storedTable(o, (params as { tableId?: unknown } | null)?.tableId)
      return t ? `the table "${t.name}"`.slice(0, 120) : null
    },
    approveScope: ADMIN_SCOPE,
    approvalImpact: "internal",
    gatedWhen: async (params: unknown, { orgId: o }: { orgId: string }) =>
      (await storedTable(o, (params as { tableId?: unknown } | null)?.tableId))
        ?.agentWritesNeedApproval === true,
    refuseBeforeGate: async (params: unknown, ctx) => {
      const id = (params as { tableId?: unknown } | null)?.tableId
      const stored = await storedTable(ctx.orgId, id)
      return ownerlessRefusal(ctx.orgId, id, stored?.agentWritesNeedApproval === true)
    },
  })
  registerApprovalSummarizer(orgId, "kernel", "tables_rows_write", summarizeRowsWrite)
  approvalResourceOwnerRegistry.set([orgId, "kernel", "tables_rows_write"], {
    resolveOwner: (params, ctx) => tableDecider(ctx.orgId, params.tableId, ctx.requestedBy),
  })

  toolRegistry.set([orgId, "kernel", "tables_edit"], {
    appName: "kernel",
    name: "tables_edit",
    deferLoading: true,
    // The backings this org's apps declare, named from the registry (the kernel names no app).
    get description() {
      return TABLES_EDIT_DESCRIPTION + backingHint(orgId)
    },
    searchKeywords: ["table", "create", "créer", "column", "colonne", "tableau", "tracker"],
    requiredScopes: [WRITE_SCOPE],
    params: editParams,
    handler: (async (params: unknown, ctx: HandlerCtx) =>
      guarded(async () => {
        const p = editVariants.parse(params)
        const viewer = await viewerOf(ctx)
        if (p.action === "create") {
          const t = await createTable(viewer, createInput(p), ctx.db)
          return {
            id: t.id,
            name: t.name,
            version: t.version,
            columns: t.columns.map((c) => c.key),
          }
        }
        if (p.action === "delete") {
          await deleteTable(viewer, p.tableId, ctx.db)
          return { deleted: true }
        }
        const t = await updateTable(viewer, p.tableId, updateInput(p), ctx.db)
        return {
          id: t.id,
          version: t.version,
          columns: t.columns.map((c) => c.key),
          droppedKeys: t.droppedKeys,
        }
      })) as Handler,
    writesToTable: TABLES_SINK,
    // A new table, a column change or a deletion by an agent always waits for a person (A6).
    gated: true,
    approveScope: ADMIN_SCOPE,
    approvalImpact: "internal",
    // Checked before any approval is staged: nobody approves a change that would be refused.
    refuseBeforeGate: async (params: unknown, ctx) => {
      if (ctx.userId === "system") return null
      // Bad params are the schema's refusal, made before this runs.
      const parsed = editVariants.safeParse(params)
      if (!parsed.success) return null
      const p = parsed.data
      if (p.action !== "create") {
        const ownerless = await ownerlessRefusal(ctx.orgId, p.tableId, true)
        if (ownerless) return ownerless
      }
      const viewer = await viewerOf({ ...ctx, scopes: [...ctx.scopes] })
      return guarded(async () => {
        // The very checks the handler makes before it writes (columns, backing, sharing, name),
        // so a call the handler would refuse gets its reason now, not a failed approval.
        if (p.action === "create") {
          await checkCreateTable(viewer, createInput(p))
          return null
        }
        const t = await getTable(viewer, p.tableId)
        if (p.action === "delete") {
          if (
            t.myRole !== "owner" &&
            !(t.orgAccess !== "none" && viewer.scopes.some((s) => s === "*" || s === ADMIN_SCOPE))
          ) {
            throw new TableError(
              "forbidden",
              ownerOnlyText({ refused: "deleting this table", owner: "its owner" }),
            )
          }
          return null
        }
        if (t.myRole === "viewer") {
          throw new TableError("forbidden", "changing this table needs editor access to it")
        }
        if (t.version !== p.ifVersion) {
          throw new TableError(
            "version_conflict",
            `the table is at version ${t.version}, not ${p.ifVersion}`,
          )
        }
        await checkUpdateTable(viewer, p.tableId, updateInput(p))
        return null
      })
    },
  })
  registerApprovalSummarizer(orgId, "kernel", "tables_edit", summarizeEdit)
  approvalResourceOwnerRegistry.set([orgId, "kernel", "tables_edit"], {
    resolveOwner: (params, ctx) =>
      params.action === "create"
        ? createDecider(ctx.orgId, params, ctx.requestedBy)
        : tableDecider(ctx.orgId, params.tableId, ctx.requestedBy),
  })

  toolRegistry.set([orgId, "kernel", "tables_sync_rules_get"], {
    appName: "kernel",
    name: "tables_sync_rules_get",
    readOnly: true,
    deferLoading: true,
    description:
      "Read a dashboard table's sync rules (a row reaching a state changes another app's records, such as stock received when a delivery is marked arrived): each rule {id, enabled, when, qty, target, enabledAt, suspended?}, the table's version and columns, and the tools a rule may target here (targets: {tool, app, links: the record kinds a link column may name, checked, holdsScopes}). Use it before kernel__tables_sync_rules_set, or to explain why a row's _sync cell (kernel__tables_query) says what it says. Also a dashboard source.",
    searchKeywords: ["table", "sync", "rule", "stock", "receive", "réception", "règle"],
    requiredScopes: [READ_SCOPE],
    params: z.object({ tableId: z.string().uuid() }),
    handler: (async (params: unknown, ctx: HandlerCtx) =>
      guarded(async () => {
        const viewer = await viewerOf(ctx)
        const id = (params as { tableId: string }).tableId
        const info = await getTable(viewer, id, ctx.db)
        return {
          tableId: id,
          version: info.version,
          myRole: info.myRole,
          columns: info.columns.map((c) => ({
            key: c.key,
            label: c.label,
            type: c.type,
            ...(c.choices ? { choices: c.choices } : {}),
            ...(c.linkTo ? { linkTo: c.linkTo } : {}),
          })),
          rules: info.syncRules,
          targets: await listSyncTargets(viewer),
        }
      })) as Handler,
  })

  toolRegistry.set([orgId, "kernel", "tables_sync_rules_set"], {
    appName: "kernel",
    name: "tables_sync_rules_set",
    deferLoading: true,
    description: SYNC_RULES_SET_DESCRIPTION,
    searchKeywords: ["table", "sync", "rule", "stock", "receive", "réception", "règle"],
    requiredScopes: [WRITE_SCOPE],
    params: syncRulesSetParams,
    handler: (async (params: unknown, ctx: HandlerCtx) =>
      guarded(async () => {
        const p = syncRulesSetParams.parse(params)
        const viewer = await viewerOf(ctx)
        if (p.dryRun) {
          return { dryRun: true, preview: await previewSyncRules(viewer, p.tableId, p.rules) }
        }
        const saved = await setSyncRules(viewer, p.tableId, setInput(p))
        return { version: saved.version, rules: saved.syncRules }
      })) as Handler,
    writesToTable: TABLES_SINK,
    // A rule moves another app's records on every later row change: an agent's rule set always
    // waits for a person (as a column change does); a dry run reads only.
    gatedWhen: async (params: unknown) => (params as { dryRun?: unknown } | null)?.dryRun !== true,
    approveScope: ADMIN_SCOPE,
    approvalImpact: "internal",
    // The very checks the save makes (owner, columns, target, scopes, location, version, modes),
    // so nobody approves a rule set the save would refuse.
    refuseBeforeGate: async (params: unknown, ctx) => {
      if (ctx.userId === "system") return null
      const parsed = syncRulesSetParams.safeParse(params)
      if (!parsed.success) return null
      const p = parsed.data
      // A dry run is the handler's own read: its refusal comes from it.
      if (p.dryRun) return null
      const ownerless = await ownerlessRefusal(ctx.orgId, p.tableId, true)
      if (ownerless) return ownerless
      const viewer = await viewerOf({ ...ctx, scopes: [...ctx.scopes] })
      return guarded(async () => {
        await checkSyncRuleSet(viewer, p.tableId, setInput(p))
        return null
      })
    },
  })
  registerApprovalSummarizer(orgId, "kernel", "tables_sync_rules_set", summarizeSyncRulesSet)
  approvalResourceOwnerRegistry.set([orgId, "kernel", "tables_sync_rules_set"], {
    resolveOwner: (params, ctx) => tableDecider(ctx.orgId, params.tableId, ctx.requestedBy),
  })
}
