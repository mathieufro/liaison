// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The lively tier's walk states (`--walk-states`): the states a walk of every
// screen has to reach that fourteen days of ordinary activity never leave
// behind. Test data for a private box only: refused on a public demo box, and
// on a production server that is not declared a private box.
//
// - a person with two-step sign-in on (`walk-two-step@…`): the seed's password,
//   then a code from WALK_TWO_STEP_SECRET (any TOTP app, or `oathtool --totp -b`),
//   or one of WALK_TWO_STEP_RECOVERY_CODES;
// - a throwaway member (`walk-throwaway@…`) whose only purpose is to be deleted
//   from the account screen during the walk (a re-run provisions it again);
// - a pending scope request: a support person's agent asked for the ticket
//   categories, for the admin to decide (their requests list, and the card under
//   the agent's `request_scope` call in the desk channel: the card shows only to
//   someone who may grant, so it sits where the admin reads it, not in the
//   support person's own agent chat);
// - a pending secret request: the admin's agent asks for an OpenRouter key, the
//   card under its `request_secret` call in the admin's agent chat (pending for
//   24 h, like every secret request);
// - for the admin, the screens `walk-surfaces.ts` fills: a verified Google Drive
//   source link in Knowledge, two ended sessions (done, needs you) on their
//   computer, and the pending card of a month-end run the invoicing app's own
//   draft job drafts from a schedule due now (waited for, never written here),
//   and two meetings seen through two calendars (their own and the team's) for
//   Home's Today.
//
// The update gate is not seed data: the minimum app version is the server's
// (LIAISON_MIN_CLIENT_IOS / LIAISON_MIN_CLIENT_ANDROID, modules/client-policy).
// A walk box shows the "Update required" screen when it is brought up with a
// minimum above the app's version, e.g. `--env LIAISON_MIN_CLIENT_IOS=99.0.0`
// (WALK_UPDATE_GATE_ENV).
//
// Every row goes through the product's own path: the people through the
// provisioning `users` apply, two-step sign-in through `enableUserTotp` (the
// confirm route's writer), the requests through `createScopeRequest` and
// `createSecretRequest`, the agent chats' messages through `sendMessage`.
// Idempotent: a re-run adopts the people, the pending requests and the messages.
import { and, eq } from "drizzle-orm"
import { withSystemDb } from "~/db/privileged"
import { threads, users } from "~/db/schema/kernel"
import { hashToken } from "~/lib/crypto"
import { env } from "~/lib/env"
import { enableUserTotp } from "~/modules/auth/totp-enable"
import { isPublicDemoInstance } from "~/modules/demo/demo-mode"
import { createScopeRequest } from "~/modules/scope-requests/service"
import { createSecretRequest } from "~/modules/secret-requests/service"
import type { SeedContext } from "~/seed/context"
import { provisionPeople } from "~/seed/factories/org/org"
import { actorFor, asUser } from "~/seed/factories/people/actors"
import { orgUserIdsByEmail } from "~/seed/factories/people/people"
import { type HistoryMessageSpec, seedThreadHistory } from "~/seed/factories/threads/history"
import { seedAgentDms } from "~/seed/factories/threads/threads"
import type { SeedDemoWorldResult } from "../demo/seed-demo"
import { demoPersonEmail } from "../demo/seed-org"
import { LIVELY_DESK_CHANNEL_TITLE } from "./activity-plan"
import {
  seedWalkMonthEndRun,
  seedWalkNodeSessions,
  seedWalkSharedMeetings,
  seedWalkSourceLink,
  WALK_MONTH_END_WAIT_MS,
  type WalkMonthEndRun,
  type WalkSessionsResult,
} from "./walk-surfaces"

/** The walk's own people, in the world's support role. */
export const WALK_STATE_PEOPLE = {
  twoStep: { key: "walk-two-step", name: "Sasha Lindqvist" },
  throwaway: { key: "walk-throwaway", name: "Remy Dufour" },
} as const

const WALK_PEOPLE_ROLE = "support"

/** The two-step person's authenticator secret (base32). Test data, private boxes only. */
export const WALK_TWO_STEP_SECRET = "KRSXG5CTMVRXEZLUJFXFIZLTORJWKZLE"

/** The two-step person's recovery codes (each signs in once). Test data, private boxes only. */
export const WALK_TWO_STEP_RECOVERY_CODES = [
  "a1b2c3d4e5f60718293a",
  "b2c3d4e5f60718293a4b",
  "c3d4e5f60718293a4b5c",
  "d4e5f60718293a4b5c6d",
] as const

/** The scope the support person's agent asks for: one the support role does not hold. */
export const WALK_SCOPE_REQUESTED = "tickets:categories:admin"

/** The box env that turns the native apps' update gate on (`walk:up --env`). */
export const WALK_UPDATE_GATE_ENV = {
  LIAISON_MIN_CLIENT_IOS: "99.0.0",
  LIAISON_MIN_CLIENT_ANDROID: "99.0.0",
} as const

