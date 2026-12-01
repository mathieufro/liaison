// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for projects and tasks (routes.ts). The request
// bodies routes.ts validates with live here, so the contract and the
// validation are one definition (lib/native-contract.ts). Answers are read off
// service/create-project.ts (ProjectDetail, ListProjectsResult),
// release-filter.ts, recently-involved.ts (InvolvedTask), time-plan.ts
// (TimePlanRead), deals.ts (DealBoard), statuses.ts (ProjectStatus),
// fields.ts (ProjectField), tasks.ts (TaskSummary, TaskDetail), checklist.ts
// (ChecklistView, ChecklistItem, ValidationLevel) and transitions.ts.
//
// Timestamps are strings on the wire; a task's `fields` values are open.
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

/** The ONLY values `app_projects.tasks.priority` accepts: the column carries a
 *  `CHECK (priority IN ('low','normal','high','urgent'))` (0000_initial), so any
 *  other string is a constraint violation at INSERT/UPDATE time, not a soft
 *  fallback. Every caller shares this one list. */
export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const
export const CHECKLIST_ITEMS_PER_TASK_MAX = 200
export const LEVELS_MAX = 8

/* -------------------------------------------------------------------------- */
/* Request bodies                                                             */
/* -------------------------------------------------------------------------- */

export const addStatusBodySchema = z.object({
  label: z.string().min(1),
  color: z.string().nullable().optional(),
  terminal: z.boolean().optional(),
  afterStatusId: z.string().uuid().optional(),
})

export const updateStatusBodySchema = z.object({
  label: z.string().min(1).optional(),
  color: z.string().nullable().optional(),
  terminal: z.boolean().optional(),
})

export const reorderStatusesBodySchema = z.object({
  orderedStatusIds: z.array(z.string().uuid()).max(1000),
})

export const migrateStatusBodySchema = z.object({
  targetStatusId: z.string().uuid(),
})

// The project's full list of task fields (replace-all; the service checks each definition, and the
// values tasks hold, with the same errors as the fields_set tool).
export const putFieldsBodySchema = z.object({
  fields: z.array(z.unknown()).max(200),
  renames: z.record(z.string(), z.record(z.string(), z.string())).nullable().optional(),
})

export const createTaskBodySchema = z.object({
  statusId: z.string().uuid().optional(),
  parentTaskId: z.string().uuid().nullable().optional(),
  title: z.string().min(1),
  description: z.string().nullable().optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  dueDate: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  blocked: z.boolean().optional(),
  // Trimmed and length-checked in the service (400 naming the field).
  release: z.string().nullable().optional(),
  beforeTaskId: z.string().uuid().nullable().optional(),
  afterTaskId: z.string().uuid().nullable().optional(),
  // Own label values: group name/id to value name/id, null clears.
  // Resolved in the service (label_not_found / label_archived list the valid values).
  labels: z.record(z.string(), z.string().nullable()).optional(),
  // Values of the project's task fields; checked in the service (422 naming the field).
  fields: z.record(z.string(), z.unknown()).nullable().optional(),
})

export const updateTaskBodySchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  statusId: z.string().uuid().optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  dueDate: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  blocked: z.boolean().optional(),
  release: z.string().nullable().optional(),
  labels: z.record(z.string(), z.string().nullable()).optional(),
  // Field values to set; null empties one, keys left out are untouched.
  fields: z.record(z.string(), z.unknown()).nullable().optional(),
})

export const moveTaskBodySchema = z.object({
  parentTaskId: z.string().uuid().nullable().optional(),
  statusId: z.string().uuid().optional(),
  beforeTaskId: z.string().uuid().nullable().optional(),
  afterTaskId: z.string().uuid().nullable().optional(),
})

// Checklist bodies: shapes only; the per-task limits and the fail-note rule are
// the service's, so REST and the agent tools refuse with the same codes.
export const addChecklistItemsBodySchema = z.object({
  items: z
    .array(
      z.object({
        title: z.string(),
        details: z.string().nullable().optional(),
      }),
    )
    // The per-add limit is the service's (its own error code); this cap only
    // bounds what a body can make zod walk.
    .max(CHECKLIST_ITEMS_PER_TASK_MAX),
})

