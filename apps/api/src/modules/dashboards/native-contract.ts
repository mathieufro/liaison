// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for dashboards and dashboard tables (routes.ts,
// tables/routes.ts). The request bodies those routes validate live here, so the
// contract and the validation are one definition (lib/native-contract.ts).
// Answers are read off service.ts (DashboardSummary, DashboardRecord,
// DashboardView, ViewerState, DashboardVersionSummary/Detail, BlockDataResponse,
// BlockRowsResponse, FilterOptionsResponse), transform.ts (BlockData),
// sharing.ts (DashboardSharing) and tables/service.ts (TableInfo, Row, Change,
// TableSharing), tables/link-search.ts (LinkTarget).
//
// A dashboard's layout and filters are edited on the web (POST /:id/edit is not
// part of this contract); the apps view, filter, share and export.
// Timestamps are strings on the wire; a table's cells are open (their shape is the
// column's type).
import { z } from "zod"
import {
  type NativeRouteContract,
  nativeTimestamp,
  registerNativeRoute,
} from "~/lib/native-contract"
import { editOperationSchema, MAX_CARD_CHANGES } from "~/modules/dashboards/edit"
import { COMPARE_MODES, TIME_PRESETS } from "~/modules/dashboards/relative-dates"
import {
  BLOCK_RANGE_MODES,
  dashboardSpecSchema,
  timeRangeSchema,
  VALUE_FORMATS,
} from "~/modules/dashboards/spec"
import { backingSchema } from "~/modules/dashboards/tables/backing"
import { columnOptionsOpSchema, columnSchema } from "~/modules/dashboards/tables/columns"

const timestamp = nativeTimestamp
const day = z.string()

/* -------------------------------------------------------------------------- */
/* Request bodies (validated by the routes with these same schemas)           */
/* -------------------------------------------------------------------------- */

/** Most row operations one table write applies. */
export const MAX_OPS_PER_WRITE = 50

const dashboardTitle = z.string().trim().min(1).max(200)
const visibility = z.enum(["personal", "org"])
const shareRole = z.enum(["viewer", "editor"])
const orgAccess = z.enum(["none", "viewer", "editor"])

/** Who sees a dashboard or table: general access, people and roles (each list replaces). */
export const resourceSharingBody = z
  .object({
    orgAccess: orgAccess.optional(),
    users: z
      .array(z.object({ userId: z.string().uuid(), role: shareRole }).strict())
      .max(200)
      .optional(),
    roles: z
      .array(z.object({ roleId: z.string().uuid(), role: shareRole }).strict())
      .max(100)
      .optional(),
  })
  .strict()

export const dashboardCreateBody = z.object({
  title: dashboardTitle,
  visibility: visibility.default("personal"),
  spec: z.unknown(),
})
export const dashboardUpdateBody = z
  .object({
    title: dashboardTitle.optional(),
    visibility: visibility.optional(),
    spec: z.unknown().optional(),
    ifVersion: z.number().int().min(1).optional(),
  })
  .refine((b) => b.title !== undefined || b.visibility !== undefined || b.spec !== undefined, {
    message: "nothing to change",
  })
/** A person's edit: the same ordered operations as the agent's dashboards_edit. */
export const dashboardEditBody = z.object({
  ifVersion: z.number().int().min(1),
  operations: z.array(editOperationSchema).min(1).max(MAX_CARD_CHANGES),
})
export const dashboardDuplicateBody = z.object({ title: dashboardTitle.optional() })
export const filterValuesBody = z.record(z.string().max(40), z.array(z.string().max(200)).max(50))
export const viewerStateBody = z
  .object({
    timeRange: timeRangeSchema.optional(),
    compare: z.enum(COMPARE_MODES).optional(),
    filters: filterValuesBody.optional(),
  })
  .refine((b) => b.timeRange !== undefined || b.compare !== undefined || b.filters !== undefined, {
    message: "nothing to remember",
  })

