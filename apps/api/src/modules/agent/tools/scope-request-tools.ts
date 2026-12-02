// SPDX-License-Identifier: FSL-1.1-ALv2
import type { RlsClient } from "~/db"
import {
  captureActingAgentId,
  currentRunContext,
  isSharedAgentFrame,
} from "~/modules/agent/runtime/run-context"
import { turnToolScopes } from "~/modules/agent/scopes/effective-scope"
import {
  isWithheldByRoom,
  type RoomWithheldHint,
  roomWithheldHint,
  roomWithheldSentence,
} from "~/modules/agent/scopes/room-withheld"
import { listLockedCapabilities } from "~/modules/agent/tools/tool-bridge"
import { scoreDeferredTools } from "~/modules/agent/tools/tool-rank"
import { toolSynopsis } from "~/modules/agent/tools/tool-search"
import {
  type PERSONAL_MAILBOX_SHARED_AGENT_CODE,
  personalMailboxRefusal,
  requestsMailScope,
} from "~/modules/mail/shared-agent-mailbox"
import { getScopeCatalog } from "~/modules/permissions/scope-catalog"
import { createScopeRequest } from "~/modules/scope-requests/service"

/**
 * Kernel-tool ctx is the `AppContext` built by `createAppContext`. We only read
 * `userId`, `orgId`, `scopes`, `db`, and the optional `agentExecutionThreadId`.
 */
interface ScopeToolCtx {
  userId: string
  orgId: string
  scopes?: string[]
  db: RlsClient
  agentExecutionThreadId?: string
}

/** At most this many entries per result: the digest must fit a tool-result cap. */
export const LOCKED_CAPABILITIES_MAX_RESULTS = 40
const LOCKED_SUMMARY_CHARS = 100

export interface LockedCapabilityDigest {
  name: string
  app: string
  scope: string
  /** One line: the tool description flattened and cut. */
  summary: string
}

/**
 * `list_locked_capabilities` — what this agent could do with more scope,
 * intra-org only.
 *
 * A DIGEST, not a catalog dump: the live walk measured 219 entries with full
 * descriptions, ~131 KB, cut by the platform's tool-result cap before the agent
 * could read it. Each entry is the tool name, its app, the scope it needs and a
 * one-line summary, capped in count with the total and a note when cut.
 *
 * The query narrows on the tool NAME, APP and SCOPE (every term must appear,
 * separators ignored). It used to match inside descriptions too, where half the
 * catalog mentions tickets, so "tickets" returned the mail tools. When nothing
 * holds every term by name, app or scope, the locked tools are RANKED by the
 * same keyword scoring tool_search uses, over their names, apps, scopes and
 * descriptions, so a query of several words ("rate invoice price billing")
 * finds the tools that hold some of them instead of none: an empty answer told
 * the agent the capability did not exist.
 */
export async function handleListLockedCapabilities(
  params: { query?: string },
  ctx: ScopeToolCtx,
): Promise<{
  locked: LockedCapabilityDigest[]
  total: number
  note?: string
  /** Tools the person holds that this conversation's people took away: nothing to request. */
  withheldHere?: Array<{ name: string; app: string; summary: string }>
  withheldByRoom?: RoomWithheldHint
  roomNote?: string
}> {
  // The turn's scope (ceiling ∩ grants), the same set the catalog and the
  // call-time check use: a tool the agent was just refused because its
  // ceiling lacks the scope is locked HERE too, never an empty list.
  const frame = currentRunContext()
  const scopes = turnToolScopes(ctx.scopes ?? [], frame)
  const all = listLockedCapabilities(scopes, ctx.orgId, ctx.userId)
  // A tool the conversation's people took away (the person asking holds it) is not access to
  // request: it is listed apart, with how many lack it and the private answer (room-withheld.ts).
  const byRoom = all.filter((t) => isWithheldByRoom([t.scope], ctx.scopes ?? [], frame))
  let locked = all.filter((t) => !byRoom.includes(t))
  const query = params.query?.trim().toLowerCase()
  if (query) {
    const terms = query.split(/[\s,:./_-]+/).filter(Boolean)
    const matches = (hay: string) => {
      const h = hay.toLowerCase()
      return h.includes(query) || (terms.length > 0 && terms.every((t) => h.includes(t)))
    }
    const byName = locked.filter((t) => matches(`${t.name} ${t.app} ${t.scope}`))
    locked = byName.length > 0 ? byName : rankLockedByWords(locked, query)
  }
  const total = locked.length
  const here = await withheldHere(byRoom, params.query, ctx)
  const shown = locked.slice(0, LOCKED_CAPABILITIES_MAX_RESULTS).map((t) => ({
    name: t.name,
    app: t.app,
    scope: t.scope,
    summary: toolSynopsis(t.description, LOCKED_SUMMARY_CHARS),
  }))
  return {
    locked: shown,
    total,
    ...(total > shown.length
      ? {
          note: `${total - shown.length} more locked tools not shown: pass a query (an app or a task word) to narrow the list.`,
        }
      : {}),
    ...here,
  }
}

