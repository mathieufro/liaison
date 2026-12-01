// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the agent pages: the agents directory and an
// agent's page (definition-routes.ts, memory/memory-routes.ts), skills and app
// skills (skills/skills-routes.ts), routines (routines/routines-routes.ts) and
// the person's memories (memory/memories-routes.ts). Answers are read off
// definition-routes.ts (the listing, the page, the settings payload, the
// knowledge and activity tabs), context/context.ts (AgentDefinition), the
// skills and routines rows (db/schema/kernel) and @liaison/shared's memory
// entry.
//
// A routine's `flow` and `eventFilter`, a skill's `autoAttach` and a template's
// flow are open objects on the wire (their shapes are validated where they are
// written); the generated clients take no recursive schema.
import {
  createSkillRequestSchema,
  MemoryCreateSchema,
  MemoryEntrySchema,
  MemoryUpdateSchema,
  reasoningLevelSchema,
  updateSkillRequestSchema,
} from "@liaison/shared"
import { z } from "zod"
import { type NativeRouteContract, registerNativeRoute } from "~/lib/native-contract"

const timestamp = z.string()
const open = z.record(z.string(), z.unknown())

/* -------------------------------------------------------------------------- */
/* Request bodies                                                             */
/* -------------------------------------------------------------------------- */

/** An agent's editable fields (definition-routes.ts readWrite); `handle` on create only. */
export const agentWriteBody = z.object({
  handle: z.string().optional(),
  displayName: z.string().optional(),
  avatarColor: z.number().int().optional(),
  systemPrompt: z.string().optional(),
  avatarUrl: z.string().nullable().optional(),
  purpose: z.string().nullable().optional(),
  modelPreference: z.string().nullable().optional(),
  scopeCeiling: z.array(z.string()).optional(),
})

export const appSkillToggleBody = z.object({ scope: z.enum(["user", "org"]) })

/**
 * A routine's fields as the apps send them, published for the generated clients.
 * routines-routes.ts validates the body with @liaison/shared's create and update
 * schemas (kind rules, cron, the flow's own schema), which this mirrors with the
 * flow and event filter open.
 */
const routineWriteFields = {
  name: z.string(),
  title: z.string().nullable().optional(),
  description: z.string(),
  kind: z.enum(["recurring", "scheduled", "event"]).optional(),
  cron: z.string().optional(),
  timezone: z.string().optional(),
  runAt: z.string().optional(),
  event: z.string().optional(),
  prompt: z.string(),
  scopes: z.array(z.string()).optional(),
  visibility: z.enum(["personal", "shared"]).optional(),
  enabled: z.boolean().optional(),
  ownerUserId: z.string().optional(),
  ownerAgentId: z.string().optional(),
  agentModelId: z.string().nullable().optional(),
  agentReasoningLevel: reasoningLevelSchema.nullable().optional(),
  tokenBudget: z.number().int().nullable().optional(),
  hardTokenLimit: z.number().int().nullable().optional(),
  runsOn: z.string().optional(),
  eventFilter: open.nullable().optional(),
  approver: z.enum(["default", "owner"]).optional(),
  followUp: z.boolean().optional(),
  reportThreadId: z.string().nullable().optional(),
  flow: open.nullable().optional(),
}
export const routineCreateBody = z.object(routineWriteFields)
export const routineUpdateBody = z.object(routineWriteFields).partial()

/* -------------------------------------------------------------------------- */
/* Answers                                                                    */
/* -------------------------------------------------------------------------- */

const agentKind = z.string()
const agentState = z.enum(["active", "archived"])

const agentSettingsSchema = z.object({
  id: z.string(),
  handle: z.string(),
  displayName: z.string(),
  kind: agentKind,
  ownerUserId: z.string().nullable(),
  purpose: z.string(),
  avatarUrl: z.string().nullable(),
  avatarColor: z.number().int().nullable(),
  systemPrompt: z.string(),
  modelPreference: z.string().nullable(),
  state: agentState,
  /** Only to a caller who may edit the ceiling (an agents admin). */
  scopeCeiling: z.array(z.string()).optional(),
})

const skillRowSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  authorUserId: z.string().nullable(),
  ownerAgentId: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  body: z.string(),
  domain: z.string().nullable(),
  requiredScopes: z.array(z.string()),
  forkedFrom: z.string().nullable(),
  enabled: z.boolean(),
  autoAttach: open.nullable(),
  createdByUserId: z.string().nullable(),
  createdByActorType: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp,
})