export const tableCreateBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2000).optional(),
    columns: z.array(z.unknown()).max(40),
    agentWritesNeedApproval: z.boolean().optional(),
    fromDashboardId: z.string().uuid().optional(),
    backing: backingSchema.optional(),
  })
  .strict()
export const tableUpdateBody = z
  .object({
    ifVersion: z.number().int().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).nullable().optional(),
    agentWritesNeedApproval: z.boolean().optional(),
    columns: z
      .object({
        add: z.array(z.unknown()).max(40).optional(),
        rename: z
          .array(z.object({ key: z.string(), label: z.string() }).strict())
          .max(40)
          .optional(),
        setChoices: z
          .array(z.object({ key: z.string(), choices: z.array(z.string()).max(100) }).strict())
          .max(40)
          .optional(),
        setOptions: z.array(columnOptionsOpSchema).max(40).optional(),
        drop: z.array(z.string()).max(40).optional(),
      })
      .strict()
      .optional(),
    backing: backingSchema.nullable().optional(),
  })
  .strict()
const cells = z.record(z.string(), z.unknown())
export const tableRowOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), cells }).strict(),
  z
    .object({
      op: z.literal("update"),
      id: z.string().min(1).max(200),
      // 0: a backed table's row whose own cells were never written (tables/backing.ts).
      ifVersion: z.number().int().min(0),
      cells,
      ifRecordVersion: z.string().min(1).max(200).optional(),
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
export const tableRowsBody = z
  .object({ ops: z.array(tableRowOp).min(1).max(MAX_OPS_PER_WRITE) })
  .strict()

/* -------------------------------------------------------------------------- */
/* Answers                                                                    */
/* -------------------------------------------------------------------------- */

const timeRange = z.object({
  preset: z.enum(TIME_PRESETS),
  from: day.optional(),
  to: day.optional(),
})
const compareMode = z.enum(COMPARE_MODES)
const dayWindow = z.object({ from: day, to: day })
const filterValues = z.record(z.string(), z.array(z.string()))

const dashboardRecordFields = {
  id: z.string(),
  title: z.string(),
  visibility,
  orgAccess,
  shared: z.boolean(),
  ownerUserId: z.string().nullable(),
  spec: dashboardSpecSchema,
  version: z.number().int(),
  createdBy: z.string().nullable(),
  updatedBy: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  canEdit: z.boolean(),
  canShare: z.boolean(),
  canDelete: z.boolean(),
}
export const dashboardRecordSchema = z.object(dashboardRecordFields)

export const dashboardViewSchema = z.object({
  ...dashboardRecordFields,
  range: z.object({
    timeRange,
    compare: compareMode,
    saved: z.boolean(),
    window: dayWindow,
    compareWindow: dayWindow.nullable(),
  }),
  defaultRange: z.object({ timeRange, compare: compareMode }),
  blockTimeRange: z.record(z.string(), z.enum(BLOCK_RANGE_MODES)),
  usesTimeRange: z.boolean(),
  filters: z.object({ values: filterValues, saved: z.boolean() }),
  defaultFilters: filterValues,
  today: day,
  timeZone: z.string(),
})

export const dashboardSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  visibility,
  orgAccess,
  shared: z.boolean(),
  ownerUserId: z.string().nullable(),
  ownerName: z.string().nullable(),
  description: z.string().nullable(),
  version: z.number().int(),
  blockCount: z.number().int(),
  updatedAt: timestamp,
})

export const viewerStateSchema = z.object({
  timeRange: timeRange.nullable(),
  compare: compareMode.nullable(),
  filters: filterValues,
})

const resourceSharingSchema = z.object({
  orgAccess,
  ownerUserId: z.string().nullable(),
  ownerName: z.string().nullable(),
  canManage: z.boolean(),
  users: z.array(z.object({ userId: z.string(), role: shareRole, name: z.string().nullable() })),
  roles: z.array(z.object({ roleId: z.string(), role: shareRole, name: z.string().nullable() })),
  /** Always empty: dimension grants are not offered for dashboards and tables. */
  dimensions: z.array(z.unknown()).max(0),
})