export const updateChecklistItemBodySchema = z.object({
  title: z.string().optional(),
  details: z.string().nullable().optional(),
  checked: z.boolean().optional(),
  beforeItemId: z.string().uuid().nullable().optional(),
  afterItemId: z.string().uuid().nullable().optional(),
})

const validationEntrySchema = z.object({
  itemId: z.string().uuid(),
  level: z.string().optional(),
  state: z.enum(["not_done", "fail", "success", "na"]).optional(),
  checked: z.boolean().optional(),
  note: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
})

export const setValidationsBodySchema = z.union([
  z.object({
    validations: z.array(validationEntrySchema).max(CHECKLIST_ITEMS_PER_TASK_MAX * LEVELS_MAX),
  }),
  validationEntrySchema,
])

export const validationLevelsBodySchema = z.object({
  levels: z
    .array(
      z.object({
        id: z.string().nullable().optional(),
        // Unknown keys (a legacy `agentAccess`) are stripped.
        name: z.string(),
      }),
    )
    // LEVELS_MAX is enforced by the service with its own error code.
    .max(100),
})

export const createProjectSchema = z.object({
  name: z.string().min(1, "name required"),
  description: z.string().optional(),
  icon: z.string().optional(),
  color: z.string().optional(),
  // Optional explicit project key (e.g. "ERB"); auto-derived from the name when
  // omitted. Format re-validated (and uppercased) in create-project.ts.
  key: z.string().min(1).optional(),
  // Optional sidebar group heading (trimmed, max 60, code invalid_group).
  group: z.string().nullable().optional(),
  // Optional initial columns in board order; omitted = the five defaults.
  // Semantics (dedupe, terminal fallback) live in create-project.ts.
  statuses: z
    .array(
      z.object({
        label: z.string().min(1),
        color: z.string().nullable().optional(),
        terminal: z.boolean().optional(),
      }),
    )
    .max(20)
    .optional(),
  // Show the checklist summary on Kanban cards; default true.
  checklistOnCards: z.boolean().optional(),
  // Time and budgets on the new project; off by default.
  timeBudgets: z.boolean().optional(),
})

export const patchProjectSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  key: z.string().min(1).optional(),
  // Sidebar group heading: trimmed, "" or null clears it, at most 60 chars
  // (checked in update-project.ts, code invalid_group).
  group: z.string().nullable().optional(),
  checklistOnCards: z.boolean().optional(),
  // The project's client: a company the caller can read, or null to clear.
  companyId: z.string().uuid().nullable().optional(),
  // Time and budgets on this project (work projects only); the org's tools follow.
  timeBudgets: z.boolean().optional(),
})

/* -------------------------------------------------------------------------- */
/* Answers                                                                    */
/* -------------------------------------------------------------------------- */

const personRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
})

const projectRowFields = {
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  color: z.string().nullable(),
  icon: z.string().nullable(),
  key: z.string(),
  group: z.string().nullable(),
  ownerId: z.string(),
  owner: personRefSchema,
  taskCount: z.number().int(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
}

const projectStatusSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  label: z.string(),
  color: z.string().nullable(),
  order: z.number(),
  terminal: z.boolean(),
})

const levelSchema = z.object({ id: z.string(), name: z.string() })