export interface WalkStatesResult {
  twoStep: { userId: string; email: string }
  throwaway: { userId: string; email: string }
  scopeRequestId: string
  secretRequestId: string
  /** The admin's Google Drive link in Knowledge (`/knowledge/sources/<id>`). */
  sourceLinkId: string
  /** The admin's computer and its two ended sessions (`/sessions/<id>`). */
  node: WalkSessionsResult
  /** The drafted month-end run and its pending card; null when there is none (no invoicing, or not drafted in time). */
  monthEnd: WalkMonthEndRun | null
  /** The admin's own calendar and the team calendar, both holding the same two Google meetings. */
  sharedMeetings: { calendarIds: string[]; googleIds: string[] }
}

/** Why walk states may not be seeded on this server, or null when they may. */
export function walkStatesRefusal(password: string | undefined): string | null {
  if (isPublicDemoInstance()) {
    return "walk states are test data: refused on a public demo box"
  }
  if (env.NODE_ENV === "production" && !env.LIAISON_PRIVATE_DEMO_BOX) {
    return "walk states are test data: refused on a production server not declared a private box (LIAISON_PRIVATE_DEMO_BOX)"
  }
  if (!password?.trim()) {
    return "walk states need the people's password (--passwords or --passwords-env)"
  }
  return null
}

async function adminOf(orgId: string, userId: string): Promise<{ email: string; name: string }> {
  const [row] = await withSystemDb("seed-walk-states:admin", (tx) =>
    tx
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.id, userId)))
      .limit(1),
  )
  if (!row) throw new Error("walk states: the org's admin is missing")
  return { email: row.email, name: row.name ?? row.email }
}

