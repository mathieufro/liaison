// SPDX-License-Identifier: FSL-1.1-ALv2
// Projects handlers: a core app's server module (modules/apps/core/registry.ts).
// Every handler the manifest names is a named export `(params, ctx, ...extra)`,
// imported and called in the API process with a typed host ctx
// (modules/apps/core/ctx.ts): the run's bridge methods, called directly. Each
// handler dispatches to a `projects_*` host method (modules/apps/sandbox/bridge/projects.ts).

import { csvCell } from "@liaison/shared"
import type { CoreCtx } from "~/modules/apps/core/ctx"
import { mixedCurrencies } from "./service/currency"
import { composeMargin, type InvoicedRead, type MarginCost } from "./service/margin"

export interface ProjectsMethods {
  projects_activityRead(paramsJson: string): Promise<string>
  projects_search: (paramsJson: string) => Promise<string>
  projects_get: (paramsJson: string) => Promise<string>
  projects_createProject: (paramsJson: string) => Promise<string>
  projects_createTask: (paramsJson: string) => Promise<string>
  projects_updateTask: (paramsJson: string) => Promise<string>
  projects_moveTask: (paramsJson: string) => Promise<string>
  projects_addStatus: (paramsJson: string) => Promise<string>
  projects_updateStatus: (paramsJson: string) => Promise<string>
  projects_updateProject: (paramsJson: string) => Promise<string>
  projects_deleteStatus: (paramsJson: string) => Promise<string>
  projects_tasksByAssignee: (paramsJson: string) => Promise<string>
  projects_tasksByProject: (paramsJson: string) => Promise<string>
  projects_portfolioRollup: (paramsJson: string) => Promise<string>
  projects_dealsPipelineCreate: (paramsJson: string) => Promise<string>
  projects_dealsUpdate: (paramsJson: string) => Promise<string>
  projects_dealsSearch: (paramsJson: string) => Promise<string>
  projects_dealsRollup: (paramsJson: string) => Promise<string>
  projects_dealsFollowupCandidates: (paramsJson: string) => Promise<string>
  projects_dealSendState: (paramsJson: string) => Promise<string>
  projects_companyProjects: (paramsJson: string) => Promise<string>
  projects_tasksAggregate: (paramsJson: string) => Promise<string>
  projects_deleteTask: (paramsJson: string) => Promise<string>
  projects_addComment: (paramsJson: string) => Promise<string>
  projects_listComments: (paramsJson: string) => Promise<string>
  projects_mergeTasks: (paramsJson: string) => Promise<string>
  projects_instantiateTemplate: (paramsJson: string) => Promise<string>
  projects_setFields: (paramsJson: string) => Promise<string>
  projects_saveTemplate: (paramsJson: string) => Promise<string>
  projects_listTemplates: (paramsJson: string) => Promise<string>
  projects_addDependency: (paramsJson: string) => Promise<string>
  projects_attentionItems: (paramsJson: string) => Promise<string>
  projects_taskTimeSet: (paramsJson: string) => Promise<string>
  projects_taskTimeGet: (paramsJson: string) => Promise<string>
  projects_taskTimeCorrect: (paramsJson: string) => Promise<string>
  projects_taskTimeCorrectPreflight: (paramsJson: string) => Promise<string>
  projects_timePlanSet: (paramsJson: string) => Promise<string>
  projects_timePlanSetPreflight: (paramsJson: string) => Promise<string>
  projects_billingTermsSet: (paramsJson: string) => Promise<string>
  projects_periodTimeboxSet: (paramsJson: string) => Promise<string>
  projects_budgetGet: (paramsJson: string) => Promise<string>
  projects_marginCost: (paramsJson: string) => Promise<string>
  projects_costRatesList: (paramsJson: string) => Promise<string>
  projects_costRateSet: (paramsJson: string) => Promise<string>
  /** A declared cross-app call (manifest `cross_app_calls`), answered in the K4 envelope. */
  executeTool: (toolName: string, paramsJson: string) => Promise<string>
  projects_capacityGet: (paramsJson: string) => Promise<string>
  projects_capacityMove: (paramsJson: string) => Promise<string>
  projects_timesheetGet: (paramsJson: string) => Promise<string>
  projects_timesheetExport: (paramsJson: string) => Promise<string>
  projects_daysOffSet: (paramsJson: string) => Promise<string>
  projects_daysOffList: (paramsJson: string) => Promise<string>
  projects_daysOffRemove: (paramsJson: string) => Promise<string>
  projects_timeSettingsGet: (paramsJson: string) => Promise<string>
  projects_timeSettingsSet: (paramsJson: string) => Promise<string>
  projects_timeSettingsSetPreflight: (paramsJson: string) => Promise<string>
  projects_reconcileFacts: (paramsJson: string) => Promise<string>
  projects_reconcilePropose: (paramsJson: string) => Promise<string>
  projects_reconcileLineUpdate: (paramsJson: string) => Promise<string>
  projects_reconcileGet: (paramsJson: string) => Promise<string>
  projects_reconcileCreate: (paramsJson: string) => Promise<string>
  projects_reconcileUndo: (paramsJson: string) => Promise<string>
  projects_reconcileLinesRead: (paramsJson: string) => Promise<string>
  projects_reconcileMark: (paramsJson: string) => Promise<string>
  projects_milestoneStatusRead: (paramsJson: string) => Promise<string>
  projects_clientReportsList: (paramsJson: string) => Promise<string>
  projects_clientReportGet: (paramsJson: string) => Promise<string>
  projects_clientReportSources: (paramsJson: string) => Promise<string>
  projects_clientReportSaveDraft: (paramsJson: string) => Promise<string>
  projects_clientReportSendPreflight: (paramsJson: string) => Promise<string>
  projects_clientReportSend: (paramsJson: string) => Promise<string>
  projects_milestoneClientActionView: (paramsJson: string) => Promise<string>
  projects_clientReportCardClosed: (paramsJson: string) => Promise<string>
  projects_clientReportsRoutineOn: (paramsJson: string) => Promise<string>
  db_findMany: (entity: string, optsJson: string) => Promise<string>
  kernel_findOne?: (entity: string, id: string) => Promise<string>
  projects_resolveAssignee?: (paramsJson: string) => Promise<string>
  projects_checklistGet: (paramsJson: string) => Promise<string>
  projects_checklistAddItems: (paramsJson: string) => Promise<string>
  projects_checklistUpdateItem: (paramsJson: string) => Promise<string>
  projects_checklistSetValidation: (paramsJson: string) => Promise<string>
  projects_checklistRemoveItem: (paramsJson: string) => Promise<string>
  projects_labelsList: (paramsJson: string) => Promise<string>
  projects_labelsTree: (paramsJson: string) => Promise<string>
  projects_labelsCreate: (paramsJson: string) => Promise<string>
  projects_labelsUpdate: (paramsJson: string) => Promise<string>
  projects_labelsArchive: (paramsJson: string) => Promise<string>
  projects_labelsReorder: (paramsJson: string) => Promise<string>
  config_get: (key: string) => Promise<unknown>
}

type ProjectsCtx = CoreCtx<ProjectsMethods>

// Webhook verify runs BEFORE a full RPC bridge exists (webhooks/routes.ts
// builds a lighter-weight bridge just for verification), so its bridge shape
// only carries the crypto/config primitives — no projects_* methods.
interface CiWebhookVerifyBridge {
  config_get: (key: string) => Promise<unknown>
  crypto_hmacSha256Base64: (secret: string, body: string) => Promise<string>
  crypto_timingSafeEqual: (a: string, b: string) => Promise<boolean>
}

const PROJECTS_EXPORT_COLUMNS: Array<[string, string]> = [
  ["id", "id"],
  ["title", "title"],
  ["projectId", "project_id"],
  ["statusId", "status_id"],
  ["priority", "priority"],
  ["assigneeId", "assignee_id"],
  ["dueDate", "due_date"],
  ["createdAt", "created_at"],
]

export async function search(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_search(JSON.stringify(params ?? {})))
}

export async function get(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_get(JSON.stringify(params ?? {})))
}

/**
 * Who a pending approval about a task is for: the task's assignee. A deal's task also names the
 * deal's company, whose account manager comes next when the owner cannot decide.
 */
export async function approvalRouteRead(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  if (params?.entityType !== "task" || typeof params.entityId !== "string")
    return { personId: null, companyId: null }
  const data = JSON.parse(await ctx.projects_get(JSON.stringify({ taskId: params.entityId })))
  const assignee = data?.task?.assigneeId ?? data?.assigneeId
  let companyId: string | null = null
  try {
    const deals = JSON.parse(
      await ctx.projects_dealsSearch(JSON.stringify({ taskId: params.entityId, limit: 1 })),
    )
    const found = deals?.items?.[0]?.deal?.companyId
    companyId = typeof found === "string" ? found : null
  } catch {
    // Not a deal the asker can see: no company, the assignee alone.
  }
  return { personId: typeof assignee === "string" ? assignee : null, companyId }
}

// task label taxonomy: pass-throughs to the projects_labels* bridge methods.
export async function labelsList(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_labelsList(JSON.stringify(params ?? {})))
}

export async function labelsTree(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_labelsTree(JSON.stringify(params ?? {})))
}

export async function labelsCreate(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_labelsCreate(JSON.stringify(params ?? {})))
}

export async function labelsUpdate(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_labelsUpdate(JSON.stringify(params ?? {})))
}

export async function labelsArchive(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_labelsArchive(JSON.stringify(params ?? {})))
}

export async function labelsReorder(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_labelsReorder(JSON.stringify(params ?? {})))
}

export async function createProject(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_createProject(JSON.stringify(params ?? {})))
}

export async function createTask(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_createTask(JSON.stringify(params ?? {})))
}

export async function updateTask(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_updateTask(JSON.stringify(params ?? {})))
}

export async function moveTask(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_moveTask(JSON.stringify(params ?? {})))
}