/** One task field definition (fields.ts ProjectField). */
const projectFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum([
    "number",
    "date",
    "link",
    "text",
    "amount",
    "choice",
    "choices",
    "checkbox",
    "person",
    "months",
    "lookup",
    "rollup",
    "formula",
  ]),
  required: z.boolean().optional(),
  choices: z.array(z.string()).optional(),
  choiceColors: z.record(z.string(), z.string()).optional(),
  deadline: z.boolean().optional(),
  currency: z.string().optional(),
  linkTo: z
    .object({ app: z.string(), entityType: z.string().optional(), table: z.string().optional() })
    .optional(),
  horizon: z.number().optional(),
  fromOffset: z.union([z.literal(0), z.literal(1)]).optional(),
  emphasis: z.enum(["nonzero", "negative"]).optional(),
  lookup: z
    .object({
      source: z.object({
        tool: z.string(),
        params: z.record(z.string(), z.unknown()).optional(),
        rowsPath: z.string().optional(),
      }),
      match: z.object({ field: z.string(), on: z.string() }),
      value: z.string(),
      valueType: z.enum(["number", "text"]),
    })
    .optional(),
  rollup: z
    .object({
      table: z.string(),
      link: z.string(),
      value: z.string().nullable(),
      agg: z.enum(["sum", "count"]),
      where: z.record(z.string(), z.unknown()).optional(),
      byMonth: z.string().optional(),
    })
    .optional(),
  formula: z.object({ expr: z.string() }).optional(),
})

/** A project with its statuses, fields and settings (create-project.ts ProjectDetail). */
const projectDetailSchema = z.object({
  ...projectRowFields,
  /** A deals board (pipeline project); absent for a work project. */
  kind: z.enum(["pipeline"]).optional(),
  companyId: z.string().optional(),
  timeBudgets: z.boolean().optional(),
  timeBudgetsChangedAt: z.string().optional(),
  timeBudgetsChangedBy: z.object({ id: z.string(), name: z.string() }).optional(),
  statuses: z.array(projectStatusSchema),
  validationLevels: z.array(levelSchema),
  checklistOnCards: z.boolean(),
  fields: z.array(projectFieldSchema),
  /** The key can no longer change (tasks carry it). */
  keyLocked: z.boolean(),
})

const checklistStatusSchema = z.object({
  total: z.number().int(),
  complete: z.number().int(),
  failing: z.number().int(),
  perLevel: z.array(
    z.object({
      levelId: z.string(),
      name: z.string(),
      applicable: z.number().int(),
      success: z.number().int(),
      fail: z.number().int(),
    }),
  ),
  blocking: z.array(
    z.object({ itemId: z.string(), title: z.string(), levels: z.array(z.string()) }),
  ),
})

const taskLabelSchema = z.object({
  groupId: z.string(),
  groupName: z.string(),
  groupArchived: z.boolean(),
  valueId: z.string(),
  valueName: z.string(),
  archived: z.boolean(),
  /** Taken from an ancestor task (`inheritedFromKey`). */
  inherited: z.boolean(),
  inheritedFromKey: z.string().nullable(),
})

const taskFields = {
  id: z.string(),
  orgId: z.string(),
  projectId: z.string(),
  parentTaskId: z.string().nullable(),
  statusId: z.string(),
  number: z.number().int().optional(),
  key: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  assigneeId: z.string().nullable(),
  assignee: personRefSchema.nullable(),
  priority: z.string(),
  dueDate: z.string().nullable(),
  startDate: z.string().nullable(),
  position: z.number(),
  blocked: z.boolean(),
  completedAt: z.string().nullable(),
  release: z.string().nullable(),
  threadId: z.string(),
  depth: z.number().int(),
  childCount: z.number().int(),
  createdBy: z.string(),
  createdByName: z.string().nullable(),
  /** Set when an agent or routine created the task ("{User}'s agent"). */
  createdByAgentLabel: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  labels: z.array(taskLabelSchema),
  timeboxMinutes: z.number().int().nullable().optional(),
  realTotalMinutes: z.number().int().optional(),
  isMilestone: z.boolean().optional(),
  fields: z.record(z.string(), z.unknown()),
  statusEnteredAt: z.string().nullable(),
  /** Shown on cards when the project asks for it (checklistOnCards). */
  checklist: checklistStatusSchema.nullable().optional(),
}

/** A task (tasks.ts TaskDetail / TaskSummary). */
const taskSchema = z.object(taskFields)