const valueFormat = z.enum(VALUE_FORMATS)
const recordLink = z.union([
  z.object({ kind: z.literal("path"), href: z.string() }),
  z.object({
    kind: z.literal("entity"),
    app: z.string(),
    entityType: z.string(),
    id: z.string(),
  }),
])
const blockMeta = z.object({
  sourceRows: z.number().int(),
  truncated: z.boolean(),
  skippedRows: z.number().int(),
  format: valueFormat.optional(),
  currency: z.string().optional(),
  filteredRows: z.number().int().optional(),
})
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])
const blockWindow = z.union([
  z.object({
    mode: z.literal("dashboard"),
    preset: z.enum(TIME_PRESETS),
    from: day,
    to: day,
  }),
  z.object({
    mode: z.literal("fixed"),
    dates: z.array(z.object({ token: z.string(), date: day })),
  }),
])
const compareWindow = z.object({
  mode: z.enum(["lastYear", "previousPeriod"]),
  from: day,
  to: day,
})
const blockError = z.object({ error: z.string(), message: z.string() })
const series = z.array(z.object({ name: z.string(), values: z.array(z.number().nullable()) }))

/**
 * A block's data: its figures by kind (`kind` metric, table, text, or a chart kind),
 * or the block's refusal (`error`, `message`), with the days it read.
 */
export const blockDataSchema = z.object({
  blockId: z.string(),
  kind: z
    .enum(["metric", "table", "text", "bar", "line", "pie", "area", "combo", "funnel"])
    .optional(),
  meta: blockMeta.optional(),
  // metric
  value: z.number().nullable().optional(),
  previous: z
    .union([z.number(), z.null(), z.object({ labels: z.array(z.string().nullable()), series })])
    .optional(),
  target: z.number().optional(),
  sparkline: z.object({ labels: z.array(z.string()), values: z.array(z.number()) }).optional(),
  // table
  columns: z
    .array(z.object({ field: z.string(), label: z.string(), format: valueFormat.optional() }))
    .optional(),
  rows: z.array(z.record(z.string(), scalar)).optional(),
  links: z.array(recordLink.nullable()).optional(),
  /** Why a shown column is empty on this read (a dashboard table source), by field. */
  notes: z.record(z.string(), z.string()).optional(),
  /** Why single cells are empty ("no match for <value>"), row by row then by field. */
  cellNotes: z.array(z.record(z.string(), z.string()).nullable()).optional(),
  /** Each row's sync state (a dashboard table with sync rules), index by index. */
  sync: z
    .object({
      tableId: z.string(),
      isOwner: z.boolean(),
      tools: z.record(z.string(), z.string()),
      rows: z.array(
        z
          .array(
            z.object({
              ruleId: z.string(),
              state: z.string(),
              applied: z.number(),
              appliedDefects: z.number(),
              desired: z.number(),
              desiredDefects: z.number(),
              note: z.string().nullable(),
            }),
          )
          .nullable(),
      ),
      rowIds: z.array(z.string().nullable()),
    })
    .optional(),
  // charts
  labels: z.array(z.string()).optional(),
  series: series.optional(),
  display: z
    .object({
      stacked: z.literal(true).optional(),
      horizontal: z.literal(true).optional(),
      lineSeries: z.array(z.string()).optional(),
      secondaryAxis: z.literal(true).optional(),
      curve: z.literal("smooth").optional(),
      rightAxis: z.array(z.string()).optional(),
      stackedSingle: z.literal(true).optional(),
    })
    .optional(),
  headline: z
    .array(
      z.object({
        key: z.string(),
        label: z.string(),
        value: z.number().nullable(),
        previous: z.number().nullable().optional(),
        layer: z.string().optional(),
        calc: z.literal(true).optional(),
      }),
    )
    .optional(),
  inProgressLabel: z.string().optional(),
  layers: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        as: z.enum(["bar", "line"]),
        axis: z.enum(["left", "right"]),
        series: z.array(z.string()),
        meta: blockMeta,
        error: blockError.optional(),
        previousError: blockError.optional(),
      }),
    )
    .optional(),
  paint: z
    .object({
      labels: z.array(z.string().nullable()).optional(),
      series: z.array(z.string().nullable()).optional(),
      people: z.array(z.string().nullable()).optional(),
    })
    .optional(),
  // text
  markdown: z.string().optional(),
  // the run
  cached: z.boolean().optional(),
  computedAt: timestamp.optional(),
  window: blockWindow.optional(),
  compareWindow: compareWindow.nullable().optional(),
  previousError: blockError.optional(),
  // a refusal
  error: z.string().optional(),
  message: z.string().optional(),
})

