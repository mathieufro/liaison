// SPDX-License-Identifier: FSL-1.1-ALv2
//
// /api/dashboards/tables: a person's tables (service.ts), under their RLS. A person with editor
// access never needs an approval: their scopes and the table's sharing decide (the agent's tools
// add the approvals, tools.ts). Errors: {error: {code, message, details: {column?, rowId?,
// current?}}} with the codes of TableErrorCode.

import type { Context } from "hono"
import { Hono } from "hono"
import { z } from "zod"
import type { AppEnv } from "~/app-env"
import { clientRequestKeyMiddleware } from "~/lib/client-request-key"
import { extractRlsContext } from "~/lib/request-rls"
import { success } from "~/lib/response"
import { zValidator } from "~/lib/validate"
import { restToolCall } from "~/modules/apps/rest-tool-call"
import {
  resourceSharingBody,
  tableCreateBody,
  tableRowsBody,
  tableUpdateBody,
} from "~/modules/dashboards/native-contract"
import { searchLinkTargets } from "~/modules/dashboards/tables/link-search"
import {
  createTable,
  deleteTable,
  getTable,
  getTableSharing,
  listChanges,
  listRows,
  listTables,
  setTableSharing,
  TABLE_ERROR_STATUS,
  TableError,
  undoChange,
  updateTable,
  writeRows,
} from "~/modules/dashboards/tables/service"
import {
  applyWaitingSync,
  confirmSyncChangeSet,
  listSyncTargets,
  previewSyncRules,
  resolveUnknownSync,
  setSyncRules,
} from "~/modules/dashboards/tables/sync-api"

export const tablesRoutes = new Hono<AppEnv>()

/**
 * What a sync rule moves is decided by a person: a program on a capped (device-flow) session never
 * saves rules, applies a row that waits for someone holding the target's scopes, confirms a bulk
 * change or settles an unknown receipt. Its row writes go through, judged as an MCP client's.
 */
function personSession(c: Context<AppEnv>): void {
  if (c.get("sessionRestricted") === true) {
    throw new TableError(
      "forbidden",
      "a device sign-in cannot change what a table's sync rules apply; a person does it in the app",
    )
  }
}

const idParam = z.object({ id: z.string().uuid() })
const changeParam = z.object({ id: z.string().uuid(), changeId: z.string().uuid() })
// Sync rules (sync-api.ts): each rule is checked by the service, so the body takes it as sent.
const syncRulesBody = z.object({
  ifVersion: z.number().int().min(1),
  rules: z.array(z.unknown()).max(5),
  modes: z.record(z.string(), z.enum(["rebaseline", "apply_difference"])).optional(),
})
const syncPreviewBody = z.object({ rules: z.array(z.unknown()).max(5) })
const syncApplyBody = z.object({
  ruleId: z.string().min(1).max(40),
  rowId: z.string().min(1).max(200),
})
const syncResolveBody = z.object({
  ruleId: z.string().min(1).max(40),
  rowId: z.string().min(1).max(200),
  itemRef: z.string().min(1).max(500).optional(),
  outcome: z.enum(["applied", "not_applied"]),
})
const syncConfirmBody = z.object({
  changeSet: z.string().uuid(),
  decision: z.enum(["apply", "skip"]),
})

const limitParam = z
  .string()
  .regex(/^\d{1,3}$/)
  .transform(Number)
const rowsQuery = z.object({
  limit: limitParam.optional(),
  cursor: z.string().max(4096).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  q: z.string().max(100).optional(),
})
const changesQuery = z.object({
  rowId: z.string().max(200).optional(),
  limit: limitParam.optional(),
  cursor: z.string().max(4096).optional(),
})
const linkQuery = z.object({
  // Absent for a link column with no `linkTo`: any record the person can find.
  app: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,62}$/)
    .optional(),
  entityType: z.string().max(63).optional(),
  // A link to the rows of a dashboard table: that table's id.
  table: z.string().uuid().optional(),
  q: z.string().max(100).default(""),
})

/** A refusal as the contract's error body; anything else goes to the error handler. */
export function tableFailure(c: Context<AppEnv>, err: unknown) {
  if (err instanceof TableError) {
    const d = err.details
    const details = {
      ...(d.column ? { column: d.column } : {}),
      ...(d.rowId ? { rowId: d.rowId } : {}),
      ...(d.current !== undefined ? { current: d.current } : {}),
    }
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(Object.keys(details).length ? { details } : {}),
        },
      },
      TABLE_ERROR_STATUS[err.code],
    )
  }
  throw err as Error
}

async function run<T>(c: Context<AppEnv>, fn: () => Promise<T>, status?: 201) {
  try {
    return success(c, await fn(), undefined, status)
  } catch (err) {
    return tableFailure(c, err)
  }
}