export async function addStatus(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_addStatus(JSON.stringify(params ?? {})))
}

export async function updateProject(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  const out = JSON.parse(await ctx.projects_updateProject(JSON.stringify(params ?? {})))
  // A retainer holds time on: name its schedule, read once from invoicing.
  const err = out?.error as
    | { code?: string; message?: string; details?: Record<string, unknown> }
    | undefined
  const scheduleId = err?.details?.scheduleId
  if (err?.code !== "retainer_needs_reconcile" || typeof scheduleId !== "string") return out
  const list = await invoicingCall(() =>
    ctx.executeTool("invoicing:recurring_list", JSON.stringify({ status: "active", limit: 200 })),
  )
  const rows =
    list.ok && Array.isArray(list.body.rows)
      ? (list.body.rows as Array<Record<string, unknown>>)
      : []
  const s = rows.find((r) => r.id === scheduleId)
  const scheduleLines = s?.lines
  const first = (
    Array.isArray(scheduleLines) ? (scheduleLines as Array<Record<string, unknown>>) : []
  )[0]
  const name = typeof first?.description === "string" ? first.description : null
  const named = name
    ? `the retainer schedule "${name}" (${scheduleId})`
    : `retainer schedule ${scheduleId}`
  return {
    ...out,
    error: {
      ...err,
      message: `${err.message} It is billed by ${named}.`,
      details: { ...err.details, scheduleName: name },
    },
  }
}

export async function updateStatus(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_updateStatus(JSON.stringify(params ?? {})))
}

export async function deleteStatus(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_deleteStatus(JSON.stringify(params ?? {})))
}

// --- Stage-time preflights for the GATED tools --------------------------
//
// WHY: a gated call must NOT be parked for a human when the data it needs is
// missing or ambiguous. Without these, the gated tools (`delete`, `merge`,
// `status_delete`, `checklist_remove_item`; `create`, `update`, `status_add`
// and `status_update` were gated too until 2026-09-28 and now run directly,
// refusing through the same service resolvers) validated their inputs only
// inside the post-approval handler: the approver clicked approve and got back "no project with that
// name" or "status has tasks", an error only the AGENT could have fixed, from
// a card it could no longer edit. The manifest `preflight` slot runs these
// BEFORE the approval request is created (execute-tool's gated-preflight
// hook), so the refusal lands in the agent's own loop and nothing is queued.
//
// Contract: READ-ONLY, side-effect free, and FAIL OPEN. They refuse only on a
// condition they actually OBSERVED; anything they cannot determine (a bridge
// read that throws, a truncated project page, a missing read scope) returns
// ok and leaves the decision to the handler. Every handler-side guard stays
// exactly where it was: a preflight is an early refusal, never a replacement
// (the row it reads can still change between staging and approval).
//
// The checks read through the projects bridge's read methods, as the handlers
// do, rather than calling the host resolvers (service/resolve.ts,
// service/statuses.ts, service/tasks.ts). They are deliberately narrow and one
// copy each, reused by every tool below.

interface ProjectsPreflightRefusal {
  error: { code: string; message: string; retryable: boolean }
}

type ProjectsPreflightResult = { ok: true } | ProjectsPreflightRefusal

const PROJECTS_PREFLIGHT_OK: ProjectsPreflightResult = { ok: true }

function projectsPreflightRefuse(code: string, message: string): ProjectsPreflightRefusal {
  return { error: { code, message, retryable: false } }
}

const PROJECTS_PREFLIGHT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function projectsPreflightIsUuid(value: string): boolean {
  return PROJECTS_PREFLIGHT_UUID_RE.test(value)
}

function projectsPreflightString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

interface PreflightProjectStatus {
  id: string
  label: string
  terminal?: boolean
}

interface PreflightProjectDetail {
  id?: string
  statuses?: PreflightProjectStatus[]
}

type PreflightProjectResolution =
  | { kind: "resolved"; projectId: string; detail: PreflightProjectDetail | null }
  | { kind: "refuse"; refusal: ProjectsPreflightRefusal }
  | { kind: "unknown" }

