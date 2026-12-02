// SPDX-License-Identifier: FSL-1.1-ALv2
import type { ApprovalSummary } from "@liaison/shared"
import { and, eq } from "drizzle-orm"
import { z } from "zod"
import {
  handOverOpenDeals,
  handOverOpenTasks,
  type LeaverDeal,
  openDealsOwnedBy,
  openTasksAssignedTo,
} from "~/apps/projects/service/leaver-deals"
import type { RlsClient } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { users } from "~/db/schema/kernel"
import { manifestRegistry, toolRegistry } from "~/modules/apps/app-registries"
import { registerApprovalSummarizer } from "~/modules/apps/approval-summarizers"
import { registerBulkAgentTools } from "~/modules/apps/bulk-agent-tools"
import {
  companiesManagedBy,
  type HandOverResult,
  handOverCompanies,
  handOverRefusal,
  raiseUnownedRows,
} from "~/modules/contacts/company-unowned"
import { clearNextInLineNaming } from "~/modules/users/away"
import { assertMayDeactivate, deactivateUser, UserAuthorityError } from "~/modules/users/service"

const KERNEL_BULK: Record<string, any> = {
  deactivateUsers: {
    label: "Deactivate users",
    underlyingTool: "deactivateUser",
    dispatchMode: "perItem",
    perItemParam: "userId",
    agentTool: "bulkDeactivateUsers",
    // Each person's companies go to the same new manager, or none.
    sharedFields: ["accountsTo"],
    // Admin bulk action: deferred from the hot tool core (discoverable via tool_search).
    deferLoading: true,
  },
}

const ACCOUNTS_TO_DESCRIPTION =
  "Who takes over the companies this person manages, the open deals they own and their open tasks: a person's id, or null to leave them without an owner."

const KERNEL_BULK_TOOLS: Record<string, any> = {
  deactivateUser: {
    requiredScopes: ["kernel:users:admin"],
    writesToTable: "kernel.users",
    params: {
      properties: {
        userId: { type: "string" },
        // No type: a person's id or null; the underlying tool checks it.
        accountsTo: { description: ACCOUNTS_TO_DESCRIPTION },
      },
    },
  },
}

/** kernel:deactivateUser: who loses access. */
export async function summarizeDeactivateUser(
  params: unknown,
  ctx: { tx: RlsClient },
): Promise<ApprovalSummary> {
  const userId = (params as { userId?: unknown } | null)?.userId
  let who = "(no account named)"
  if (typeof userId === "string") {
    const [u] = await ctx.tx
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
    who = u ? (u.name ? `${u.name} (${u.email})` : u.email) : userId
  }
  return {
    kind: "deactivate_user",
    title: `Deactivate ${who}`,
    lines: [
      "This account can no longer sign in, and its open sessions end.",
      "An admin can reactivate it later; nothing it owns is deleted.",
    ],
  }
}

function companiesWord(n: number): string {
  return n === 1 ? "1 company" : `${n} companies`
}

/** The refusal of a deactivation whose companies nobody was named for: the one question. */
function dealsWord(n: number): string {
  return n === 1 ? "1 open deal" : `${n} open deals`
}

function tasksWord(n: number): string {
  return n === 1 ? "1 open task" : `${n} open tasks`
}

/** "A, B, C, and 2 more". */
function someOf(names: string[]): string {
  const shown = names.slice(0, 5)
  const more = names.length > shown.length ? `, and ${names.length - shown.length} more` : ""
  return `${shown.join(", ")}${more}`
}

function accountsToQuestion(o: {
  name: string
  managed: { name: string }[]
  deals: { key: string }[]
  tasks: { key: string }[]
}): string {
  const owns = [
    ...(o.managed.length > 0
      ? [`manages ${companiesWord(o.managed.length)} (${someOf(o.managed.map((c) => c.name))})`]
      : []),
    ...(o.deals.length > 0
      ? [`owns ${dealsWord(o.deals.length)} (${someOf(o.deals.map((d) => d.key))})`]
      : []),
    ...(o.tasks.length > 0
      ? [`has ${tasksWord(o.tasks.length)} (${someOf(o.tasks.map((t) => t.key))})`]
      : []),
  ]
  const said =
    owns.length > 2 ? `${owns.slice(0, -1).join(", ")} and ${owns.at(-1)}` : owns.join(" and ")
  return `${o.name} ${said}. Say who takes them over: accountsTo with a person's id, or accountsTo null to leave them without an owner. Nothing was changed.`
}