export async function seedLivelyWalkStates(
  ctx: SeedContext,
  world: SeedDemoWorldResult,
  opts: {
    password: string | undefined
    /** How long to wait for the server's draft job to stage the month-end card (default 2 min). */
    monthEndWaitMs?: number
  },
): Promise<WalkStatesResult> {
  const why = walkStatesRefusal(opts.password)
  if (why) throw new Error(`seedLivelyWalkStates: ${why}`)
  const password = (opts.password ?? "").trim()
  const { org } = world
  const at = (minutesAgo: number) => new Date(ctx.now.getTime() - minutesAgo * 60_000)

  // ── The walk's people, through the provisioning `users` apply ────────────
  const emailOf = (key: string) => demoPersonEmail(world.orgSlug, key).toLowerCase()
  const admin = await adminOf(world.orgId, org.adminUserId)
  await provisionPeople(
    { org: { slug: world.orgSlug, name: org.orgName }, admin },
    Object.values(WALK_STATE_PEOPLE).map((p) => ({
      email: emailOf(p.key),
      name: p.name,
      role: WALK_PEOPLE_ROLE,
      mode: "create" as const,
      password,
    })),
    "seedLivelyWalkStates",
    ctx.log,
  )
  const ids = await orgUserIdsByEmail(world.orgId)
  const idOf = (key: string): string => {
    const id = ids.get(emailOf(key))
    if (!id) throw new Error(`walk states: '${emailOf(key)}' missing after provisioning`)
    return id
  }
  const twoStep = {
    userId: idOf(WALK_STATE_PEOPLE.twoStep.key),
    email: emailOf(WALK_STATE_PEOPLE.twoStep.key),
  }
  const throwaway = {
    userId: idOf(WALK_STATE_PEOPLE.throwaway.key),
    email: emailOf(WALK_STATE_PEOPLE.throwaway.key),
  }

  // ── Two-step sign-in on, through the confirm route's writer ──────────────
  await enableUserTotp({
    orgId: world.orgId,
    userId: twoStep.userId,
    secret: WALK_TWO_STEP_SECRET,
    recoveryCodeHashes: WALK_TWO_STEP_RECOVERY_CODES.map((c) => hashToken(c)),
  })

  // ── The two agent chats the request cards sit in ─────────────────────────
  const support = org.people.find((p) => p.role === "support")
  if (!support) throw new Error("walk states: the world has no support person")
  const founder = org.people.find((p) => p.userId === org.adminUserId)
  if (!founder) throw new Error("walk states: the admin holds no seat of the world")
  const supportActor = await actorFor(ctx, support.userId)
  const adminActor = await actorFor(ctx, founder.userId)
  const dmOf = async (key: string, actor: typeof adminActor): Promise<string> => {
    const [id] = await seedAgentDms(ctx, actor, {
      agentsByHandle: org.agentsByHandle,
      specs: [{ key: `lively:${key}`, agent: "personal", messages: [] }],
    })
    if (!id) throw new Error(`walk states: no agent chat for '${key}'`)
    return id
  }
  // The desk channel the lively activity wrote (everyone sits in it, the admin too).
  const [desk] = await withSystemDb("seed-walk-states:desk", (tx) =>
    tx
      .select({ id: threads.id })
      .from(threads)
      .where(and(eq(threads.orgId, world.orgId), eq(threads.title, LIVELY_DESK_CHANNEL_TITLE)))
      .limit(1),
  )
  if (!desk)
    throw new Error(
      `walk states: no '${LIVELY_DESK_CHANNEL_TITLE}' channel (seed the lively activity first)`,
    )
  const scopeThread = desk.id
  const adminDm = await dmOf(founder.key, adminActor)
  const agentName = (agentId: string) =>
    org.agents.find((a) => a.agentId === agentId)?.displayName ?? "Liaison"

  // ── A pending scope request, as the support person's agent files it ──────
  const scopeRequest = await asUser(supportActor, (tx) =>
    createScopeRequest(tx as never, {
      orgId: world.orgId,
      requestedBy: support.userId,
      requestedByType: "agent",
      agentId: support.personalAgentId,
      requestedScopes: [WALK_SCOPE_REQUESTED],
      reason: "To add a ticket category for the new dealer returns.",
      originatingThreadId: scopeThread,
    }),
  )

  // ── A pending secret request, as the admin's agent files it ──────────────
  const secretRequest = await asUser(adminActor, (tx) =>
    createSecretRequest(tx as never, {
      orgId: world.orgId,
      threadId: adminDm,
      requestedBy: founder.userId,
      agentId: founder.personalAgentId,
      target: { kind: "byok", provider: "openrouter" },
    }),
  )

  const history: HistoryMessageSpec[] = [
    {
      key: "lively:walk:scope-ask",
      threadId: scopeThread,
      actor: supportActor,
      body: "Can we get a ticket category for the dealer returns?",
      at: at(25),
    },
    {
      key: "lively:walk:scope-card",
      threadId: scopeThread,
      actor: supportActor,
      agent: { agentId: support.personalAgentId, displayName: agentName(support.personalAgentId) },
      body: "I can't change ticket categories yet, so I asked for that access. An admin decides.",
      at: at(24),
      metadata: {
        toolCalls: [
          {
            toolCallId: "lively-walk-scope-1",
            toolName: "kernel__request_scope",
            status: "completed",
            args: { scopes: [WALK_SCOPE_REQUESTED], reason: "Add a ticket category" },
            result: {
              requested: true,
              requestId: scopeRequest.id,
              scopes: scopeRequest.requestedScopes,
            },
          },
        ],
      },
    },
    {
      key: "lively:walk:secret-ask",
      threadId: adminDm,
      actor: adminActor,
      body: "Let's use our own OpenRouter key.",
      at: at(15),
    },
    {
      key: "lively:walk:secret-card",
      threadId: adminDm,
      actor: adminActor,
      agent: { agentId: founder.personalAgentId, displayName: agentName(founder.personalAgentId) },
      body: "Paste the key in the card below. It goes straight to the server; I never see it.",
      at: at(14),
      metadata: {
        toolCalls: [
          {
            toolCallId: "lively-walk-secret-1",
            toolName: "kernel__request_secret",
            status: "completed",
            args: { kind: "byok", provider: "openrouter" },
            result: {
              requestId: secretRequest.id,
              kind: "byok",
              target: { provider: "openrouter" },
              card: "posted",
            },
          },
        ],
      },
    },
  ]
  await seedThreadHistory(ctx, history)

  // ── The admin's Knowledge source link, sessions and month-end card ───────
  const sourceLinkId = await seedWalkSourceLink(ctx, adminActor)
  const node = await seedWalkNodeSessions(ctx, {
    userId: founder.userId,
    name: admin.name,
    agentId: founder.personalAgentId,
  })
  const monthEnd = await seedWalkMonthEndRun(
    ctx,
    world,
    adminActor,
    opts.monthEndWaitMs ?? WALK_MONTH_END_WAIT_MS,
  )
  const sharedMeetings = await seedWalkSharedMeetings(ctx, world, adminActor, admin)

  ctx.log(
    `lively: walk states: two-step ${twoStep.email}, throwaway ${throwaway.email}, ` +
      `scope request ${scopeRequest.id}, secret request ${secretRequest.id}, ` +
      `source link ${sourceLinkId}, sessions done ${node.sessions.done} needs-you ${node.sessions.needsYou} ` +
      `(node ${node.nodeId}), ` +
      `meetings ${sharedMeetings.googleIds.join(", ")} on ${sharedMeetings.calendarIds.length} calendars, ` +
      (monthEnd
        ? `month-end run ${monthEnd.runId} approval ${monthEnd.approvalId}; `
        : world.commerce
          ? "month-end run not drafted yet (the invoicing recurring-draft job stages its card within the hour); "
          : "no month-end run (no commerce apps); ") +
      `update gate: bring the box up with ${Object.entries(WALK_UPDATE_GATE_ENV)
        .map(([k, v]) => `--env ${k}=${v}`)
        .join(" ")}`,
  )
  return {
    twoStep,
    throwaway,
    scopeRequestId: scopeRequest.id,
    secretRequestId: secretRequest.id,
    sourceLinkId,
    node,
    monthEnd,
    sharedMeetings,
  }
}