/** Read a project's detail (id, statuses). null when the read could not answer. */
async function preflightLoadProjectDetail(
  ctx: ProjectsCtx,
  projectId: string,
): Promise<PreflightProjectDetail | null | "missing"> {
  let raw: string
  try {
    raw = await ctx.projects_get(JSON.stringify({ projectId }))
  } catch (err) {
    // Only loadProjectDetail's own `project_not_found` is proof the project is
    // not there. Any other read failure (a blip, a timeout) must NOT refuse a
    // call the handler would have accepted, so it reads as "cannot tell".
    const message = String((err as { message?: unknown })?.message ?? err).toLowerCase()
    return message.includes("project_not_found") ? "missing" : null
  }
  try {
    const parsed = JSON.parse(raw) as PreflightProjectDetail & { error?: unknown }
    if (parsed?.error) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * Mirror of `resolveProjectId` (service/resolve.ts) over the read bridge: a
 * UUID is taken as-is (but must exist), otherwise the ref is matched against
 * the org's ACTIVE projects by id prefix then by exact name, and an absent ref
 * falls back to the single active project.
 */
async function preflightResolveProject(
  params: Record<string, unknown>,
  ctx: ProjectsCtx,
): Promise<PreflightProjectResolution> {
  const rawId = projectsPreflightString(params.projectId)
  const rawName = projectsPreflightString(params.projectName)

  if (rawId && projectsPreflightIsUuid(rawId)) {
    const detail = await preflightLoadProjectDetail(ctx, rawId)
    if (detail === "missing") {
      return {
        kind: "refuse",
        refusal: projectsPreflightRefuse("not_found", "project not found"),
      }
    }
    if (detail === null) return { kind: "unknown" }
    return { kind: "resolved", projectId: rawId, detail }
  }

  const pageLimit = 100
  let active: Array<{ id: string; name: string }>
  try {
    const found = JSON.parse(await ctx.projects_search(JSON.stringify({ limit: pageLimit }))) as {
      items?: Array<{ type?: string; id?: string; name?: string }>
    }
    if (!Array.isArray(found?.items)) return { kind: "unknown" }
    active = found.items
      .filter((i) => i.type === "project" && typeof i.id === "string")
      .map((i) => ({ id: String(i.id), name: String(i.name ?? "") }))
  } catch {
    return { kind: "unknown" }
  }
  // A full page may be only part of the board: never refuse on a partial view.
  const truncated = active.length >= pageLimit

  const resolveTo = async (projectId: string): Promise<PreflightProjectResolution> => {
    const detail = await preflightLoadProjectDetail(ctx, projectId)
    if (detail === "missing" || detail === null) return { kind: "unknown" }
    return { kind: "resolved", projectId, detail }
  }

  if (!rawId && !rawName) {
    if (active.length > 1) {
      return {
        kind: "refuse",
        refusal: projectsPreflightRefuse("project_ambiguous", "multiple active projects"),
      }
    }
    if (truncated) return { kind: "unknown" }
    if (active.length === 0) {
      return {
        kind: "refuse",
        refusal: projectsPreflightRefuse("project_required", "no active projects"),
      }
    }
    return resolveTo(active[0]!.id)
  }

  if (rawId && !rawName && /^[0-9a-f]{6,}[0-9a-f-]*$/i.test(rawId)) {
    const prefix = rawId.toLowerCase()
    const byPrefix = active.filter((p) => p.id.toLowerCase().startsWith(prefix))
    if (byPrefix.length > 1) {
      return {
        kind: "refuse",
        refusal: projectsPreflightRefuse(
          "project_ambiguous",
          "multiple projects match that id prefix",
        ),
      }
    }
    if (byPrefix.length === 1 && !truncated) return resolveTo(byPrefix[0]!.id)
    // No prefix hit: fall through to the name branch, as the host resolver does.
  }

  const wanted = (rawName || rawId).toLowerCase()
  const byName = active.filter((p) => p.name.toLowerCase() === wanted)
  if (byName.length > 1) {
    return {
      kind: "refuse",
      refusal: projectsPreflightRefuse("project_ambiguous", "multiple projects match"),
    }
  }
  if (truncated) return { kind: "unknown" }
  if (byName.length === 0) {
    return {
      kind: "refuse",
      refusal: projectsPreflightRefuse("project_required", "no project with that name"),
    }
  }
  return resolveTo(byName[0]!.id)
}

/** Mirror of `resolveStatusRef` (service/resolve.ts) over a loaded status list. */
function preflightResolveStatus(
  statuses: PreflightProjectStatus[],
  input: Record<string, unknown>,
): { kind: "resolved"; statusId: string } | { kind: "refuse"; refusal: ProjectsPreflightRefusal } {
  const byId = projectsPreflightString(input.statusId)
  const label = (
    byId && !projectsPreflightIsUuid(byId) ? byId : projectsPreflightString(input.statusLabel)
  ).trim()
  if (byId && projectsPreflightIsUuid(byId)) {
    const hit = statuses.find((s) => s.id === byId)
    if (!hit) {
      return {
        kind: "refuse",
        refusal: projectsPreflightRefuse("status_not_found", "status not in project"),
      }
    }
    return { kind: "resolved", statusId: hit.id }
  }
  if (!label) {
    return {
      kind: "refuse",
      refusal: projectsPreflightRefuse("status_required", "statusId or statusLabel required"),
    }
  }
  const matches = statuses.filter((s) => String(s.label).toLowerCase() === label.toLowerCase())
  if (matches.length > 1) {
    return {
      kind: "refuse",
      refusal: projectsPreflightRefuse("status_ambiguous", "multiple statuses match that label"),
    }
  }
  if (matches.length === 0) {
    return {
      kind: "refuse",
      refusal: projectsPreflightRefuse(
        "status_not_found",
        `no status labelled ${JSON.stringify(label)} in this project`,
      ),
    }
  }
  return { kind: "resolved", statusId: matches[0]!.id }
}

const PROJECTS_PREFLIGHT_TASK_MISS = ["no task with key", "task not found", "must be a uuid"]

type PreflightTaskResolution =
  | { kind: "resolved"; taskId: string }
  | { kind: "refuse"; refusal: ProjectsPreflightRefusal }
  | { kind: "unknown" }

/**
 * Resolve a task ref (UUID or display key like ERB-12) through the read path,
 * i.e. the same `resolveTaskRef` + `getTask` the write bridge runs first. Only
 * a recognised "there is no such task" failure refuses; every other read error
 * is left to the handler.
 */
async function preflightResolveTask(
  ref: string,
  ctx: ProjectsCtx,
): Promise<PreflightTaskResolution> {
  if (!ref) return { kind: "unknown" }
  let raw: string
  try {
    raw = await ctx.projects_get(JSON.stringify({ taskId: ref }))
  } catch (err) {
    const message = String((err as { message?: unknown })?.message ?? err).toLowerCase()
    if (PROJECTS_PREFLIGHT_TASK_MISS.some((m) => message.includes(m))) {
      return {
        kind: "refuse",
        refusal: projectsPreflightRefuse("not_found", `no task with key ${JSON.stringify(ref)}`),
      }
    }
    return { kind: "unknown" }
  }
  try {
    const parsed = JSON.parse(raw) as { id?: string; error?: unknown }
    if (!parsed || parsed.error || typeof parsed.id !== "string") return { kind: "unknown" }
    return { kind: "resolved", taskId: parsed.id }
  } catch {
    return { kind: "unknown" }
  }
}

/** `status_delete`: refuse before the gate when the column still holds tasks
 *  (they must be moved out first) or when it is the board's last column. */
export async function deleteStatusPreflight(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<ProjectsPreflightResult> {
  const p = params ?? {}
  const project = await preflightResolveProject(p, ctx)
  if (project.kind === "refuse") return project.refusal
  if (project.kind !== "resolved") return PROJECTS_PREFLIGHT_OK
  const statuses = project.detail?.statuses
  if (!Array.isArray(statuses)) return PROJECTS_PREFLIGHT_OK
  const status = preflightResolveStatus(statuses, p)
  if (status.kind === "refuse") return status.refusal
  if (statuses.length <= 1) {
    return projectsPreflightRefuse("last_status", "project must keep at least one status")
  }
  try {
    const counted = JSON.parse(
      await ctx.projects_tasksByProject(
        JSON.stringify({
          projectId: project.projectId,
          statusId: status.statusId,
          countOnly: true,
        }),
      ),
    ) as { totalCount?: number; error?: unknown }
    if (!counted?.error && typeof counted?.totalCount === "number") {
      // The count is of LIVE tasks only, so zero here is not proof the column
      // is empty (archived rows still block the delete): the handler keeps its
      // own status_in_use guard, this one just refuses the obvious case early.
      if (counted.totalCount > 0) {
        return projectsPreflightRefuse("status_in_use", "Status has tasks")
      }
    }
  } catch {
    // Unreadable: leave the in-use check to the handler.
  }
  return PROJECTS_PREFLIGHT_OK
}

/** `checklist_remove_item`: no point asking a human to approve removing an
 *  item that is not there. Reads the item's checklist through the task it
 *  names when given; fails open otherwise. */
export async function checklistRemoveItemPreflight(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<ProjectsPreflightResult> {
  const p = params ?? {}
  const itemId = projectsPreflightString(p.itemId)
  if (!itemId) return projectsPreflightRefuse("invalid_params", "itemId required")
  if (!projectsPreflightIsUuid(itemId)) {
    return projectsPreflightRefuse("not_found", "checklist item not found")
  }
  const taskRef = projectsPreflightString(p.taskId)
  if (!taskRef) return PROJECTS_PREFLIGHT_OK
  try {
    const view = JSON.parse(
      await ctx.projects_checklistGet(JSON.stringify({ taskId: taskRef })),
    ) as { items?: Array<{ id?: string }>; error?: { code?: string } }
    if (view?.error?.code === "not_found") {
      return projectsPreflightRefuse("not_found", `no task with key ${JSON.stringify(taskRef)}`)
    }
    if (!Array.isArray(view?.items)) return PROJECTS_PREFLIGHT_OK
    if (!view.items.some((i) => i.id === itemId)) {
      return projectsPreflightRefuse("not_found", "checklist item not found on that task")
    }
  } catch {
    // Unreadable: leave it to the handler.
  }
  return PROJECTS_PREFLIGHT_OK
}

/** `delete`: same, no point asking a human to approve deleting nothing. */
export async function deleteTaskPreflight(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<ProjectsPreflightResult> {
  const p = params ?? {}
  const task = await preflightResolveTask(projectsPreflightString(p.taskId), ctx)
  if (task.kind === "refuse") return task.refusal
  return PROJECTS_PREFLIGHT_OK
}

/** `merge`: both sides must exist, and a task cannot be merged into itself
 *  (the same task reached by id and by display key is still itself). */
export async function mergeTasksPreflight(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<ProjectsPreflightResult> {
  const p = params ?? {}
  const sourceRef = projectsPreflightString(p.sourceId)
  const targetRef = projectsPreflightString(p.targetId)
  if (sourceRef && sourceRef === targetRef) {
    return projectsPreflightRefuse("invalid_merge", "cannot merge a task into itself")
  }
  const source = await preflightResolveTask(sourceRef, ctx)
  if (source.kind === "refuse") return source.refusal
  const target = await preflightResolveTask(targetRef, ctx)
  if (target.kind === "refuse") return target.refusal
  if (source.kind === "resolved" && target.kind === "resolved" && source.taskId === target.taskId) {
    return projectsPreflightRefuse("invalid_merge", "cannot merge a task into itself")
  }
  return PROJECTS_PREFLIGHT_OK
}

// --- Checklist tools (spec S13) ------------------------------------------
// The bridge derives the actor kind from the dispatch origin and answers a
// service refusal as a typed `{ error: { code, message, status } }` envelope.

export async function checklistGet(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_checklistGet(JSON.stringify(params ?? {})))
}

export async function checklistAddItems(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_checklistAddItems(JSON.stringify(params ?? {})))
}

export async function checklistUpdateItem(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_checklistUpdateItem(JSON.stringify(params ?? {})))
}

export async function checklistSetValidation(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_checklistSetValidation(JSON.stringify(params ?? {})))
}

export async function checklistRemoveItem(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_checklistRemoveItem(JSON.stringify(params ?? {})))
}

export async function computeAttentionItems(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  // Home passes on the people the caller stands in for; the bridge checks them again.
  const forUserIds = Array.isArray(params?.forUserIds) ? params.forUserIds : []
  return JSON.parse(await ctx.projects_attentionItems(JSON.stringify({ forUserIds })))
}

// tasks_byAssignee — cross-project task list for one assignee (J1).
export async function tasksByAssignee(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_tasksByAssignee(JSON.stringify(params ?? {})))
}

// tasks_byProject — enumerate the tasks in ONE project (BL-151).
export async function tasksByProject(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_tasksByProject(JSON.stringify(params ?? {})))
}

// portfolio_rollup — bounded cross-project board rollup (BL-263): per active
// project, {done, remaining, overdue, %done, biggest-at-risk} in ONE call.
export async function portfolioRollup(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_portfolioRollup(JSON.stringify(params ?? {})))
}

// Deals: a pipeline's top-level tasks with their company, contact and amount.
export async function dealsPipelineCreate(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_dealsPipelineCreate(JSON.stringify(params ?? {})))
}

export async function dealsUpdate(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_dealsUpdate(JSON.stringify(params ?? {})))
}

export async function dealsSearch(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_dealsSearch(JSON.stringify(params ?? {})))
}

export async function dealsRollup(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_dealsRollup(JSON.stringify(params ?? {})))
}

export async function dealsFollowupCandidates(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_dealsFollowupCandidates(JSON.stringify(params ?? {})))
}

export async function dealSendState(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_dealSendState(JSON.stringify(params ?? {})))
}

// company_context — the agent's few lines about the company in view (a company
// tab or its discussion): its open deals by stage, amounts only under deal
// access (the deal read leaves them out otherwise).
const COMPANY_CONTEXT_KINDS = new Set(["kernel:company", "contacts:company-detail"])
const COMPANY_CONTEXT_STAGE_LINES = 4

interface CompanyContextDeal {
  task?: { key?: string; stage?: string | null }
  values?: { amountMinor?: number | null; currency?: string | null; amountPeriod?: string }
}

function formatMinor(minor: number): string {
  return minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2)
}

export async function companyContext(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  const subject = (params?.subject ?? {}) as {
    app?: string
    entityType?: string
    entityId?: string
  }
  const companyId = String(subject.entityId ?? "")
  if (
    !COMPANY_CONTEXT_KINDS.has(`${subject.app}:${subject.entityType}`) ||
    !projectsPreflightIsUuid(companyId)
  ) {
    return { lines: [] }
  }
  const read = JSON.parse(
    await ctx.projects_dealsSearch(JSON.stringify({ companyId, outcome: "open", limit: 100 })),
  ) as { items?: CompanyContextDeal[] }
  const deals = Array.isArray(read?.items) ? read.items : []
  if (deals.length === 0) return { lines: [] }
  const withAmounts = deals.some((d) => d.values)
  const stages = new Map<string, CompanyContextDeal[]>()
  for (const d of deals) {
    const stage = d.task?.stage ?? "No stage"
    stages.set(stage, [...(stages.get(stage) ?? []), d])
  }
  const stageLine = (stage: string, list: CompanyContextDeal[]): string => {
    const keys = list.map((d) => d.task?.key).filter((k): k is string => !!k)
    const shown = keys.slice(0, 3).join(", ") + (keys.length > 3 ? ` +${keys.length - 3}` : "")
    const sums = new Map<string, number>()
    for (const d of list) {
      const v = d.values
      if (!v?.currency || typeof v.amountMinor !== "number") continue
      const unit = `${v.currency}${v.amountPeriod && v.amountPeriod !== "once" ? `/${v.amountPeriod}` : ""}`
      sums.set(unit, (sums.get(unit) ?? 0) + v.amountMinor)
    }
    const money = [...sums.entries()]
      .map(([unit, minor]) => {
        const [currency, period] = unit.split("/")
        return `${currency} ${formatMinor(minor)}${period ? `/${period}` : ""}`
      })
      .join(", ")
    return `${stage}: ${shown}${money ? `, ${money}` : ""}`
  }
  const ordered = [...stages.entries()].sort((a, b) => b[1].length - a[1].length)
  const lines = [
    `${deals.length} open deal${deals.length === 1 ? "" : "s"}${withAmounts ? "" : ", amounts need deal access"}.`,
    ...ordered.slice(0, COMPANY_CONTEXT_STAGE_LINES).map(([stage, list]) => stageLine(stage, list)),
  ]
  const rest = ordered.slice(COMPANY_CONTEXT_STAGE_LINES)
  if (rest.length > 0) {
    const n = rest.reduce((sum, [, list]) => sum + list.length, 0)
    lines.push(`${n} more in ${rest.length} other stage${rest.length === 1 ? "" : "s"}.`)
  }
  return { lines, source: { label: "Deals" } }
}