function deactivatedMessage(
  name: string,
  h: HandOverResult | null,
  deals: { key: string; title: string }[],
  tasks: { key: string; title: string }[],
  toName: string | null,
  standInsCleared: string[],
): string {
  const parts = [`${name} is deactivated.`]
  if (deals.length > 0)
    parts.push(
      toName
        ? `${dealsWord(deals.length)} moved to ${toName}: ${someOf(deals.map((d) => `${d.key} ${d.title}`))}.`
        : `${dealsWord(deals.length)} now ${deals.length === 1 ? "has" : "have"} no owner: ${someOf(deals.map((d) => `${d.key} ${d.title}`))}.`,
    )
  if (tasks.length > 0)
    parts.push(
      toName
        ? `${tasksWord(tasks.length)} moved to ${toName}: ${someOf(tasks.map((t) => `${t.key} ${t.title}`))}.`
        : `${tasksWord(tasks.length)} now ${tasks.length === 1 ? "has" : "have"} no assignee: ${someOf(tasks.map((t) => `${t.key} ${t.title}`))}.`,
    )
  if (standInsCleared.length > 0)
    parts.push(
      `${someOf(standInsCleared)} named ${name} next in line while away: that is cleared, so their requests follow the usual routing. They may name someone else.`,
    )
  if (!h) return parts.join(" ")
  if (h.moved.length > 0)
    parts.push(
      `${companiesWord(h.moved.length)} moved to ${h.toName ?? "their new account manager"}: ${h.moved.map((c) => c.name).join(", ")}.`,
    )
  if (h.skipped.length > 0) {
    parts.push(
      `${companiesWord(h.skipped.length)} stayed without one: ${h.skipped.map((s) => s.reason).join(" ")}`,
    )
  } else if (h.unowned.length > 0) {
    parts.push(
      `${h.unowned.map((c) => c.name).join(", ")}: no account manager now. Admins see them on Home until someone takes them over.`,
    )
  }
  return parts.join(" ")
}

/**
 * Deactivate a person, answering the question of the companies they manage, their open deals and
 * their open tasks in the same transaction (`accountsTo`: a person's id, or null for nobody).
 * Someone who holds any of them, with `accountsTo` absent, is refused `accounts_to_required` with the count and nothing changes.
 * The tool and the admin route share it, so neither can skip the question.
 */
export async function deactivateWithCompanies(args: {
  orgId: string
  actorId: string
  actorScopes: string[]
  userId: string
  accountsTo?: string | null
}): Promise<
  | { error: { code: string; message: string } }
  | {
      id: string
      message: string
      deals?: { movedTo: string | null; moved: { id: string; key: string; title: string }[] }
      tasks?: { movedTo: string | null; moved: { id: string; key: string; title: string }[] }
      nextInLineCleared?: string[]
      companies?: {
        movedTo: string | null
        moved: { id: string; name: string }[]
        withoutManager: { id: string; name: string }[]
        skipped: { id: string; name: string; reason: string }[]
      }
    }