const routineFields = {
  id: z.string(),
  orgId: z.string(),
  ownerUserId: z.string(),
  ownerAgentId: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  kind: z.string(),
  cron: z.string().nullable(),
  timezone: z.string().nullable(),
  runAt: timestamp.nullable(),
  event: z.string().nullable(),
  appName: z.string().nullable(),
  templateKey: z.string().nullable(),
  sourceKind: z.string(),
  prompt: z.string(),
  outputThreadId: z.string().nullable(),
  reportThreadId: z.string().nullable(),
  scopes: z.array(z.string()),
  inferredScopes: z.array(z.string()).nullable(),
  visibility: z.string(),
  agentModelId: z.string().nullable(),
  agentReasoningLevel: z.string().nullable(),
  tokenBudget: z.number().int().nullable(),
  hardTokenLimit: z.number().int().nullable(),
  runsOn: z.string(),
  folder: z.string().nullable(),
  repo: z.string().nullable(),
  model: z.string().nullable(),
  eventFilter: open.nullable(),
  flow: open.nullable(),
  title: z.string().nullable(),
  approver: z.string(),
  enabled: z.boolean(),
  followUp: z.boolean(),
  status: z.string(),
  lastRunAt: timestamp.nullable(),
  lastRunStatus: z.string().nullable(),
  lastRunError: z.string().nullable(),
  createdByUserId: z.string().nullable(),
  createdByActorType: z.string(),
  editedByUserId: z.string().nullable(),
  editedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
}
export const routineRowSchema = z.object(routineFields)

const scopeOption = z.object({
  scope: z.string(),
  app: z.string(),
  description: z.string().optional(),
})

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

function route(c: Omit<NativeRouteContract, "auth">) {
  registerNativeRoute({ ...c, auth: "bearer" })
}

const agentId = z.object({ agentId: z.uuid() })
const id = z.object({ id: z.uuid() })

route({
  method: "GET",
  path: "/api/agents",
  operationId: "listAgents",
  summary: "The agents directory: the agents the person sees.",
  response: z.array(
    z.object({
      id: z.string(),
      handle: z.string(),
      displayName: z.string(),
      purpose: z.string(),
      state: agentState,
      channelCount: z.number().int(),
      kind: agentKind,
      /** Set only on the person's own agent. */
      ownerUserId: z.string().nullable(),
      avatarUrl: z.string().nullable(),
      avatarColor: z.number().int().nullable(),
    }),
  ),
})

const searchHit = z.object({
  agentId: z.string(),
  agentHandle: z.string(),
  agentName: z.string(),
  id: z.string(),
  name: z.string(),
  description: z.string(),
})

route({
  method: "GET",
  path: "/api/agents/search",
  operationId: "searchAgents",
  summary: "The agents sidebar's search: agents, skills, routines and memories matching `q`.",
  query: z.object({ q: z.string().optional() }),
  response: z.object({
    agents: z.array(z.object({ agentId: z.string(), handle: z.string(), displayName: z.string() })),
    skills: z.array(searchHit),
    routines: z.array(searchHit),
    memories: z.array(
      z.object({
        agentId: z.string(),
        agentHandle: z.string(),
        agentName: z.string(),
        path: z.string(),
        name: z.string(),
        description: z.string(),
      }),
    ),
  }),
})

route({
  method: "POST",
  path: "/api/agents",
  operationId: "createAgent",
  summary: "Creates a role agent (agents admins).",
  requestBody: agentWriteBody,
  status: 201,
  response: agentSettingsSchema,
})

route({
  method: "GET",
  path: "/api/agents/:agentId",
  operationId: "getAgent",
  summary: "An agent's page: who it is, its channels, counts, what it can do, where it runs.",
  pathParams: agentId,
  response: z.object({
    id: z.string(),
    handle: z.string(),
    displayName: z.string(),
    kind: agentKind,
    ownerUserId: z.string().nullable(),
    purpose: z.string(),
    avatarUrl: z.string().nullable(),
    avatarColor: z.number().int().nullable(),
    state: agentState,
    lastActivityAt: timestamp.nullable(),
    channels: z.array(z.object({ id: z.string(), handle: z.string(), name: z.string() })),
    counts: z.object({
      skills: z.number().int(),
      routines: z.number().int(),
      memoryFiles: z.number().int(),
      knowledgePointers: z.number().int(),
    }),
    capabilityCategories: z.array(z.string()),
    runsOn: z.enum(["local", "liaison"]),
  }),
})

route({
  method: "GET",
  path: "/api/agents/:agentId/definition",
  operationId: "getAgentDefinition",
  summary: "What the agent runs with: its system prompt, skill index, memory index and tools.",
  pathParams: agentId,
  response: z.object({
    systemPrompt: z.string(),
    skillIndex: z.array(z.object({ name: z.string(), description: z.string() })),
    scopedMemory: z.array(
      z.object({
        name: z.string(),
        path: z.string(),
        description: z.string(),
        line: z.string(),
        requiredScopes: z.array(z.string()),
      }),
    ),
    mcpToolList: z.array(z.object({ name: z.string(), description: z.string() })),
  }),
})