// company_work — the Work section of a company's page: the work projects whose
// client is the company and their open tasks. Deals are not work: the page's
// Deals section shows them, so pipelines and their deals stay out of this read.
interface CompanyWorkProject {
  id: string
  name: string
  key: string | null
  /** Archived: the company's past work, listed after the live projects. */
  closed?: boolean
  openTasks: number
  tasks: Array<{ id: string; key: string | null; title: string; status: string | null }>
}

export async function companyWork(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  const companyId = String(params?.companyId ?? "")
  if (!projectsPreflightIsUuid(companyId)) {
    return { projects: [], message: "companyId is not a company id. Nothing was read." }
  }
  const listed = JSON.parse(await ctx.projects_companyProjects(JSON.stringify({ companyId }))) as {
    items?: CompanyWorkProject[]
  }
  const projects = Array.isArray(listed?.items) ? listed.items : []
  const liveProjects = projects.filter((p) => !p.closed)
  const live = liveProjects.length
  const closed = projects.length - live
  // The count reads with the live projects: a closed project's leftover tasks are not open work.
  const open = liveProjects.reduce((sum, p) => sum + (p.openTasks ?? 0), 0)
  return {
    projects,
    message: `${live} project${live === 1 ? "" : "s"} with ${open} open task${open === 1 ? "" : "s"} for this company${closed > 0 ? `, and ${closed} closed` : ""}.`,
  }
}

// A dashboard table backed by a project's tasks (manifest entities.task.tableBacking).
export { taskTableBacking } from "~/apps/projects/service/table-backing"

// tasks_aggregate — tasks grouped by status / assignee / priority / due / age in status / SLA
// state / a field, counted or summed (a manager's dashboard chart).
export async function tasksAggregate(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_tasksAggregate(JSON.stringify(params ?? {})))
}

// comment / comments — the task's own discussion thread. There was no comment
// verb on a task at all, and its thread was unreachable: kernel threads are
// participant-gated, so the threadId in a task listing answered "not a
// participant". Both bridge methods resolve the task with viewerId, which
// enrols the caller exactly as opening the task in the web detail pane does.
export async function addComment(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_addComment(JSON.stringify(params ?? {})))
}

export async function listComments(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_listComments(JSON.stringify(params ?? {})))
}

// delete — gated soft-delete of a task + subtree (J1).
export async function deleteTask(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_deleteTask(JSON.stringify(params ?? {})))
}

// merge — gated merge of one task into another (J2).
export async function mergeTasks(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_mergeTasks(JSON.stringify(params ?? {})))
}

// instantiate_template — materialize a project from a template (J2).
export async function instantiateTemplate(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_instantiateTemplate(JSON.stringify(params ?? {})))
}

// add_dependency — add a (cycle-checked) task dependency (J2).
export async function addDependency(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_addDependency(JSON.stringify(params ?? {})))
}

// Per-app data export (Phase 13, E1/E3). Reads tasks under the caller's RLS
// via ctx.db_findMany, so the export never escalates.
export async function exportProjects(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>
  const format = p.format ?? "json"
  const dateRange = p.dateRange as { from?: string; to?: string } | undefined
  const rows: Array<Record<string, unknown>> = []
  for (let offset = 0; ; offset += 1000) {
    const page: Array<Record<string, unknown>> = JSON.parse(
      await ctx.db_findMany(
        "tasks",
        JSON.stringify({ orderBy: { createdAt: "asc" }, limit: 1000, offset }),
      ),
    )
    rows.push(...page)
    if (page.length < 1000) break
  }
  const fromT = dateRange?.from ? Date.parse(dateRange.from) : Number.NEGATIVE_INFINITY
  const toT = dateRange?.to ? Date.parse(dateRange.to) : Number.POSITIVE_INFINITY
  const ranged =
    dateRange?.from || dateRange?.to
      ? rows.filter((r) => {
          const t = Date.parse(String(r.created_at ?? ""))
          return t >= fromT && t <= toT
        })
      : rows
  const projected = ranged.map((row) => {
    const out: Record<string, string> = {}
    for (const [outKey, dbKey] of PROJECTS_EXPORT_COLUMNS) {
      const v = row[dbKey]
      out[outKey] = v === null || v === undefined ? "" : String(v)
    }
    return out
  })
  if (format === "csv") {
    const header = PROJECTS_EXPORT_COLUMNS.map(([k]) => k).join(",")
    const body = projected
      .map((r) => PROJECTS_EXPORT_COLUMNS.map(([k]) => csvCell(r[k])).join(","))
      .join("\n")
    return body ? `${header}\n${body}\n` : `${header}\n`
  }
  return projected
}

// --- U4.12: CI→projects webhook (spec 3.4bis #3) ------------------------
//
// The first deployment to use this runs TeamCity as its CI system (no
// .gitlab-ci.yml in any of its repositories; the GitLab API confirms it: some
// projects' pipeline history shows entries with source:"external" (GitLab's
// field for a 3rd-party CI publishing status back), others show none at all
// for years). TeamCity has no native "send a signed JSON webhook" primitive,
// so the wire contract here is a small, provider-agnostic release-status
// envelope (mirroring monitoring's alert envelope) that ANY CI notifier can
// target — a TeamCity build-status notification script/plugin, or a relay
// off GitLab's own pipeline webhook, maps its payload onto these fields.
//
// Dedup identity: externalRef (e.g. "teamcity:<buildTypeId>:<buildNumber>"
// or a GitLab pipeline id). createTask does NOT dedup on externalRef
// automatically (same contract as tickets) — this handler pre-SELECTs via
// db_findMany before deciding create vs update.
const CI_STATUSES = ["pending", "running", "success", "failed", "canceled"] as const
type CiStatus = (typeof CI_STATUSES)[number]

interface CiStatusEnvelope {
  project: string
  externalRef: string
  status: CiStatus
  title?: string
  url?: string | null
  branch?: string | null
  ts: string | number
}

export function parseCiStatusEnvelope(payload: unknown): CiStatusEnvelope | { error: string } {
  if (!payload || typeof payload !== "object") return { error: "payload must be an object" }
  const p = payload as Record<string, unknown>
  if (typeof p.project !== "string" || p.project.length === 0) {
    return { error: "project: required non-empty string" }
  }
  if (typeof p.externalRef !== "string" || p.externalRef.length === 0) {
    return { error: "externalRef: required non-empty string" }
  }
  if (typeof p.status !== "string" || !CI_STATUSES.includes(p.status as CiStatus)) {
    return { error: `status: must be one of ${CI_STATUSES.join(", ")}` }
  }
  if (typeof p.ts !== "string" && typeof p.ts !== "number") {
    return { error: "ts: required (ISO-8601 string or epoch ms)" }
  }
  const tsMs = new Date(p.ts as string | number).getTime()
  if (Number.isNaN(tsMs)) return { error: "ts: not a parseable timestamp" }
  return {
    project: p.project,
    externalRef: p.externalRef,
    status: p.status as CiStatus,
    title: typeof p.title === "string" ? p.title : undefined,
    url: typeof p.url === "string" ? p.url : null,
    branch: typeof p.branch === "string" ? p.branch : null,
    ts: p.ts as string | number,
  }
}

export function ciTaskTitle(env: CiStatusEnvelope): string {
  const base = env.title ?? `${env.project} release`
  return `[CI] ${base} — ${env.status}`
}

export function ciTaskDescription(env: CiStatusEnvelope): string {
  const lines = [
    `CI release status for **${env.project}**`,
    `Status: ${env.status}`,
    env.branch ? `Branch: ${env.branch}` : null,
    env.url ? `Link: ${env.url}` : null,
    `Reported: ${new Date(env.ts).toISOString()}`,
    `Ref: ${env.externalRef}`,
  ].filter((l): l is string => l !== null)
  return lines.join("\n")
}

/**
 * `ci-status` webhook handler — a CI system (TeamCity notifier / GitLab
 * pipeline-hook relay) reports build/release status for one project. Creates
 * (or, on a later delivery for the same externalRef, updates) ONE task per
 * release/pipeline-run under a "Releases" project — never duplicated, so a
 * pending→running→success/failed sequence for the same build converges on a
 * single row instead of flooding the board.
 */