> {
  const { orgId, actorId, actorScopes, userId, accountsTo } = args
  if (userId === actorId) {
    return { error: { code: "invalid_params", message: "Cannot deactivate own account" } }
  }
  if (typeof accountsTo === "string") {
    const refused = await handOverRefusal(orgId, userId, accountsTo)
    if (refused) return { error: refused }
  }
  type Outcome =
    | {
        kind: "accounts_to_required"
        name: string
        managed: { name: string }[]
        deals: { key: string }[]
        tasks: { key: string }[]
      }
    | { kind: "not_found" }
    | {
        kind: "done"
        id: string
        name: string
        handOver: HandOverResult | null
        movedDeals: LeaverDeal[]
        movedTasks: LeaverDeal[]
        toName: string | null
        standInsCleared: string[]
      }
  let outcome: Outcome
  try {
    outcome = await withPrivilegedDb(orgId, "kernel-bulk-deactivate", async (tx) => {
      const [target] = await tx
        .select({ name: users.name, email: users.email })
        .from(users)
        .where(and(eq(users.id, userId), eq(users.orgId, orgId)))
        .limit(1)
      const name = target?.name || target?.email || "This person"
      // Authority first: someone who may not deactivate them learns nothing of their companies.
      await assertMayDeactivate(tx, { targetId: userId, orgId, actorScopes })
      // Nothing changes until the question of their companies is answered.
      const managed = await companiesManagedBy(tx, orgId, userId)
      const deals = await openDealsOwnedBy(tx, orgId, userId)
      const tasks = await openTasksAssignedTo(tx, orgId, userId)
      if (
        (managed.length > 0 || deals.length > 0 || tasks.length > 0) &&
        accountsTo === undefined
      ) {
        return { kind: "accounts_to_required" as const, name, managed, deals, tasks }
      }
      const result = await deactivateUser(tx, {
        targetId: userId,
        actorId,
        orgId,
        actorScopes,
      })
      if (!result) return { kind: "not_found" as const }
      let handOver: HandOverResult | null = null
      if (managed.length > 0) {
        handOver = await handOverCompanies(tx, {
          orgId,
          actorId,
          fromUserId: userId,
          accountsTo: accountsTo ?? null,
        })
        await raiseUnownedRows(tx, {
          orgId,
          leftUserId: userId,
          actorId,
          companyIds: handOver.unowned.map((c) => c.id),
        })
      }
      // Their open deals go with their accounts (B2c-8), in this transaction.
      const movedDeals =
        deals.length > 0
          ? await handOverOpenDeals(tx, {
              orgId,
              actorId,
              fromUserId: userId,
              toUserId: accountsTo ?? null,
            })
          : []
      // Their open tasks follow the same answer, so no work stays with someone who left.
      const movedTasks =
        tasks.length > 0
          ? await handOverOpenTasks(tx, {
              orgId,
              actorId,
              fromUserId: userId,
              toUserId: accountsTo ?? null,
            })
          : []
      const toName =
        typeof accountsTo === "string"
          ? ((
              await tx
                .select({ name: users.name, email: users.email })
                .from(users)
                .where(and(eq(users.id, accountsTo), eq(users.orgId, orgId)))
                .limit(1)
            )[0]?.name ?? null)
          : null
      const standInsCleared = await clearNextInLineNaming(tx, orgId, userId)
      return {
        kind: "done" as const,
        id: result.id,
        name,
        handOver,
        movedDeals,
        movedTasks,
        toName,
        standInsCleared,
      }
    })
  } catch (err) {
    if (err instanceof UserAuthorityError) {
      const code = err.code === "LAST_ADMIN" ? "last_admin" : "forbidden"
      return { error: { code, message: err.message } }
    }
    throw err
  }
  if (outcome.kind === "not_found") {
    return { error: { code: "not_found", message: "User not found" } }
  }
  if (outcome.kind === "accounts_to_required") {
    return { error: { code: "accounts_to_required", message: accountsToQuestion(outcome) } }
  }
  return {
    id: outcome.id,
    message: deactivatedMessage(
      outcome.name,
      outcome.handOver,
      outcome.movedDeals,
      outcome.movedTasks,
      outcome.toName,
      outcome.standInsCleared,
    ),
    ...(outcome.movedDeals.length > 0
      ? {
          deals: {
            movedTo: accountsTo ?? null,
            moved: outcome.movedDeals.map((d) => ({ id: d.id, key: d.key, title: d.title })),
          },
        }
      : {}),
    ...(outcome.movedTasks.length > 0
      ? {
          tasks: {
            movedTo: accountsTo ?? null,
            moved: outcome.movedTasks.map((t) => ({ id: t.id, key: t.key, title: t.title })),
          },
        }
      : {}),
    ...(outcome.standInsCleared.length > 0 ? { nextInLineCleared: outcome.standInsCleared } : {}),
    ...(outcome.handOver
      ? {
          companies: {
            movedTo: accountsTo ?? null,
            moved: outcome.handOver.moved,
            withoutManager: outcome.handOver.unowned,
            skipped: outcome.handOver.skipped,
          },
        }
      : {}),
  }
}

/**
 * Register kernel-scoped bulk runtime: manifest entries for the kernel "app",
 * and an underlying `deactivateUser` tool that the bulk dispatcher invokes
 * per-item. Idempotent — safe to call multiple times.
 */
export function registerKernelBulkApp(orgId: string): void {
  toolRegistry.set([orgId, "kernel", "deactivateUser"], {
    appName: "kernel",
    name: "deactivateUser",
    deferLoading: true,
    description:
      "Deactivate a user account (admin only). Gated: lands as an approval a person decides.",
    searchKeywords: [
      "désactiver",
      "retirer",
      "départ",
      "disable",
      "utilisateur",
      "collaborateur",
      "remove",
      "deactivate",
      "user",
    ],
    requiredScopes: ["kernel:users:admin"],
    // Who may sign in is a person's decision, as role edits are (kernel:create_role): an agent's
    // call parks for one, whatever the turn read. A person's own click runs at once.
    trustBoundary: "user",
    gated: true,
    approvalImpact: "internal",
    // Sets the target account's status: a kernel.users row.
    writesToTable: "kernel.users",
    params: z.object({
      userId: z.string().uuid(),
      accountsTo: z.string().uuid().nullable().optional().describe(ACCOUNTS_TO_DESCRIPTION),
    }),
    handler: async (params: unknown, ctx: any) => {
      const { userId, accountsTo } = params as { userId: string; accountsTo?: string | null }
      return deactivateWithCompanies({
        orgId: ctx.orgId,
        actorId: ctx.userId,
        actorScopes: Array.isArray(ctx.scopes) ? (ctx.scopes as string[]) : [],
        userId,
        ...(accountsTo !== undefined ? { accountsTo } : {}),
      })
    },
  })

  registerApprovalSummarizer(orgId, "kernel", "deactivateUser", summarizeDeactivateUser)

  const existing = manifestRegistry.get([orgId, "kernel"])
  manifestRegistry.set([orgId, "kernel"], {
    ...(existing ?? { name: "kernel", uiBundleUrl: null }),
    name: "kernel",
    bulk: { ...(existing?.bulk ?? {}), ...KERNEL_BULK },
    uiBundleUrl: existing?.uiBundleUrl ?? null,
  })

  registerBulkAgentTools({
    orgId,
    appName: "kernel",
    bulk: KERNEL_BULK,
    tools: KERNEL_BULK_TOOLS,
    vouched: true,
  })
}