/** A chart point's or table row's source rows (drill-down), or the block's refusal. */
export const blockRowsSchema = z.object({
  blockId: z.string(),
  columns: z
    .array(z.object({ field: z.string(), label: z.string(), format: valueFormat.optional() }))
    .optional(),
  fields: z.array(z.string()).optional(),
  rows: z.array(z.record(z.string(), scalar)).optional(),
  links: z.array(recordLink.nullable()).nullable().optional(),
  total: z.number().int().optional(),
  offset: z.number().int().optional(),
  limit: z.number().int().optional(),
  nextOffset: z.number().int().nullable().optional(),
  truncated: z.boolean().optional(),
  cached: z.boolean().optional(),
  computedAt: timestamp.optional(),
  window: blockWindow.optional(),
  error: z.string().optional(),
  message: z.string().optional(),
})

const actor = z.object({
  type: z.enum(["user", "agent", "system"]),
  id: z.string().nullable(),
  label: z.string(),
})

export const tableInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  columns: z.array(
    z.object({
      ...columnSchema.shape,
      /** A months column: its window, `YYYY-MM` in the org's timezone. */
      months: z.array(z.string()).optional(),
      /** A backed choice column: each choice's colour, from its provider (a project's statuses). */
      choiceColors: z.record(z.string(), z.string()).optional(),
      /** A backed date column that is a deadline (a task's due date): past or near ones are tinted. */
      deadline: z.boolean().optional(),
    }),
  ),
  droppedKeys: z.array(z.string()),
  agentWritesNeedApproval: z.boolean(),
  /** Its sync rules (a row's state applied to an app's records, tables/sync-rules.ts). Optional
   *  in the contract: a server older than sync rules leaves it out, and a phone still decodes. */
  syncRules: z
    .array(
      z.object({
        id: z.string(),
        enabled: z.boolean(),
        when: z.object({ column: z.string(), in: z.array(z.string()) }),
        qty: z.object({ column: z.string(), minus: z.string().optional() }),
        target: z.object({
          link: z.string(),
          through: z.string().optional(),
          tool: z.string(),
          location: z.string().optional(),
        }),
        authorId: z.string().optional(),
        enabledAt: z.string().optional(),
        suspended: z.object({ reason: z.string(), at: z.string() }).optional(),
      }),
    )
    .optional(),
  orgAccess,
  myRole: z.enum(["viewer", "editor", "owner"]),
  rowCount: z.number().int(),
  version: z.number().int(),
  updatedAt: timestamp,
  backing: z
    .object({
      ...backingSchema.shape,
      readThrough: z.array(z.string()),
      own: z.array(z.string()),
      unavailable: z.string().optional(),
    })
    .optional(),
})

const tableRowFields = {
  id: z.string(),
  cells: z.record(z.string(), z.unknown()),
  version: z.number().int(),
  recordVersion: z.string().optional(),
  terminal: z.literal(true).optional(),
  updatedAt: timestamp,
  updatedBy: actor,
}
export const tableRowSchema = z.object(tableRowFields)
/** A written row, or `{id, deleted: true}` for a delete. */
export const tableRowResultSchema = z.object({
  id: z.string(),
  deleted: z.literal(true).optional(),
  cells: z.record(z.string(), z.unknown()).optional(),
  version: z.number().int().optional(),
  recordVersion: z.string().optional(),
  terminal: z.literal(true).optional(),
  updatedAt: timestamp.optional(),
  updatedBy: actor.optional(),
})

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