export async function ciStatusWebhookHandler(
  payload: unknown,
  ctx: ProjectsCtx,
): Promise<{ status: number; body?: string }> {
  const parsed = parseCiStatusEnvelope(payload)
  if ("error" in parsed) {
    return { status: 400, body: `invalid ci-status envelope: ${parsed.error}` }
  }
  const env = parsed

  try {
    // Ensure the "Releases" project exists (search-then-create, same
    // read-then-write idempotency shape the M2 provisioners use).
    const found = JSON.parse(await ctx.projects_search(JSON.stringify({ query: "Releases" })))
    const existingProject = Array.isArray(found?.items)
      ? found.items.find(
          (p: { type?: string; name?: string }) => p.type === "project" && p.name === "Releases",
        )
      : undefined
    let projectId: string
    if (existingProject) {
      projectId = existingProject.id
    } else {
      const created = JSON.parse(
        await ctx.projects_createProject(
          JSON.stringify({
            name: "Releases",
            description:
              "CI/CD release status, one task per release — reported by the CI system's ci-status webhook (U4.12).",
          }),
        ),
      )
      projectId = created.id
    }

    // Pre-SELECT by externalRef (createTask does not dedup on it).
    const existingRows = JSON.parse(
      await ctx.db_findMany(
        "tasks",
        JSON.stringify({ where: { externalRef: env.externalRef }, limit: 1 }),
      ),
    ) as Array<{ id: string }>
    const existingTask = existingRows[0]

    // The task writes answer a refusal as a typed `{ error }` envelope rather
    // than a throw; it is still a failed delivery, not an "ok".
    const throwOnRefusal = (raw: string): void => {
      const out = JSON.parse(raw) as { error?: { code?: string; message?: string } } | null
      if (out?.error) throw new Error(`${out.error.code}: ${out.error.message}`)
    }
    if (existingTask) {
      throwOnRefusal(
        await ctx.projects_updateTask(
          JSON.stringify({
            taskId: existingTask.id,
            title: ciTaskTitle(env),
            description: ciTaskDescription(env),
          }),
        ),
      )
      return { status: 200, body: "ok" }
    }

    throwOnRefusal(
      await ctx.projects_createTask(
        JSON.stringify({
          projectId,
          title: ciTaskTitle(env),
          description: ciTaskDescription(env),
          externalRef: env.externalRef,
        }),
      ),
    )
    return { status: 200, body: "ok" }
  } catch (err) {
    // Transient (DB blip etc.) — 503 so the kernel releases the replay claim
    // and the CI side's retry re-delivers (same contract as monitoring's alert webhook).
    return { status: 503, body: `ci-status processing failed: ${String(err)}` }
  }
}

const CI_SIGNATURE_HEADER = "x-projects-ci-signature"
const CI_WEBHOOK_SECRET_KEY = "ciWebhookSecret"
const CI_FRESHNESS_TTL_CONFIG_KEY = "ciWebhookTtlSeconds"
const CI_DEFAULT_FRESHNESS_TTL_SECONDS = 600

function extractSignedTsMs(body: string): number | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object") return null
  const ts = (parsed as Record<string, unknown>).ts
  if (typeof ts !== "string" && typeof ts !== "number") return null
  const ms = new Date(ts).getTime()
  return Number.isNaN(ms) ? null : ms
}

/**
 * HMAC-SHA256 verifier for the `ci-status` webhook — same construction as
 * monitoring's `monitoringWebhookVerifier` (kernel-minted secret, signed raw
 * body, replay window bound to the signed `ts`).
 */
export async function ciStatusWebhookVerifier(
  params: {
    headers: Record<string, string>
    body: string
    method: string
    query: Record<string, string>
  },
  bridge: CiWebhookVerifyBridge,
  nowMs: number = Date.now(),
): Promise<{ ok: boolean; replayKey?: string; replayTtlSeconds?: number; reason?: string }> {
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(params.headers)) headers[k.toLowerCase()] = v

  const secret = (await bridge.config_get(CI_WEBHOOK_SECRET_KEY)) as string | null
  if (!secret) return { ok: false, reason: "missing_secret" }

  const sig = headers[CI_SIGNATURE_HEADER]
  if (!sig || typeof sig !== "string") return { ok: false, reason: "missing_signature" }

  const expected = await bridge.crypto_hmacSha256Base64(secret, params.body)
  const valid = await bridge.crypto_timingSafeEqual(sig, expected)
  if (!valid) return { ok: false, reason: "signature_mismatch" }

  const tsMs = extractSignedTsMs(params.body)
  if (tsMs === null) return { ok: false, reason: "missing_ts" }
  const rawTtl = await bridge.config_get(CI_FRESHNESS_TTL_CONFIG_KEY)
  const n = typeof rawTtl === "string" ? Number(rawTtl) : rawTtl
  const ttlSeconds =
    typeof n === "number" && Number.isFinite(n) && n > 0 ? n : CI_DEFAULT_FRESHNESS_TTL_SECONDS
  const ttlMs = ttlSeconds * 1000
  if (nowMs - tsMs > ttlMs) return { ok: false, reason: "stale_ts" }
  if (tsMs - nowMs > ttlMs) return { ok: false, reason: "future_ts" }

  // The delivery-id header is unsigned; key replay on the signed body instead.
  const deliveryId = await bridge.crypto_hmacSha256Base64("projects-ci-delivery", params.body)
  return { ok: true, replayKey: deliveryId, replayTtlSeconds: 7 * 24 * 60 * 60 }
}

/** Operator setup read (admin-scoped, not agent-visible): reports whether the
 * ci-source connection minted its webhook secret, and returns it. */
export async function webhookInfoHandler(
  _params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  const secret = (await ctx.config_get(CI_WEBHOOK_SECRET_KEY)) as string | null
  return {
    configured: Boolean(secret),
    secret: secret ?? null,
    signatureHeader: CI_SIGNATURE_HEADER,
    algorithm: "HMAC-SHA256, base64-encoded digest of the raw request body",
  }
}

/** Timeline rows for the kernel's activity read (activitySources), host-side. */
export async function activityRead(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_activityRead(JSON.stringify(params ?? {})))
}

// Time and budgets: Took, the plan, billing terms and period timeboxes.
export async function taskTimeSet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_taskTimeSet(JSON.stringify(params ?? {})))
}

export async function taskTimeGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_taskTimeGet(JSON.stringify(params ?? {})))
}

/** Refuses, before anything is staged, a correction its handler would refuse the caller. */
export async function taskTimeCorrectPreflight(
  params: unknown,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_taskTimeCorrectPreflight(JSON.stringify(params ?? {})))
}

export async function taskTimeCorrect(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_taskTimeCorrect(JSON.stringify(params ?? {})))
}

/** `time_plan_set`'s card: a call that sets nothing, or a basis the terms contradict, is refused before it. */
export async function timePlanSetPreflight(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const out = JSON.parse(await ctx.projects_timePlanSetPreflight(JSON.stringify(params ?? {}))) as {
    error?: { code: string; message: string }
  }
  if (out.error) return { error: { ...out.error, retryable: false } }
  return { ok: true }
}

export async function timePlanSet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_timePlanSet(JSON.stringify(params ?? {})))
}

export async function billingTermsSet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>
  // A project billed from a plan keeps that route while a step of it is not invoiced yet: a rate
  // would bill the same work again from planned vs done.
  if (typeof p.rate === "number" && p.rate > 0) {
    const project = await preflightResolveProject(p, ctx)
    if (project.kind === "resolved") {
      const preview = await invoicingCall(() =>
        ctx.executeTool(
          "invoicing:preview_totals",
          JSON.stringify({ projectId: project.projectId, basis: "hourly" }),
        ),
      )
      const open = preview.ok ? Number(preview.body.openPlanSteps ?? 0) : 0
      if (open > 0) {
        return {
          error: {
            code: "plan_steps_open",
            status: 409,
            retryable: false,
            message: `This project is billed from its billing plan, and ${open} step${open === 1 ? " is" : "s are"} not invoiced yet, so it cannot switch to a rate. Nothing changed.`,
            details: {
              openPlanSteps: open,
              next: "Invoice or remove the open plan steps first, then set the rate.",
            },
          },
        }
      }
    }
  }
  return JSON.parse(await ctx.projects_billingTermsSet(JSON.stringify(params ?? {})))
}

export async function periodTimeboxSet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_periodTimeboxSet(JSON.stringify(params ?? {})))
}

export async function budgetGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const out = JSON.parse(await ctx.projects_budgetGet(JSON.stringify(params ?? {}))) as {
    projectId?: string
    money?:
      | { price: number; currency: string | null }
      | { rate: number; per: string; currency: string | null }
      | { retainer: true; currency: string | null }
    totals?: Array<{ k: string; text: string }>
  }
  // The money half: a holder of the money scope also reads what is invoiced and what is left.
  if (out?.money && out.projectId) {
    const read = await readProjectInvoiced(ctx, out.projectId)
    const price = out.money.currency?.trim() || null
    if (read.ok && read.documents > 0 && !price) {
      // A price with no currency cannot be set against invoices that have one.
      ;(out.money as Record<string, unknown>).invoicedUnavailable = {
        code: "currency_missing",
        message:
          "This project's price has no currency, so what is invoiced and left to invoice are not shown.",
        next: "Set the price again with its currency in billing_terms_set.",
        retryable: false,
      }
    } else if (read.ok && read.documents > 0 && price && read.currency && price !== read.currency) {
      // The price and the invoices are in two currencies: no subtraction means anything.
      ;(out.money as Record<string, unknown>).invoicedUnavailable = mixedCurrencies(
        [price, read.currency],
        "This project's price and its invoices",
      ).error
    } else if (read.ok && read.documents === 0) {
      ;(out.money as Record<string, unknown>).invoicedUnavailable =
        "No issued invoice is linked to this project, so what is invoiced and left to invoice are not shown."
    } else if (read.ok) {
      const invoiced = read.invoicedMinor / 100
      const fmt = (v: number) => formatMoney(v, out.money?.currency ?? read.currency)
      if ("price" in out.money) {
        const left = Math.round((out.money.price - invoiced) * 100) / 100
        out.money = { ...out.money, invoiced, leftToInvoice: left } as typeof out.money
        out.totals?.push(
          { k: "Invoiced", text: fmt(invoiced) },
          { k: "Left to invoice", text: fmt(left) },
        )
      } else {
        // A project billed by the day or the hour has no total to subtract from: what is
        // invoiced stands alone.
        out.money = { ...out.money, invoiced } as NonNullable<typeof out.money> & {
          invoiced: number
        }
        out.totals?.push({ k: "Invoiced", text: fmt(invoiced) })
      }
    } else {
      ;(out.money as Record<string, unknown>).invoicedUnavailable = read.refusal
        ? read.refusal
        : read.off
          ? "Invoicing is not on in this workspace, so what is invoiced is not shown."
          : "I cannot read invoices right now, so what is invoiced is not shown."
    }
  }
  return out
}