route({
  method: "GET",
  path: "/api/agents/:agentId/knowledge",
  operationId: "getAgentKnowledge",
  summary: "The knowledge folders the agent is pointed at.",
  pathParams: agentId,
  response: z.array(
    z.object({
      id: z.string(),
      collectionId: z.string(),
      collectionName: z.string().nullable(),
      documentCount: z.number().int().nullable(),
      lastUpdatedAt: timestamp.nullable(),
      createdAt: timestamp,
    }),
  ),
})

route({
  method: "GET",
  path: "/api/agents/:agentId/activity",
  operationId: "getAgentActivity",
  summary: "What the agent did, newest first.",
  pathParams: agentId,
  query: z.object({ before: z.string().optional(), limit: z.string().optional() }),
  response: z.array(
    z.object({
      at: timestamp,
      kind: z.enum(["turn", "routine_tick", "sub_run", "ask", "memory_write", "approval"]),
      threadId: z.string().nullable(),
      threadName: z.string().nullable(),
      summary: z.string(),
      summaryKey: z.string(),
      runLocation: z.enum(["liaison", "local", "node"]),
    }),
  ),
})

route({
  method: "GET",
  path: "/api/agents/:agentId/settings",
  operationId: "getAgentSettings",
  summary: "The agent's settings: name, purpose, avatar, prompt, model, scope ceiling (admins).",
  pathParams: agentId,
  response: agentSettingsSchema,
})

route({
  method: "PATCH",
  path: "/api/agents/:agentId",
  operationId: "updateAgent",
  summary: "Changes an agent's settings.",
  pathParams: agentId,
  requestBody: agentWriteBody,
  response: agentSettingsSchema,
})

route({
  method: "POST",
  path: "/api/agents/:agentId/archive",
  operationId: "archiveAgent",
  summary: "Archives a role agent (`blocked`: it still runs routines).",
  pathParams: agentId,
  response: z.object({ blocked: z.boolean(), archivedAt: timestamp.nullable().optional() }),
})

route({
  method: "GET",
  path: "/api/agents/:agentId/memory/tree",
  operationId: "getAgentMemoryTree",
  summary: "The agent's memory files and how full its index is.",
  pathParams: agentId,
  response: z.object({
    files: z.array(
      z.object({
        path: z.string(),
        name: z.string(),
        description: z.string(),
        type: z.string(),
        modified: timestamp,
        requiredScopes: z.array(z.string()),
        sourceKind: z.string(),
        threadHandle: z.string().nullable(),
      }),
    ),
    index: z.object({ lines: z.number().int(), nearLimit: z.boolean(), full: z.boolean() }),
  }),
})

route({
  method: "GET",
  path: "/api/agent/skills",
  operationId: "listSkills",
  summary:
    "The skills the person can see (org, personal, app); `ownerAgentId` lists one agent's own skills.",
  query: z.object({ ownerAgentId: z.string().optional() }),
  response: z.array(
    z.object({
      id: z.string().nullable(),
      name: z.string(),
      description: z.string(),
      body: z.string(),
      source: z.string(),
      appName: z.string().nullable(),
      requiredScopes: z.array(z.string()),
      domain: z.string().nullable(),
      forkedFrom: z.string().nullable(),
      createdByActorType: z.string().nullable(),
      ownerAgentId: z.string().nullable().optional(),
      canWrite: z.boolean(),
    }),
  ),
})

route({
  method: "POST",
  path: "/api/agent/skills",
  operationId: "createSkill",
  summary: "Creates a skill (the caller's personal agent's, or `ownerAgentId`'s).",
  requestBody: createSkillRequestSchema,
  status: 201,
  response: skillRowSchema,
})

route({
  method: "PUT",
  path: "/api/agent/skills/:id",
  operationId: "updateSkill",
  summary: "Replaces a skill's name, description, body and scopes.",
  pathParams: id,
  requestBody: updateSkillRequestSchema,
  response: skillRowSchema,
})

route({
  method: "DELETE",
  path: "/api/agent/skills/:id",
  operationId: "deleteSkill",
  summary: "Deletes a skill.",
  pathParams: id,
  status: 204,
  response: null,
})

route({
  method: "POST",
  path: "/api/agent/skills/:id/fork",
  operationId: "forkSkill",
  summary: "Copies a skill (or an app's built-in one) as the person's own (`name` to rename it).",
  pathParams: z.object({ id: z.string() }),
  requestBody: z.object({ name: z.string().min(1).max(60).optional() }),
  status: 201,
  response: skillRowSchema,
})