const id = z.object({ id: z.uuid() })
const blockPath = z.object({ id: z.uuid(), blockId: z.string() })
const rangeQuery = {
  range: z.enum(TIME_PRESETS).optional(),
  from: day.optional(),
  to: day.optional(),
}
const dashboardErrors = {
  403: ["SCOPE_DENIED"],
  404: ["NOT_FOUND"],
  409: ["VERSION_CONFLICT"],
} as const

function route(c: Omit<NativeRouteContract, "auth" | "path"> & { path: string }) {
  registerNativeRoute({ ...c, auth: "bearer", path: `/api/dashboards${c.path}` })
}

route({
  method: "GET",
  path: "",
  operationId: "listDashboards",
  summary: "The dashboards the person sees.",
  response: z.array(dashboardSummarySchema),
})

route({
  method: "POST",
  path: "",
  operationId: "createDashboard",
  summary: "Creates a dashboard from a spec.",
  requestBody: dashboardCreateBody,
  status: 201,
  response: dashboardRecordSchema,
  errors: dashboardErrors,
})

route({
  method: "GET",
  path: "/:id",
  operationId: "getDashboard",
  summary:
    "A dashboard with the range and filters it opens on (the viewer's remembered ones, else its defaults).",
  pathParams: id,
  response: dashboardViewSchema,
  errors: dashboardErrors,
})

route({
  method: "PATCH",
  path: "/:id",
  operationId: "updateDashboard",
  summary: "Renames a dashboard, changes who sees it, or replaces its spec (restoring a version).",
  pathParams: id,
  requestBody: dashboardUpdateBody,
  response: dashboardRecordSchema,
  errors: dashboardErrors,
})

route({
  method: "DELETE",
  path: "/:id",
  operationId: "deleteDashboard",
  summary: "Deletes a dashboard.",
  pathParams: id,
  response: z.object({ deleted: z.literal(true) }),
  errors: dashboardErrors,
})

route({
  method: "POST",
  path: "/:id/duplicate",
  operationId: "duplicateDashboard",
  summary: "Copies a dashboard as the person's own.",
  pathParams: id,
  requestBody: dashboardDuplicateBody,
  status: 201,
  response: dashboardRecordSchema,
  errors: dashboardErrors,
})

route({
  method: "GET",
  path: "/:id/versions",
  operationId: "listDashboardVersions",
  summary: "A dashboard's saved versions, newest first.",
  pathParams: id,
  response: z.object({
    versions: z.array(
      z.object({
        version: z.number().int(),
        title: z.string(),
        savedAt: timestamp,
        savedBy: z.string().nullable(),
        savedByName: z.string().nullable(),
        blockCount: z.number().int(),
        current: z.boolean(),
      }),
    ),
  }),
  errors: dashboardErrors,
})

route({
  method: "GET",
  path: "/:id/versions/:version",
  operationId: "getDashboardVersion",
  summary: "One saved version of a dashboard, with its spec.",
  pathParams: z.object({ id: z.uuid(), version: z.string() }),
  response: z.object({
    version: z.number().int(),
    title: z.string(),
    spec: z.record(z.string(), z.unknown()),
    savedAt: timestamp,
    savedBy: z.string().nullable(),
    savedByName: z.string().nullable(),
  }),
  errors: dashboardErrors,
})

route({
  method: "GET",
  path: "/:id/sharing",
  operationId: "getDashboardSharing",
  summary: "Who sees a dashboard.",
  pathParams: id,
  response: resourceSharingSchema,
  errors: dashboardErrors,
})

route({
  method: "PUT",
  path: "/:id/sharing",
  operationId: "setDashboardSharing",
  summary: "Changes who sees a dashboard.",
  pathParams: id,
  requestBody: resourceSharingBody,
  response: resourceSharingSchema,
  errors: dashboardErrors,
})