function formatMoney(amount: number, currency: string | null): string {
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: currency ?? "EUR",
    }).format(amount)
  } catch {
    return `${amount} ${currency ?? ""}`.trim()
  }
}

/** Error codes that mean the invoicing app is not there to ask, rather than failing. */
const INVOICING_ABSENT = new Set([
  "tool_not_found",
  "unknown_tool",
  "app_disabled",
  "app_not_enabled",
  "not_found",
])

/**
 * A project's invoiced amount, from invoicing's internal `project_invoiced_get` through the
 * declared cross-app call. Any failure is reported as such, never as zero.
 */
async function readProjectInvoiced(
  ctx: ProjectsCtx,
  projectId: string,
  range?: { from: string; to: string },
): Promise<InvoicedRead> {
  let env: {
    status?: string
    result?: unknown
    data?: unknown
    error?: { code?: string } | string
    blocked?: unknown
  }
  try {
    env = JSON.parse(
      await ctx.executeTool(
        "invoicing:project_invoiced_get",
        JSON.stringify({ projectId, ...(range ? { from: range.from, to: range.to } : {}) }),
      ),
    )
  } catch {
    return { ok: false, off: false }
  }
  const body = (env.status === "completed" ? env.result : env.data) as
    | { invoicedExcl?: unknown; currency?: unknown; documents?: unknown[]; error?: unknown }
    | undefined
  if (body && typeof body.invoicedExcl === "number" && !body.error) {
    return {
      ok: true,
      invoicedMinor: body.invoicedExcl,
      currency: typeof body.currency === "string" ? body.currency : null,
      documents: Array.isArray(body.documents) ? body.documents.length : 0,
    }
  }
  const code = typeof env.error === "object" && env.error ? env.error.code : undefined
  // Invoicing refused for good (two currencies, too many documents): its own words, not
  // "cannot read", which says to retry.
  const own = body?.error as
    | { code?: unknown; message?: unknown; next?: unknown; retryable?: unknown }
    | undefined
  if (
    own &&
    own.retryable === false &&
    typeof own.code === "string" &&
    typeof own.message === "string"
  ) {
    return {
      ok: false,
      off: false,
      refusal: {
        code: own.code,
        message: own.message,
        ...(typeof own.next === "string" ? { next: own.next } : {}),
      },
    }
  }
  return { ok: false, off: typeof code === "string" && INVOICING_ABSENT.has(code) }
}

// Margin and cost rates: finance only, chat only, one figure per project.
export async function marginGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const cost = JSON.parse(await ctx.projects_marginCost(JSON.stringify(params ?? {}))) as
    | MarginCost
    | { error: unknown }
  if ("error" in cost) return cost
  const read = await readProjectInvoiced(
    ctx,
    cost.projectId,
    cost.period ? { from: cost.period.from, to: cost.period.to } : undefined,
  )
  return composeMargin(cost, read)
}

export async function costRatesList(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_costRatesList(JSON.stringify(params ?? {})))
}

export async function costRateSet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_costRateSet(JSON.stringify(params ?? {})))
}

// The dated sheet of one project and month, and its export.
export async function timesheetGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_timesheetGet(JSON.stringify(params ?? {})))
}

export async function timesheetExport(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_timesheetExport(JSON.stringify(params ?? {})))
}

// Capacity, company days off and time settings.
export async function capacityGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_capacityGet(JSON.stringify(params ?? {})))
}

export async function daysOffSet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_daysOffSet(JSON.stringify(params ?? {})))
}

export async function daysOffList(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_daysOffList(JSON.stringify(params ?? {})))
}

export async function capacityMove(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_capacityMove(JSON.stringify(params ?? {})))
}

export async function daysOffRemove(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_daysOffRemove(JSON.stringify(params ?? {})))
}

export async function timeSettingsGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_timeSettingsGet(JSON.stringify(params ?? {})))
}

/** Refuses, before anything is staged, a days-per-week change the handler would refuse. */
export async function timeSettingsSetPreflight(
  params: unknown,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_timeSettingsSetPreflight(JSON.stringify(params ?? {})))
}

export async function timeSettingsSet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_timeSettingsSet(JSON.stringify(params ?? {})))
}

// Reconcile: the period's facts, then the proposal the agent groups from its traces.
export async function reconcileFacts(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_reconcileFacts(JSON.stringify(params ?? {})))
}

export async function reconcilePropose(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return priced(JSON.parse(await ctx.projects_reconcilePropose(JSON.stringify(params ?? {}))), ctx)
}

export async function reconcileLineUpdate(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return priced(
    JSON.parse(await ctx.projects_reconcileLineUpdate(JSON.stringify(params ?? {}))),
    ctx,
  )
}

export async function reconcileGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return priced(JSON.parse(await ctx.projects_reconcileGet(JSON.stringify(params ?? {}))), ctx)
}

// ── Create invoice and Undo ─────────────────────────────────────────────────

type InvoicingAnswer =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; off: boolean; code: string; message: string; approvalId?: string | null }

/** A declared call into invoicing, its K4 envelope read once: the body, or why there is none. */
async function invoicingCall(sent: () => Promise<string>): Promise<InvoicingAnswer> {
  let env: {
    status?: string
    result?: unknown
    approval_id?: string | null
    error?: { code?: string; message?: string }
  }
  try {
    env = JSON.parse(await sent())
  } catch (err) {
    return { ok: false, off: false, code: "invoicing_failed", message: String(err) }
  }
  if (env.status === "completed") {
    const body = (env.result ?? {}) as Record<string, unknown>
    const own = body.error as { code?: unknown; message?: unknown } | undefined
    if (body.status === "error" || own) {
      return {
        ok: false,
        off: false,
        code: String(own?.code ?? "invoicing_refused"),
        message: String(own?.message ?? "Invoicing refused."),
      }
    }
    return { ok: true, body }
  }
  if (env.status === "pending_approval") {
    return {
      ok: false,
      off: false,
      code: "pending_approval",
      message: "It waits for an approval.",
      approvalId: typeof env.approval_id === "string" ? env.approval_id : null,
    }
  }
  const code = String(env.error?.code ?? env.status ?? "invoicing_failed")
  return {
    ok: false,
    off: INVOICING_ABSENT.has(code),
    code,
    message: String(env.error?.message ?? "Invoicing did not answer."),
  }
}

/** What to set before a card can make an invoice, said in the person's words. */
const MISSING_SAID: Record<string, string> = {
  issuer_profile: "the issuer profile in Invoicing settings",
  issuer_profile_hidden:
    "a role that can read Invoicing settings (invoicing:settings:read), since the issuer profile is hidden from you",
  company: "the project's company",
  rate: "the project's rate",
  currency: "the project's currency",
  counterparty_mismatch: "a contact of the project's own company",
  billing_contact: "a billing contact on the project's company",
  retainer: "the project's retainer on its recurring schedule in Invoicing",
  billing_address: "the customer's billing address",
  email: "the customer's email address",
  siren: "the customer's SIREN",
}

/** Earlier months' hours inside their retainer, on a month that bills none. */
const WITHIN_FEE =
  "The hours of earlier months on this card are within what their retainer included, and this month bills no retainer, so there is nothing to bill. They stay on the next card."

/** The refusal code Create answers for the first thing missing. */
const MISSING_CODE: Record<string, string> = {
  issuer_profile: "no_issuer_profile",
  issuer_profile_hidden: "issuer_profile_hidden",
  company: "company_missing",
  rate: "rate_missing",
  currency: "currency_missing",
  counterparty_mismatch: "counterparty_mismatch",
  billing_contact: "billing_contact_missing",
  basis: "basis_not_billable",
  retainer: "no_retainer_schedule",
  within_fee: "nothing_to_bill",
  billing_address: "billing_address_missing",
  email: "customer_email_missing",
  siren: "siren_missing",
}

type CardResult = Record<string, unknown> & {
  reconciliationId?: string
  state?: string
  fit?: string
  error?: unknown
}

/**
 * What invoicing finds missing, plus the company's billing contact: a card's invoice goes to the
 * project company's billing contact (else its main contact), so a company with neither cannot
 * have a draft that issues. A retainer month's invoice goes to its schedule's contact instead.
 */
function missingWithContact(found: unknown, from: Record<string, unknown>): string[] {
  const missing = (Array.isArray(found) ? found : []).map(String)
  const needsContact =
    from.basis !== "retainer" &&
    typeof from.companyId === "string" &&
    from.companyId !== "" &&
    !(typeof from.contactId === "string" && from.contactId !== "")
  if (!needsContact) return missing
  // With no contact, what the customer lacks (an address, an email) follows from it: setting the
  // billing contact comes first, and the preview reads that contact's records once it is set.
  const RECIPIENT_GAPS = new Set(["billing_address", "email", "siren"])
  return [
    "billing_contact",
    ...missing.filter((m) => m !== "billing_contact" && !RECIPIENT_GAPS.has(m)),
  ]
}

function money(minor: number, currency: string): { minor: number; currency: string } {
  return { minor, currency }
}