route({
  method: "GET",
  path: "/api/agent/app-skills",
  operationId: "listAppSkills",
  summary: "The skills installed apps ship, and whether each is on for the person.",
  response: z.array(
    z.object({
      appName: z.string(),
      name: z.string(),
      description: z.string(),
      enabled: z.boolean(),
    }),
  ),
})

route({
  method: "GET",
  path: "/api/agent/app-skills/:app/:name",
  operationId: "getAppSkill",
  summary: "One app skill with its text.",
  pathParams: z.object({ app: z.string(), name: z.string() }),
  response: z.object({
    appName: z.string(),
    name: z.string(),
    description: z.string(),
    body: z.string(),
    requiredScopes: z.array(z.string()),
    enabled: z.boolean(),
  }),
})

route({
  method: "POST",
  path: "/api/agent/app-skills/:app/:name/toggle",
  operationId: "toggleAppSkill",
  summary: "Turns an app skill on or off for the person (`user`) or the workspace (`org`).",
  pathParams: z.object({ app: z.string(), name: z.string() }),
  requestBody: appSkillToggleBody,
  response: z.object({ enabled: z.boolean(), appName: z.string(), skillName: z.string() }),
})

route({
  method: "GET",
  path: "/api/agent/routines",
  operationId: "listRoutines",
  summary:
    "The routines the person sees (`visibility=shared`: the team's), with whether they may edit each.",
  query: z.object({
    visibility: z.string().optional(),
    ownerAgentId: z.string().optional(),
    /** `1`: each routine's latest run and its steps' states. */
    includeLastRun: z.literal("1").optional(),
  }),
  response: z.array(
    z.object({
      ...routineFields,
      canWrite: z.boolean(),
      lastRun: z
        .object({
          id: z.string(),
          ranAt: timestamp,
          status: z.string(),
          steps: z
            .array(
              z.object({
                id: z.string(),
                type: z.string().optional(),
                state: z.string(),
                startedAt: timestamp.nullable().optional(),
                endedAt: timestamp.nullable().optional(),
              }),
            )
            .nullable(),
        })
        .nullable()
        .optional(),
    }),
  ),
})

route({
  method: "POST",
  path: "/api/agent/routines",
  operationId: "createRoutine",
  summary: "Creates a routine (recurring, scheduled or on an event).",
  requestBody: routineCreateBody,
  status: 201,
  response: routineRowSchema,
})

route({
  method: "PUT",
  path: "/api/agent/routines/:id",
  operationId: "updateRoutine",
  summary: "Changes a routine.",
  pathParams: id,
  requestBody: routineUpdateBody,
  response: routineRowSchema,
})

route({
  method: "DELETE",
  path: "/api/agent/routines/:id",
  operationId: "deleteRoutine",
  summary: "Deletes a routine.",
  pathParams: id,
  status: 204,
  response: null,
})

route({
  method: "GET",
  path: "/api/agent/routines/scope-options",
  operationId: "listRoutineScopeOptions",
  summary: "The scopes a routine of the person can be given.",
  response: z.array(scopeOption),
})

route({
  method: "GET",
  path: "/api/agent/routines/templates",
  operationId: "listRoutineTemplates",
  summary: "The routines installed apps offer, and whether each is on.",
  response: z.array(
    z.object({
      appName: z.string(),
      templateKey: z.string(),
      description: z.string(),
      kind: z.string(),
      enabled: z.boolean(),
      event: z.string().optional(),
      scopes: z.array(z.string()).optional(),
      prompt: z.string().optional(),
      flow: open.optional(),
      eventFilter: open.optional(),
    }),
  ),
})

route({
  method: "GET",
  path: "/api/agent/routines/events",
  operationId: "listRoutineEvents",
  summary: "The events a routine can run on.",
  response: z.array(
    z.object({ event: z.string(), app: z.string(), entity: z.string(), action: z.string() }),
  ),
})

route({
  method: "GET",
  path: "/api/agent/memories",
  operationId: "listMemories",
  summary: "The person's memories.",
  response: z.array(MemoryEntrySchema),
})

route({
  method: "POST",
  path: "/api/agent/memories",
  operationId: "createMemory",
  summary: "Writes a memory.",
  requestBody: MemoryCreateSchema,
  status: 201,
  response: MemoryEntrySchema,
})

route({
  method: "PATCH",
  path: "/api/agent/memories/:type/:name",
  operationId: "updateMemory",
  summary: "Changes a memory's description or content.",
  pathParams: z.object({ type: z.string(), name: z.string() }),
  requestBody: MemoryUpdateSchema,
  response: MemoryEntrySchema,
})

route({
  method: "DELETE",
  path: "/api/agent/memories/:type/:name",
  operationId: "deleteMemory",
  summary: "Deletes a memory.",
  pathParams: z.object({ type: z.string(), name: z.string() }),
  status: 204,
  response: null,
})