/**
 * The tools the conversation's people took away that the query names, with one hint for them
 * all: the reason (the audience), how many lack the access, and the private answer.
 */
async function withheldHere(
  byRoom: ReturnType<typeof listLockedCapabilities>,
  query: string | undefined,
  ctx: ScopeToolCtx,
): Promise<{
  withheldHere?: Array<{ name: string; app: string; summary: string }>
  withheldByRoom?: RoomWithheldHint
  roomNote?: string
}> {
  const q = query?.trim().toLowerCase()
  const named = q
    ? byRoom.filter((t) => `${t.name} ${t.app} ${t.scope}`.toLowerCase().includes(q))
    : byRoom
  const list = (named.length > 0 || !q ? named : rankLockedByWords(byRoom, q)).slice(
    0,
    LOCKED_CAPABILITIES_MAX_RESULTS,
  )
  if (list.length === 0) return {}
  const hint = await roomWithheldHint({
    orgId: ctx.orgId,
    requesterId: ctx.userId,
    actorScopes: ctx.scopes ?? [],
    missing: [...new Set(list.map((t) => t.scope))],
    frame: currentRunContext(),
  })
  if (!hint) return {}
  return {
    withheldHere: list.map((t) => ({
      name: t.name,
      app: t.app,
      summary: toolSynopsis(t.description, LOCKED_SUMMARY_CHARS),
    })),
    withheldByRoom: hint,
    roomNote: roomWithheldSentence(hint),
  }
}

/**
 * The locked tools that hold some of the query's words, best first, scored as tool_search
 * scores its catalog (tool-rank.ts): the name and app weigh most, the scope's words and the
 * description count too.
 */
function rankLockedByWords<
  T extends { name: string; app: string; scope: string; description: string },
>(locked: readonly T[], query: string): T[] {
  const scorable = locked.map((t) => ({
    entry: t,
    toolName: t.name.startsWith(`${t.app}__`) ? t.name.slice(t.app.length + 2) : t.name,
    appName: t.app,
    description: `${t.description} ${t.scope.replace(/[,:_]+/g, " ")}`,
  }))
  return scoreDeferredTools(scorable, query)
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.tool.entry)
}

/** What `request_scope` answers when it files nothing, and what the agent must tell the user. */
export interface ScopeRequestRefused {
  requested: false
  code: typeof PERSONAL_MAILBOX_SHARED_AGENT_CODE
  reason: string
  personalAgentHandle: string | null
}

/** `request_scope` — file a pending, agent-typed scope request for the actor's identity. */
export async function handleRequestScope(
  params: { scopes: string[]; reason?: string },
  ctx: ScopeToolCtx,
): Promise<
  { requested: true; requestId: string; scopes: string[]; access: string[] } | ScopeRequestRefused
> {
  // A SHARED agent (role or system) never gets mail access by request: a person's own mailbox
  // is their personal agent's alone, and an approval would only widen this agent for everyone.
  // Refused before any row exists, with the agent the user should ask instead. The service
  // refuses the same (SharedAgentMailScopeError) for a frame that did not say its kind.
  if (isSharedAgentFrame() && requestsMailScope(params.scopes)) {
    const refusal = await personalMailboxRefusal(ctx.orgId, ctx.userId)
    return {
      requested: false,
      code: refusal.code,
      reason: refusal.message,
      personalAgentHandle: refusal.details.personalAgentHandle,
    }
  }
  // WHO asked. `ctx.userId` is the human whose turn it is and stays the row's
  // identity for RLS; the acting agent is the speaker, and without it the admin
  // row credited the person and named no agent. Same fact, same capture, as the
  // acting agent on an approval request.
  const row = await createScopeRequest(ctx.db, {
    orgId: ctx.orgId,
    requestedBy: ctx.userId,
    requestedByType: "agent",
    agentId: captureActingAgentId(),
    requestedScopes: params.scopes,
    reason: params.reason,
    originatingThreadId: ctx.agentExecutionThreadId,
  })
  // `requestId` draws the request's card under this call (the web decides it in place); what a
  // person reads is the access in words, never that id (an agent once wrote "Request filed:
  // @2e24c1a9-…" for want of any other name for it).
  return {
    requested: true,
    requestId: row.id,
    scopes: row.requestedScopes,
    access: accessInWords(ctx.orgId, row.requestedScopes),
  }
}

/** Each scope as its catalog says it ("Reply to tickets"); a scope the catalog lacks, as is. */
function accessInWords(orgId: string, scopes: string[]): string[] {
  const catalog = new Map(getScopeCatalog(orgId).map((e) => [e.scope, e.description]))
  return scopes.map((scope) => catalog.get(scope) || scope)
}