route({
  method: "GET",
  path: "/:id/viewer-state",
  operationId: "getDashboardViewerState",
  summary: "The person's remembered range and filters on a dashboard, or null.",
  pathParams: id,
  response: viewerStateSchema.nullable(),
  errors: dashboardErrors,
})

route({
  method: "PUT",
  path: "/:id/viewer-state",
  operationId: "setDashboardViewerState",
  summary: "Remembers the person's range, comparison or filters (filters replace the whole map).",
  pathParams: id,
  requestBody: viewerStateBody,
  response: viewerStateSchema,
  errors: dashboardErrors,
})

route({
  method: "DELETE",
  path: "/:id/viewer-state",
  operationId: "clearDashboardViewerState",
  summary: "Forgets the person's remembered range and filters.",
  pathParams: id,
  response: z.object({ cleared: z.literal(true) }),
  errors: dashboardErrors,
})

route({
  method: "GET",
  path: "/:id/blocks/:blockId/data",
  operationId: "getDashboardBlockData",
  summary:
    "A block's figures for the range in the query (else the dashboard's), with `f.<filterId>=value` filters (repeated for a multi filter); `refresh=1` reads the source again.",
  pathParams: blockPath,
  query: z.object({
    ...rangeQuery,
    compare: compareMode.optional(),
    refresh: z.literal("1").optional(),
  }),
  response: blockDataSchema,
  errors: dashboardErrors,
})

route({
  method: "GET",
  path: "/:id/blocks/:blockId/rows",
  operationId: "getDashboardBlockRows",
  summary:
    "The source rows behind a chart point (`category`, `series`, `layer`) or a table row (`row`), paged by `offset`/`limit`.",
  pathParams: blockPath,
  query: z.object({
    ...rangeQuery,
    category: z.string().optional(),
    series: z.string().optional(),
    layer: z.string().optional(),
    row: z.string().optional(),
    offset: z.string().optional(),
    limit: z.string().optional(),
  }),
  response: blockRowsSchema,
  errors: dashboardErrors,
})

route({
  method: "GET",
  path: "/:id/filters/:filterId/options",
  operationId: "getDashboardFilterOptions",
  summary: "The values a filter offers (`q` narrows them), or why they could not be read.",
  pathParams: z.object({ id: z.uuid(), filterId: z.string() }),
  query: z.object({ ...rangeQuery, q: z.string().optional() }),
  response: z.object({
    filterId: z.string(),
    options: z.array(z.string()).optional(),
    truncated: z.boolean().optional(),
    error: z.string().optional(),
    message: z.string().optional(),
  }),
  errors: dashboardErrors,
})

for (const [suffix, op, summary] of [
  ["data.csv", "getDashboardBlockCsv", "A block's figures as CSV (what the chart draws)."],
  ["rows.csv", "getDashboardBlockRowsCsv", "A block's source rows (drill-down) as CSV."],
] as const) {
  route({
    method: "GET",
    path: `/:id/blocks/:blockId/${suffix}`,
    operationId: op,
    summary,
    pathParams: blockPath,
    response: null,
    binaryResponse: { contentType: ["text/csv"] },
    errors: dashboardErrors,
  })
}

route({
  method: "GET",
  path: "/:id/export.pdf",
  operationId: "getDashboardPdf",
  summary: "The dashboard as a PDF, for the range in the query.",
  pathParams: id,
  response: null,
  binaryResponse: { contentType: ["application/pdf"] },
  errors: dashboardErrors,
})

/* Tables */

const tableErrors = {
  403: ["forbidden"],
  404: ["not_found"],
  409: ["version_conflict", "conflict"],
} as const

route({
  method: "GET",
  path: "/tables",
  operationId: "listDashboardTables",
  summary: "The tables the person sees.",
  response: z.object({ tables: z.array(tableInfoSchema) }),
})

route({
  method: "POST",
  path: "/tables",
  operationId: "createDashboardTable",
  summary: "Creates a table.",
  requestBody: tableCreateBody,
  status: 201,
  response: tableInfoSchema,
})