tablesRoutes
  .get("/", (c) => run(c, async () => ({ tables: await listTables(extractRlsContext(c)) })))
  .post("/", clientRequestKeyMiddleware, zValidator("json", tableCreateBody), (c) =>
    run(c, () => createTable(extractRlsContext(c), c.req.valid("json")), 201),
  )
  // Link picking (A18): records of an app's entity, as the person sees them.
  .get("/link-search", zValidator("query", linkQuery), (c) =>
    run(c, async () => {
      const q = c.req.valid("query")
      return {
        items: await searchLinkTargets(
          extractRlsContext(c),
          { app: q.app, entityType: q.entityType, table: q.table, q: q.q },
          await restToolCall(c),
        ),
      }
    }),
  )
  // The tools a sync rule may name (a sync contract, an enabled app), for the rule form.
  .get("/sync-targets", (c) =>
    run(c, async () => ({ targets: await listSyncTargets(extractRlsContext(c)) })),
  )
  .get("/:id", zValidator("param", idParam), (c) =>
    run(c, () => getTable(extractRlsContext(c), c.req.valid("param").id)),
  )
  .patch("/:id", zValidator("param", idParam), zValidator("json", tableUpdateBody), (c) =>
    run(c, () => updateTable(extractRlsContext(c), c.req.valid("param").id, c.req.valid("json"))),
  )
  .delete("/:id", zValidator("param", idParam), (c) =>
    run(c, async () => {
      await deleteTable(extractRlsContext(c), c.req.valid("param").id)
      return { deleted: true }
    }),
  )
  .get("/:id/rows", zValidator("param", idParam), zValidator("query", rowsQuery), (c) =>
    run(c, () => listRows(extractRlsContext(c), c.req.valid("param").id, c.req.valid("query"))),
  )
  .post(
    "/:id/rows",
    clientRequestKeyMiddleware,
    zValidator("param", idParam),
    zValidator("json", tableRowsBody),
    (c) =>
      run(c, async () => ({
        // Where the write came from: a person's own click, or a program on a capped
        // (device-flow) session, which a table sync rule treats as an MCP client's (A3).
        rows: await writeRows(
          extractRlsContext(c),
          c.req.valid("param").id,
          c.req.valid("json").ops,
          {
            via: { origin: (await restToolCall(c)).origin },
          },
        ),
      })),
  )
  .get("/:id/changes", zValidator("param", idParam), zValidator("query", changesQuery), (c) =>
    run(c, () => listChanges(extractRlsContext(c), c.req.valid("param").id, c.req.valid("query"))),
  )
  .post("/:id/changes/:changeId/undo", zValidator("param", changeParam), (c) =>
    run(c, async () => {
      const p = c.req.valid("param")
      return undoChange(extractRlsContext(c), p.id, p.changeId, {
        via: { origin: (await restToolCall(c)).origin },
      })
    }),
  )
  // The owner's sync rules: saved (baseline on enable; an edit names its mode), and previewed.
  .put("/:id/sync-rules", zValidator("param", idParam), zValidator("json", syncRulesBody), (c) =>
    run(c, () => {
      personSession(c)
      return setSyncRules(extractRlsContext(c), c.req.valid("param").id, c.req.valid("json"))
    }),
  )
  .post(
    "/:id/sync-rules/preview",
    zValidator("param", idParam),
    zValidator("json", syncPreviewBody),
    (c) =>
      run(c, async () => ({
        rules: await previewSyncRules(
          extractRlsContext(c),
          c.req.valid("param").id,
          c.req.valid("json").rules,
        ),
      })),
  )
  // A row waiting for someone holding the target's scopes: applied as the caller.
  .post("/:id/sync/apply", zValidator("param", idParam), zValidator("json", syncApplyBody), (c) =>
    run(c, () => {
      personSession(c)
      const b = c.req.valid("json")
      return applyWaitingSync(extractRlsContext(c), c.req.valid("param").id, b.ruleId, b.rowId)
    }),
  )
  // A receipt whose outcome is unknown: a person who checked the app's history settles it.
  .post(
    "/:id/sync/resolve",
    zValidator("param", idParam),
    zValidator("json", syncResolveBody),
    (c) =>
      run(c, () => {
        personSession(c)
        return resolveUnknownSync(
          extractRlsContext(c),
          c.req.valid("param").id,
          c.req.valid("json"),
        )
      }),
  )
  // Every row of each change waiting for the owner (the banner lists the whole change).
  .get("/:id/sync/held", zValidator("param", idParam), (c) =>
    run(c, async () => {
      const { listHeldSyncChanges } = await import("~/modules/dashboards/tables/sync-held")
      return listHeldSyncChanges(extractRlsContext(c), c.req.valid("param").id)
    }),
  )
  // A change that moved many rows at once: the owner lets it apply, or skips it.
  .post(
    "/:id/sync/confirm",
    zValidator("param", idParam),
    zValidator("json", syncConfirmBody),
    (c) =>
      run(c, () => {
        personSession(c)
        const b = c.req.valid("json")
        return confirmSyncChangeSet(
          extractRlsContext(c),
          c.req.valid("param").id,
          b.changeSet,
          b.decision,
        )
      }),
  )
  .get("/:id/sharing", zValidator("param", idParam), (c) =>
    run(c, () => getTableSharing(extractRlsContext(c), c.req.valid("param").id)),
  )
  .put("/:id/sharing", zValidator("param", idParam), zValidator("json", resourceSharingBody), (c) =>
    run(c, () =>
      setTableSharing(extractRlsContext(c), c.req.valid("param").id, c.req.valid("json")),
    ),
  )