/** "€7,812.00": an amount as the card's summary line says it. */
function moneyText(minor: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).format(minor / 100)
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`
  }
}

/** The step answer of the bridge, or its typed error as the tool's own answer. */
async function step(
  call: (json: string) => Promise<string>,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return JSON.parse(await call(JSON.stringify(input))) as Record<string, unknown>
}

/**
 * A proposed card, priced by invoicing: the VAT and the total including it, and Create invoice
 * when invoicing finds nothing missing. Invoicing off or unable to answer: the card compares
 * planned and done as before, with no Create.
 */
async function priced(card: CardResult, ctx: ProjectsCtx): Promise<CardResult> {
  if (!card || card.error || card.state !== "proposed" || !card.reconciliationId) return card
  const facts = await step(ctx.projects_reconcileCreate, {
    step: "facts",
    reconciliationId: card.reconciliationId,
  })
  if (facts.error) return card
  const { notStarted, ...ask } = facts
  const preview = await invoicingCall(() =>
    ctx.executeTool("invoicing:preview_totals", JSON.stringify(ask)),
  )
  if (!preview.ok) return card
  const p = preview.body
  const currency = typeof p.currency === "string" ? p.currency : null
  const out: CardResult = { ...card }
  if (
    currency &&
    typeof p.excl === "number" &&
    typeof p.vat === "number" &&
    typeof p.incl === "number"
  ) {
    out.tot = [
      { k: "Excl. VAT", v: money(p.excl, currency) },
      { k: "VAT", v: money(p.vat, currency) },
      { k: "Incl. VAT", v: money(p.incl, currency) },
    ]
  }
  const missing = missingWithContact(p.missing, facts)
  const retainer = retainerFacts(p.retainer)
  if (retainer && currency) {
    // The fee and the hours it includes, against the month's time lines.
    const fee = moneyText(retainer.feeExclMinor, currency)
    const rate = moneyText(retainer.overageRateMinor, currency)
    const text = `Retainer: the monthly fee of ${fee} excl. VAT includes ${hoursText(retainer.includedMinutes)}; hours above it are billed at ${rate} an hour. The lines are the month's time, ${hoursText(retainer.usedMinutes)} used. The month is billed once, from this card or by its schedule in Invoicing.`
    out.cardNotes = [{ text }, ...((out.cardNotes as unknown[]) ?? [])].slice(0, 3)
  }
  if (notStarted === true) {
    out.notice = {
      title: "Not started yet",
      text: "This period has not begun, so it has no Create invoice yet.",
    }
    return out
  }
  if (retainer?.billedBySchedule || p.lateOnly === true) {
    // A month is billed once: its schedule's month-end run holds it. An earlier month's later hours
    // on the card are billed from it, alone.
    const late = p.lateOnly === true
    out.notice = {
      title: late ? "Earlier hours only" : "Billed by its schedule",
      text: late
        ? "This month is not billed from this card. Create invoice bills only the hours of earlier months entered after their invoice."
        : "This month is billed by the retainer's schedule in Invoicing, so it has no Create invoice here.",
    }
    if (!late) return out
  }
  if (p.ready === true && missing.length === 0 && card.fit !== "nothing") {
    out.createInvoice = "yes"
    // A retainer month above its hours: the card also offers to leave this month's overage off.
    if (typeof p.overageMinutes === "number" && p.overageMinutes > 0) out.waiveOverage = true
    return out
  }
  if (missing.includes("within_fee") && card.fit !== "nothing") {
    out.notice = { title: "Nothing to bill", text: WITHIN_FEE }
    return out
  }
  const toSet = missing.filter((m) => MISSING_SAID[m]).map((m) => MISSING_SAID[m])
  if (toSet.length > 0 && card.fit !== "nothing") {
    const text = `To create the invoice from this card, set ${toSet.join(", ")}.`
    if (!out.notice) out.notice = { title: "Before Create invoice", text }
    else out.cardNotes = [{ text }, ...((out.cardNotes as unknown[]) ?? [])].slice(0, 3)
  }
  return out
}

/** A retainer month's facts as invoicing's preview gives them, or null on any other basis. */
function retainerFacts(v: unknown): {
  feeExclMinor: number
  includedMinutes: number
  usedMinutes: number
  overageRateMinor: number
  billedBySchedule: boolean
} | null {
  if (!v || typeof v !== "object") return null
  const r = v as Record<string, unknown>
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0)
  return {
    feeExclMinor: n(r.feeExclMinor),
    includedMinutes: n(r.includedMinutes),
    usedMinutes: n(r.usedMinutes),
    overageRateMinor: n(r.overageRateMinor),
    billedBySchedule: r.billedBySchedule === true,
  }
}

/** "40 h", "17.5 h": minutes as hours. */
function hoursText(minutes: number): string {
  return `${Math.round((minutes / 60) * 100) / 100} h`
}

/** A refusal of Create, in the tool's error shape. */
function refusal(code: string, message: string, details: Record<string, unknown> = {}) {
  return { error: { code, status: 409, retryable: false, message, details } }
}

export async function reconcileCreateInvoice(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>
  const base = { reconciliationId: p.reconciliationId, revision: p.revision }
  const prep = await step(ctx.projects_reconcileCreate, {
    ...base,
    step: "prepare",
    ...(typeof p.contactId === "string" ? { contactId: p.contactId } : {}),
  })
  if (prep.error) return prep
  const name = String(prep.projectName ?? "the project")
  // The contact named on the card, else the company's billing contact (prepare resolves it).
  const contactId = typeof prep.contactId === "string" && prep.contactId ? prep.contactId : null

  // Priced and checked before anything is written.
  const preview = await invoicingCall(() =>
    ctx.executeTool(
      "invoicing:preview_totals",
      JSON.stringify({
        projectId: prep.projectId,
        basis: prep.basis,
        companyId: prep.companyId ?? null,
        contactId,
        currency: prep.currency ?? null,
        rateMinor: prep.rateMinor ?? null,
        hoursPerDayMinutes: prep.hoursPerDayMinutes ?? null,
        lines: prep.lines ?? [],
        periodFrom: prep.periodFrom ?? null,
        ...(prep.basis === "retainer"
          ? {
              timeboxMinutes: prep.timeboxMinutes ?? null,
              waiveOverage: p.waiveOverage === true,
            }
          : {}),
      }),
    ),
  )
  if (!preview.ok) {
    return preview.off
      ? refusal(
          "invoicing_off",
          `Invoicing is not on, so no invoice can be made for ${name}. Nothing was created.`,
          {
            next: "Turn the Invoicing app on to invoice from the card.",
          },
        )
      : refusal(preview.code, `${preview.message} Nothing was created.`)
  }
  const missing = missingWithContact(preview.body.missing, prep)
  if (preview.body.ready !== true || missing.length > 0) {
    const first = missing[0] ?? "basis"
    const toSet = missing.filter((m) => MISSING_SAID[m]).map((m) => MISSING_SAID[m])
    return refusal(
      MISSING_CODE[first] ?? "not_ready",
      first === "basis"
        ? `${name} is billed by a fixed price or a billing plan, not from planned vs done. Nothing was created.`
        : first === "within_fee"
          ? `${WITHIN_FEE} Nothing was created.`
          : `No invoice can be made for ${name} yet: set ${toSet.join(", ")}. Nothing was created.`,
      {
        missing,
        next:
          first === "within_fee"
            ? "Nothing to set: say that there is nothing to bill."
            : "Set what is missing, then press Create invoice again.",
      },
    )
  }

  // A month that bills no retainer, with an earlier month's later hours on its card: they are
  // billed alone.
  const lateOnly = preview.body.lateOnly === true
  if (prep.basis === "retainer" && prep.hasRetainerMonth === false && !lateOnly) {
    return refusal(
      "no_retainer_schedule",
      `${name} is billed by a monthly retainer, but this month has no retainer timebox from a recurring schedule, so nothing was created.`,
      {
        next: "Save the retainer on its recurring schedule in Invoicing, then press Create invoice again.",
      },
    )
  }
  const keyed = { ...base, ...(lateOnly ? { lateOnly: true } : {}) }
  const reserved = await step(ctx.projects_reconcileCreate, { ...keyed, step: "reserve" })
  if (reserved.error) return reserved
  if (reserved.moved === true) {
    const lines = (reserved.lines ?? []) as Array<{ name: string; was: number; now: number }>
    const said = lines
      .slice(0, 3)
      .map((l) => `"${l.name}" was ${hoursText(l.was)}, is ${hoursText(l.now)}`)
      .join("; ")
    return refusal(
      "card_changed",
      `Time on this card changed since it was drawn (${said}${lines.length > 3 ? "; ..." : ""}). Nothing was created; the card is brought up to date.`,
      {
        latest: await priced(reserved.latest as CardResult, ctx),
        next: "Show the latest card; Create invoice is pressed on it.",
      },
    )
  }

  // A retainer month drafts its fee and overage; any other card its billed lines.
  const draft = await invoicingCall(() =>
    prep.basis === "retainer"
      ? ctx.executeTool(
          "invoicing:retainer_draft_from_reconcile",
          JSON.stringify({
            reconciliationId: prep.reconciliationId,
            revision: prep.revision,
            ...(p.waiveOverage === true ? { waiveOverage: true } : {}),
            ...(lateOnly ? { lateOnly: true } : {}),
            ...(contactId ? { contactId } : {}),
          }),
        )
      : ctx.executeTool(
          "invoicing:draft_from_reconcile",
          JSON.stringify({
            reconciliationId: prep.reconciliationId,
            revision: prep.revision,
            ...(contactId ? { contactId } : {}),
          }),
        ),
  )
  if (!draft.ok) {
    // No draft: the reservation is given back (kept only if a document carries the key).
    await step(ctx.projects_reconcileCreate, { ...keyed, step: "release" })
    return refusal(
      draft.code,
      `${draft.message} The card's work was released, so it can be billed again.`,
      { next: "Fix what is said, then press Create invoice again." },
    )
  }
  const d = draft.body
  const documentId = String(d.draftId ?? "")
  const finished = await step(ctx.projects_reconcileCreate, {
    ...keyed,
    step: "finish",
    documentId,
    ...(p.waiveOverage === true ? { waiveOverage: true } : {}),
  })
  if (finished.error) return finished

  // A retainer month on a project with dated hours: the month's sheet goes on the draft with the
  // report. A card billed by the day or the hour carries its report only. Invoicing files one
  // sheet per draft, so a second Create on the same card adds none.
  const sheet =
    prep.basis === "retainer" &&
    !lateOnly &&
    prep.datedHours === true &&
    typeof prep.month === "string"
      ? await fileMonthSheet(ctx, String(prep.projectId), prep.month, documentId)
      : null

  const totals = (d.totals ?? {}) as { incl?: number; currency?: string }
  const approved = d.approved === true
  const approvalId = typeof d.approvalId === "string" ? d.approvalId : null
  const incl =
    typeof totals.incl === "number" && totals.currency
      ? moneyText(totals.incl, totals.currency)
      : null
  // A retainer month made without its overage says so on the card, for that month only.
  const waived = prep.basis === "retainer" && p.waiveOverage === true
  const summary = `${
    approved
      ? `Draft made, not issued yet${incl ? `, ${incl} incl. VAT` : ""}`
      : "Draft made, waiting for finance to issue it"
  }${waived ? ". Waived by you this month" : ""}`
  const title = String(d.draftTitle ?? finished.title ?? "")
  const pending =
    approvalId === null
      ? "Its issue approval could not be raised: issue it from the pending list."
      : approved
        ? `Issuing it waits on approval ${approvalId}.`
        : `Issuing it waits for someone who can issue invoices (approval ${approvalId}); you cannot issue it.`
  const createdText = `${summary}. ${title} has no number until a person issues it.`
  return {
    ...finished,
    summary: approvalId === null ? `${summary}; issue it from the pending list` : summary,
    undo: "yes",
    createInvoice: null,
    waiveOverage: null,
    documentId,
    approved,
    approvalId,
    title,
    createdText,
    message: `${createdText} ${pending}${sheet ? ` ${sheet.text}` : ""}`,
    next: "Tell the person the draft is made. Undo on the card discards it; a person issues it.",
  }
}