route({
  method: "GET",
  path: "/tables/link-search",
  operationId: "searchDashboardTableLinks",
  summary: "Records a link cell can point at: an app's entity, or another table's rows.",
  query: z.object({
    app: z.string().optional(),
    entityType: z.string().optional(),
    table: z.string().optional(),
    q: z.string().optional(),
  }),
  response: z.object({
    items: z.array(
      z.object({ id: z.string(), label: z.string(), app: z.string(), entityType: z.string() }),
    ),
  }),
})

route({
  method: "GET",
  path: "/tables/:id",
  operationId: "getDashboardTable",
  summary: "A table: its columns, the person's role, its row count.",
  pathParams: id,
  response: tableInfoSchema,
  errors: tableErrors,
})

route({
  method: "PATCH",
  path: "/tables/:id",
  operationId: "updateDashboardTable",
  summary: "Renames a table, describes it, or changes its columns, at `ifVersion`.",
  pathParams: id,
  requestBody: tableUpdateBody,
  response: tableInfoSchema,
  errors: tableErrors,
})

route({
  method: "DELETE",
  path: "/tables/:id",
  operationId: "deleteDashboardTable",
  summary: "Deletes a table.",
  pathParams: id,
  response: z.object({ deleted: z.literal(true) }),
  errors: tableErrors,
})

route({
  method: "GET",
  path: "/tables/:id/rows",
  operationId: "listDashboardTableRows",
  summary:
    "A page of a table's rows, sorted (`sort`, `dir`) and searched (`q`); `nextCursor` for more.",
  pathParams: id,
  query: z.object({
    limit: z.string().optional(),
    cursor: z.string().optional(),
    sort: z.string().optional(),
    dir: z.enum(["asc", "desc"]).optional(),
    q: z.string().optional(),
  }),
  response: z.object({
    rows: z.array(tableRowSchema),
    nextCursor: z.string().nullable(),
    truncated: z.boolean().optional(),
    columnNotes: z.record(z.string(), z.string()).optional(),
    cellNotes: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  }),
  errors: tableErrors,
})

route({
  method: "POST",
  path: "/tables/:id/rows",
  operationId: "writeDashboardTableRows",
  summary:
    "Adds, changes and deletes rows, all or none; a row changed since its `ifVersion` is refused.",
  pathParams: id,
  requestBody: tableRowsBody,
  response: z.object({ rows: z.array(tableRowResultSchema) }),
  errors: tableErrors,
})

route({
  method: "GET",
  path: "/tables/:id/changes",
  operationId: "listDashboardTableChanges",
  summary: "A table's (or one row's, `rowId`) change history, newest first.",
  pathParams: id,
  query: z.object({
    rowId: z.string().optional(),
    limit: z.string().optional(),
    cursor: z.string().optional(),
  }),
  response: z.object({
    changes: z.array(
      z.object({
        id: z.string(),
        rowId: z.string(),
        op: z.enum(["create", "update", "delete", "undo"]),
        before: z.record(z.string(), z.unknown()).nullable(),
        after: z.record(z.string(), z.unknown()).nullable(),
        actor,
        at: timestamp,
        undoable: z.boolean(),
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
  errors: tableErrors,
})

route({
  method: "POST",
  path: "/tables/:id/changes/:changeId/undo",
  operationId: "undoDashboardTableChange",
  summary: "Undoes one change: the row as it is after.",
  pathParams: z.object({ id: z.uuid(), changeId: z.uuid() }),
  response: tableRowResultSchema,
  errors: tableErrors,
})

route({
  method: "GET",
  path: "/tables/:id/sharing",
  operationId: "getDashboardTableSharing",
  summary: "Who sees a table.",
  pathParams: id,
  response: resourceSharingSchema,
  errors: tableErrors,
})

route({
  method: "PUT",
  path: "/tables/:id/sharing",
  operationId: "setDashboardTableSharing",
  summary: "Changes who sees a table.",
  pathParams: id,
  requestBody: resourceSharingBody,
  response: resourceSharingSchema,
  errors: tableErrors,
})