const taskTransitionSchema = z.object({
  id: z.string(),
  fromStatusId: z.string().nullable(),
  fromStatusLabel: z.string().nullable(),
  toStatusId: z.string(),
  toStatusLabel: z.string().nullable(),
  actorType: z.enum(["user", "agent", "routine", "system"]),
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  agentId: z.string().nullable(),
  routineId: z.string().nullable(),
  at: z.string(),
})

const checklistItemSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  position: z.number(),
  title: z.string(),
  details: z.string().nullable(),
  checked: z.boolean(),
  /** One validation per level id. */
  validations: z.record(
    z.string(),
    z.object({
      state: z.enum(["success", "not_done", "fail", "na"]),
      by: z.string(),
      via: z.enum(["agent", "human"]),
      source: z.string().nullable(),
      at: z.string(),
    }),
  ),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

const involvementKindSchema = z.enum([
  "commented",
  "mentioned",
  "status_changed",
  "assigned_self",
  "assigned_other",
  "unassigned",
  "moved_project",
  "edited",
  "assigned_by",
  "created",
  "assignee",
])

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

registerNativeRoute({
  method: "GET",
  path: "/api/projects",
  operationId: "listProjects",
  summary:
    "Projects the caller sees (`archived` only|include|exclude, `q`, `cursor`, `limit` up to 100); `nextCursor` null at the end.",
  auth: "bearer",
  query: z.object({
    /** exclude (default), only or include. */
    archived: z.enum(["exclude", "only", "include"]).optional(),
    q: z.string().optional(),
    /** The previous page's nextCursor. */
    cursor: z.string().optional(),
    /** 1-100, default 25. */
    limit: z.string().optional(),
  }),
  response: z.object({
    items: z.array(z.object(projectRowFields)),
    nextCursor: z.string().nullable(),
    total: z.number().int().optional(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/releases",
  operationId: "listProjectReleases",
  summary: "The release names tasks carry, with their task counts.",
  auth: "bearer",
  response: z.array(z.object({ value: z.string(), count: z.number().int() })),
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/involved",
  operationId: "listInvolvedTasks",
  summary:
    "Tasks the caller was recently involved in (`days`, `projectId`, `q`, `release`, `labels` as a JSON object, `limit`), each with how.",
  auth: "bearer",
  query: z.object({
    /** Default 14, at most 90. */
    days: z.string().optional(),
    projectId: z.guid().optional(),
    q: z.string().optional(),
    release: z.string().optional(),
    /** A JSON object: label group id to value id. */
    labels: z.string().optional(),
    limit: z.string().optional(),
  }),
  response: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        key: z.string().nullable(),
        title: z.string(),
        projectId: z.string(),
        projectName: z.string(),
        projectKey: z.string().nullable(),
        statusId: z.string(),
        statusLabel: z.string().nullable(),
        statusTerminal: z.boolean(),
        assigneeId: z.string().nullable(),
        assigneeName: z.string().nullable(),
        priority: z.string(),
        dueDate: z.string().nullable(),
        release: z.string().nullable(),
        threadId: z.string(),
        updatedAt: z.string(),
        involvement: z.object({
          kind: involvementKindSchema,
          at: z.string(),
          viaAgent: z.boolean(),
          actorName: z.string().nullable(),
          statusLabel: z.string().nullable(),
          assigneeName: z.string().nullable(),
          projectName: z.string().nullable(),
          fields: z.array(z.string()),
          summary: z.string(),
        }),
        involvementKinds: z.array(involvementKindSchema),
        timeboxMinutes: z.number().int().nullable().optional(),
        realTotalMinutes: z.number().int().optional(),
        isMilestone: z.boolean().optional(),
      }),
    ),
    totalCount: z.number().int(),
    days: z.number().int(),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects",
  operationId: "createProject",
  summary: "Create a project (409 project_key_taken when the key is used).",
  auth: "bearer",
  requestBody: createProjectSchema,
  response: projectDetailSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/:projectId",
  operationId: "getProject",
  summary: "One project with its statuses, fields and settings.",
  auth: "bearer",
  response: projectDetailSchema,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/projects/:projectId",
  operationId: "updateProject",
  summary: "Change a project's settings.",
  auth: "bearer",
  requestBody: patchProjectSchema,
  response: projectDetailSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/archive",
  operationId: "archiveProject",
  summary: "Archive a project (409 while a retainer still bills it).",
  auth: "bearer",
  response: projectDetailSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/restore",
  operationId: "restoreProject",
  summary: "Bring an archived project back.",
  auth: "bearer",
  response: projectDetailSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/:projectId/time-plan",
  operationId: "getProjectTimePlan",
  summary:
    "How the project's time is billed (409 planning_off when the project uses no time or budget).",
  auth: "bearer",
  response: z.object({
    projectId: z.string(),
    basis: z.enum(["fixed", "none", "hourly", "daily", "retainer"]),
    billerId: z.string().nullable(),
    billerName: z.string().nullable(),
    datedHours: z.boolean(),
    rate: z.number().nullable().optional(),
    fixedPrice: z.number().nullable().optional(),
    currency: z.string().nullable().optional(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/:projectId/deals/board",
  operationId: "getDealBoard",
  summary: "A pipeline project's deals by stage, with each stage's sums per currency.",
  auth: "bearer",
  response: z.object({
    projectId: z.string(),
    timeZone: z.string(),
    closedMonth: z.string(),
    columns: z.array(
      z.object({
        statusId: z.string(),
        label: z.string(),
        dealOutcome: z.enum(["won", "lost"]).nullable(),
        count: z.number().int(),
        /** Absent for a reader without deal amounts. */
        sums: z.array(z.object({ currency: z.string(), sum_minor: z.number() })).optional(),
        deals: z.array(
          z.object({
            taskId: z.string(),
            key: z.string(),
            title: z.string(),
            assigneeId: z.string().nullable(),
            companyId: z.string().nullable(),
            companyName: z.string().nullable(),
            contactId: z.string().nullable(),
            nextStep: z.string().nullable(),
            closedAt: z.string().nullable(),
            quietDays: z.number().int().nullable(),
            amount: z
              .object({
                amountMinor: z.number().nullable(),
                currency: z.string().nullable(),
                amountPeriod: z.string(),
              })
              .optional(),
          }),
        ),
      }),
    ),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/statuses",
  operationId: "addProjectStatus",
  summary: "Add a status (after `afterStatusId`, else at the end).",
  auth: "bearer",
  requestBody: addStatusBodySchema,
  response: projectStatusSchema,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/projects/:projectId/statuses/:statusId",
  operationId: "updateProjectStatus",
  summary: "Rename, recolour or change whether a status ends a task.",
  auth: "bearer",
  requestBody: updateStatusBodySchema,
  response: projectStatusSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/statuses/reorder",
  operationId: "reorderProjectStatuses",
  summary: "Set the order of every status of the project.",
  auth: "bearer",
  requestBody: reorderStatusesBodySchema,
  response: z.array(projectStatusSchema),
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/statuses/:statusId/migrate",
  operationId: "migrateProjectStatusTasks",
  summary: "Move every task of one status to another.",
  auth: "bearer",
  requestBody: migrateStatusBodySchema,
  response: z.object({ movedCount: z.number().int() }),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/statuses/:statusId",
  operationId: "deleteProjectStatus",
  summary: "Delete an empty status (a project keeps at least one).",
  auth: "bearer",
  response: z.object({ deleted: z.literal(true) }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/:projectId/fields",
  operationId: "getProjectFields",
  summary: "The project's task fields.",
  auth: "bearer",
  response: z.object({ projectId: z.string(), fields: z.array(projectFieldSchema) }),
})

registerNativeRoute({
  method: "PUT",
  path: "/api/projects/:projectId/fields",
  operationId: "setProjectFields",
  summary: "Replace the project's task fields (`renames` moves values held under an old key).",
  auth: "bearer",
  requestBody: putFieldsBodySchema,
  response: z.object({ projectId: z.string(), fields: z.array(projectFieldSchema) }),
})

registerNativeRoute({
  method: "PUT",
  path: "/api/projects/:projectId/validation-levels",
  operationId: "setProjectValidationLevels",
  summary: "Set the project's checklist validation levels.",
  auth: "bearer",
  requestBody: validationLevelsBodySchema,
  response: z.object({ levels: z.array(levelSchema) }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/:projectId/tasks",
  operationId: "listProjectTasks",
  summary:
    "The project's tasks (`statusId`, `assigneeId`, `due`, `priority`, `parentTaskId` or `root`, `view` flat|tree, `archived`, `release`, `labels` as a JSON object).",
  auth: "bearer",
  query: z.object({
    statusId: z.string().optional(),
    assigneeId: z.string().optional(),
    due: z.string().optional(),
    priority: z.string().optional(),
    parentTaskId: z.string().optional(),
    /** flat (default) or tree. */
    view: z.string().optional(),
    /** "only": the project's trash (deleted tasks). */
    archived: z.string().optional(),
    release: z.string().optional(),
    /** A JSON object: label group id to value id. */
    labels: z.string().optional(),
  }),
  response: z.object({ items: z.array(taskSchema) }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/tasks",
  operationId: "createTask",
  summary: "Create a task (422 invalid_field when a required field is missing or wrong).",
  auth: "bearer",
  requestBody: createTaskBodySchema,
  response: taskSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/:projectId/tasks/:taskId",
  operationId: "getTask",
  summary:
    "One task (`:taskId` a uuid or a key like `ERB-12`) with its checklist status and status history.",
  auth: "bearer",
  response: z.object({
    ...taskFields,
    checklist: checklistStatusSchema,
    transitions: z.array(taskTransitionSchema),
  }),
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/projects/:projectId/tasks/:taskId",
  operationId: "updateTask",
  summary: "Change a task's fields.",
  auth: "bearer",
  requestBody: updateTaskBodySchema,
  response: taskSchema,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/tasks/:taskId",
  operationId: "deleteTask",
  summary: "Move a task to the trash (restore brings it back).",
  auth: "bearer",
  response: z.object({ deleted: z.literal(true) }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/tasks/:taskId/restore",
  operationId: "restoreTask",
  summary: "Bring a task back from the trash.",
  auth: "bearer",
  response: taskSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/tasks/:taskId/move",
  operationId: "moveTask",
  summary: "Move a task: another parent, another status, or between two siblings.",
  auth: "bearer",
  requestBody: moveTaskBodySchema,
  response: taskSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/projects/:projectId/tasks/:taskId/checklist",
  operationId: "getTaskChecklist",
  summary: "The task's checklist: levels, items with their validations, and the status.",
  auth: "bearer",
  response: z.object({
    levels: z.array(levelSchema),
    items: z.array(checklistItemSchema),
    status: checklistStatusSchema,
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/tasks/:taskId/checklist",
  operationId: "addTaskChecklistItems",
  summary: "Add checklist items to the task.",
  auth: "bearer",
  requestBody: addChecklistItemsBodySchema,
  response: z.object({ items: z.array(checklistItemSchema) }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/projects/:projectId/tasks/:taskId/checklist/validations",
  operationId: "setTaskChecklistValidations",
  summary: "Record one or several validations (a fail needs a note).",
  auth: "bearer",
  requestBody: setValidationsBodySchema,
  response: z.object({ items: z.array(checklistItemSchema) }),
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/projects/:projectId/tasks/:taskId/checklist/:itemId",
  operationId: "updateTaskChecklistItem",
  summary: "Change, check or move one checklist item.",
  auth: "bearer",
  requestBody: updateChecklistItemBodySchema,
  response: checklistItemSchema,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/tasks/:taskId/checklist/:itemId",
  operationId: "removeTaskChecklistItem",
  summary: "Remove one checklist item.",
  auth: "bearer",
  response: z.object({ deleted: z.literal(true), id: z.string(), taskId: z.string() }),
})