/**
 * The month's timesheet filed on a card's draft: exported for the person, then that file, the one
 * this call just made and no other, handed to invoicing's `document_attachment_add`. A partial
 * sheet is filed marked partial with its coverage line. Never fails Create: what did not happen
 * is said.
 */
async function fileMonthSheet(
  ctx: ProjectsCtx,
  projectId: string,
  month: string,
  documentId: string,
): Promise<{ filed: boolean; partial: boolean; text: string }> {
  let exported: Record<string, unknown>
  try {
    exported = JSON.parse(
      await ctx.projects_timesheetExport(
        JSON.stringify({ projectId, month, format: "pdf", acceptPartial: true }),
      ),
    ) as Record<string, unknown>
  } catch {
    return {
      filed: false,
      partial: false,
      text: "The month's timesheet was not filed on it: it could not be exported.",
    }
  }
  const err = exported.error as { message?: string } | undefined
  const fileId = typeof exported.fileId === "string" ? exported.fileId : ""
  if (err || !fileId) {
    return {
      filed: false,
      partial: false,
      text: `The month's timesheet was not filed on it${err?.message ? `: ${err.message}` : "."}`,
    }
  }
  const partial = exported.partial === true
  const filed = await invoicingCall(() =>
    ctx.executeTool(
      "invoicing:document_attachment_add",
      JSON.stringify({ documentId, fileId, kind: "timesheet", partial }),
    ),
  )
  if (!filed.ok) {
    return {
      filed: false,
      partial,
      text: `The month's timesheet was exported for you but not filed on it: ${filed.message}`,
    }
  }
  return {
    filed: true,
    partial,
    text: partial
      ? `The month's timesheet is filed on it, marked partial: ${String(exported.coverageLine ?? "")}`.trim()
      : "The month's timesheet is filed on it.",
  }
}

export async function reconcileUndo(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>
  const base = { reconciliationId: p.reconciliationId }
  const prep = await step(ctx.projects_reconcileUndo, { ...base, step: "undo_prepare" })
  if (prep.error) return prep
  if (prep.undone === false) {
    const card = prep.card as Record<string, unknown>
    return { ...card, undone: false, message: `${String(card.message ?? "")}` }
  }
  const discard = await invoicingCall(() =>
    ctx.executeTool(
      "invoicing:reconcile_draft_discard",
      JSON.stringify({
        draft_id: String(prep.documentId ?? ""),
        reconciliationId: String(p.reconciliationId ?? ""),
      }),
    ),
  )
  // A conversation that read outside text holds the discard for the person's own approval;
  // once approved, the draft goes and the card comes back on its own.
  if (!discard.ok && discard.code === "pending_approval") {
    const card = (await step(ctx.projects_reconcileGet, {
      reconciliationId: p.reconciliationId,
    })) as CardResult
    return {
      ...card,
      undone: false,
      approvalId: discard.approvalId ?? null,
      message: `Discarding the draft waits for your approval${discard.approvalId ? ` (approval ${discard.approvalId})` : ""}, because this conversation read outside text. Nothing was discarded yet; once approved, the card comes back.`,
      next: "Tell the person to approve the discard; the card comes back once it runs.",
    }
  }
  const finished = await step(ctx.projects_reconcileUndo, { ...base, step: "undo_finish" })
  if (finished.error) {
    if (!discard.ok) {
      return refusal(
        discard.code,
        `${discard.message} The draft was not discarded; nothing was undone.`,
      )
    }
    return finished
  }
  const card = finished.card as CardResult
  return priced({ ...card, undone: true }, ctx)
}

// Task field definitions and project templates: pass-throughs to their bridge methods.
export async function setFields(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_setFields(JSON.stringify(params ?? {})))
}

export async function saveTemplate(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_saveTemplate(JSON.stringify(params ?? {})))
}

export async function listTemplates(
  params: Record<string, unknown> | undefined,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_listTemplates(JSON.stringify(params ?? {})))
}

// The routine flow record readers (entities.task.routineFlow), server code the kernel calls in process.
export { routineFlowLeastLoaded, routineFlowReadRecords } from "./routine-flow-record"

// Internal reads and marks for the invoicing app's declared calls: never agent-visible.
export async function reconcileLinesRead(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_reconcileLinesRead(JSON.stringify(params ?? {})))
}

export async function reconcileMark(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_reconcileMark(JSON.stringify(params ?? {})))
}

export async function milestoneStatusRead(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_milestoneStatusRead(JSON.stringify(params ?? {})))
}

// ── Client reports ──────────────────────────────────────────────────────────

export async function clientReportsList(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_clientReportsList(JSON.stringify(params ?? {})))
}

export async function clientReportGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_clientReportGet(JSON.stringify(params ?? {})))
}

export async function clientReportSourcesGet(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_clientReportSources(JSON.stringify(params ?? {})))
}

export async function clientReportSaveDraft(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_clientReportSaveDraft(JSON.stringify(params ?? {})))
}

/** `client_report_send`'s card: the same refusals as the send, the pinned check and key. */
export async function clientReportSendPreflight(
  params: unknown,
  ctx: ProjectsCtx,
): Promise<unknown> {
  const out = JSON.parse(
    await ctx.projects_clientReportSendPreflight(JSON.stringify(params ?? {})),
  ) as { ok?: boolean; pinnedParams?: unknown; error?: { code: string; message: string } }
  if (out.error) return { error: { ...out.error, retryable: false } }
  return { ok: true, pinnedParams: out.pinnedParams }
}

export async function clientReportSend(params: unknown, ctx: ProjectsCtx): Promise<unknown> {
  return JSON.parse(await ctx.projects_clientReportSend(JSON.stringify(params ?? {})))
}

/** What a client is shown on a milestone's approval link (internal: the kernel's page). */
export async function milestoneClientActionView(
  params: unknown,
  ctx: ProjectsCtx,
): Promise<unknown> {
  return JSON.parse(await ctx.projects_milestoneClientActionView(JSON.stringify(params ?? {})))
}

const CLOSED_CARD = new Set(["denied", "expired"])

/**
 * `kernel/approval_request:update`: a client report's send card a person rejected, or that
 * expired, closes its draft. Any other card returns at once; the bridge re-reads the card.
 */
export async function onClientReportCardClosed(event: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const d = (event as { data?: { id?: unknown; toolName?: unknown; status?: unknown } })?.data
  if (d?.toolName !== "projects:client_report_send" || !CLOSED_CARD.has(String(d.status)))
    return { status: "ignored" }
  if (typeof d.id !== "string") return { status: "ignored" }
  return JSON.parse(await ctx.projects_clientReportCardClosed(JSON.stringify({ approvalId: d.id })))
}

/** `kernel/portal_share:opened`: a project's reports share turns the report routine on. */
export async function onReportsShareOpened(event: unknown, ctx: ProjectsCtx): Promise<unknown> {
  const d = (event as { data?: { shareId?: unknown; kind?: unknown } })?.data
  if (d?.kind !== "project_reports" || typeof d.shareId !== "string") return { status: "ignored" }
  return JSON.parse(
    await ctx.projects_clientReportsRoutineOn(JSON.stringify({ shareId: d.shareId })),
  )
}

/**
 * `kernel/client_action:decided` for a milestone: the client's answer is the kernel's record
 * (its sender and the company's manager are told). It moves nothing by itself: no task status,
 * timebox, billing step or invoice changes, and an invoice never waits on it. Another app's
 * target, or another type, returns at once.
 */
export async function onMilestoneClientActionDecided(
  event: unknown,
  _ctx: ProjectsCtx,
): Promise<unknown> {
  const d = (event as { data?: { decision?: unknown; target?: { app?: unknown; type?: unknown } } })
    ?.data
  if (d?.target?.app !== "projects" || d.target.type !== "milestone") return { status: "ignored" }
  return { status: "recorded", decision: typeof d.decision === "string" ? d.decision : null }
}
