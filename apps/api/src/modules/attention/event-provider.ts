// SPDX-License-Identifier: FSL-1.1-ALv2
import type { AttentionItem, AttentionKind } from "@liaison/shared"
import { sql } from "drizzle-orm"
import type { RlsClient } from "~/db"
import { schemaRef } from "~/db/schema-ref"
import { FEED_STATUS_SQL, readCurrentScopes } from "~/modules/approvals/attention"
import { readRequestsNow } from "~/modules/approvals/attention-rows"
import { manifestAttentionRegistry } from "~/modules/apps/app-registries"
import {
  externalOnlyDetail,
  getDetailExternalLink,
  resolveConnectionTemplateVars,
} from "~/modules/apps/detail-external-link"
import { hasScope } from "~/modules/permissions/permissions"
import { resolveReferenceMetadataFromManifests } from "~/modules/threads/reference-display"

const K = sql.raw(schemaRef("kernel"))

const PROVIDER_ITEM_CAP = 200

/**
 * Kernel rows that only tell (a decision's outcome, an agent's note): nothing on them waits for
 * the reader, so one left unread stops being served after this many days instead of sitting on
 * Home for good. A reminder of a request still waiting is not one of them (it follows its
 * request).
 */
export const INFORMATIONAL_ROW_MAX_AGE_DAYS = 14
const INFORMATIONAL_KINDS = ["approval_decision", "agent_notification"] as const

/**
 * The scope an app's row of `kind` is for, when every translation of the app that makes that kind
 * sends it to the holders of one scope; null otherwise (named people, mixed recipients).
 */
function recipientScopeOf(orgId: string, app: string, kind: string): string | null {
  if (app === "kernel") return null
  const set = manifestAttentionRegistry.get([orgId, app])
  if (!Array.isArray(set)) return null
  const scopes = new Set<string>()
  for (const t of set) {
    if (t.kind !== kind) continue
    if (t.recipients.kind !== "scope_holders") return null
    scopes.add(t.recipients.scope)
  }
  return scopes.size === 1 ? ([...scopes][0] as string) : null
}
const UUID_SQL = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"

/** The request a stored row names: a reminder's, or the decided one. */
function namedRequest(r: EventRow): { id: string; reminder: boolean } | null {
  if (r.app !== "kernel") return null
  if (r.kind === "agent_notification") {
    const id = (r.metadata?.routedReminder as { approvalId?: unknown } | undefined)?.approvalId
    return typeof id === "string" ? { id, reminder: true } : null
  }
  return r.kind === "approval_decision" && r.entity_type === "approval_request"
    ? { id: r.entity_id, reminder: false }
    : null
}

interface EventRow {
  id: string
  app: string
  entity_type: string
  entity_id: string
  kind: string
  urgency: number
  summary: string
  occurred_at: string | Date
  metadata: Record<string, unknown> | null
}

/**
 * Aggregator-facing provider that surfaces persisted, unread, non-email-only
 * attention rows for the current user. A row set aside ("Not now") stays out
 * until its `set_aside_until` passes. Registered into
 * `attentionItemsRegistry` at `["*", "kernel"]` by the bootstrap step.
 */
export async function getEventAttentionItems(
  tx: RlsClient,
  orgId: string,
  userId: string,
): Promise<AttentionItem[]> {
  const unread = sql`
    ae.org_id = ${orgId}
      AND ae.user_id = ${userId}
      AND ae.read_at IS NULL
      AND ae.email_only = false
      AND (ae.set_aside_until IS NULL OR ae.set_aside_until <= now())`
  // Informational kernel rows age out (INFORMATIONAL_ROW_MAX_AGE_DAYS); reminders are kept apart.
  const agedOut = sql`(ae.app = 'kernel'
      AND ae.kind IN (${sql.join(
        INFORMATIONAL_KINDS.map((k) => sql`${k}`),
        sql`, `,
      )})
      AND ae.occurred_at < now() - make_interval(days => ${INFORMATIONAL_ROW_MAX_AGE_DAYS}))`
  const columns = sql`ae.id, ae.app, ae.entity_type, ae.entity_id, ae.kind, ae.urgency, ae.summary,
           ae.occurred_at, ae.metadata`
  const order = sql`ae.urgency DESC, ae.occurred_at ASC`
  const reminder = sql`(ae.app = 'kernel' AND ae.kind = 'agent_notification'
      AND COALESCE(jsonb_typeof(ae.metadata->'routedReminder'->'approvalId') = 'string', false))`
  // A reminder counts against the cap only while it is worth a row: those of requests that ended,
  // or that are no longer this person's, are left out before it, or enough of them hide live rows.
  // No cap of their own: at most one per request still waiting.
  const unreadRows = (await tx.execute(sql`
    (SELECT ${columns}
       FROM ${K}.attention_events ae
      WHERE ${unread} AND NOT ${reminder} AND NOT ${agedOut}
      ORDER BY ${order}
      LIMIT ${PROVIDER_ITEM_CAP})
    UNION ALL
    (SELECT ${columns}
       FROM ${K}.attention_events ae
       JOIN ${K}.approval_requests ar
         ON ar.id = CASE WHEN ae.metadata->'routedReminder'->>'approvalId' ~* ${UUID_SQL}
                         THEN (ae.metadata->'routedReminder'->>'approvalId')::uuid END
        AND ar.org_id = ae.org_id
      WHERE ${unread} AND ${reminder} AND ${FEED_STATUS_SQL})`)) as unknown as EventRow[]

  // A row about a request follows the request: a reminder only while this reader can decide it,
  // a decision with the name of what was decided (approvals/attention-rows.ts).
  const requests = await readRequestsNow(
    tx,
    orgId,
    userId,
    unreadRows.flatMap((r) => namedRequest(r)?.id ?? []),
  )
  // A row sent to the holders of a scope stays the reader's only while they hold it: a role
  // changed since, or the app sending that kind to another scope now, takes it off their Home.
  const scopeOf = new Map(
    unreadRows.map((r) => [r.id, recipientScopeOf(orgId, r.app, r.kind)] as const),
  )
  const scopes = [...scopeOf.values()].some((s) => s !== null) ? await readCurrentScopes(tx) : []
  const stillTheirs = (r: EventRow): boolean => {
    const scope = scopeOf.get(r.id) ?? null
    return scope === null || hasScope(scope, scopes)
  }
  const isLive = (r: EventRow): boolean => {
    const named = namedRequest(r)
    if (named?.reminder) return requests.get(named.id)?.theirs === true
    return stillTheirs(r)
  }
  const rows = unreadRows
    .filter(isLive)
    .sort(
      (a, b) =>
        Number(b.urgency) - Number(a.urgency) ||
        new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime(),
    )
    .slice(0, PROVIDER_ITEM_CAP)

  // Connection template vars (e.g. the Shopify shop subdomain) are resolved once
  // per app across the batch — a single small query even when many rows share an
  // app. `null` is cached too, so a disconnected app isn't re-queried per row.
  const connVarsCache = new Map<string, Record<string, string> | null>()
  const connVarsFor = async (app: string): Promise<Record<string, string> | null> => {
    if (connVarsCache.has(app)) return connVarsCache.get(app) ?? null
    const resolved = await resolveConnectionTemplateVars(tx, orgId, app)
    connVarsCache.set(app, resolved)
    return resolved
  }

  const items: AttentionItem[] = []
  for (const r of rows) {
    const named = namedRequest(r)
    const request = named ? requests.get(named.id) : undefined
    if (named?.reminder && request) {
      // The app it is about: a person that app was taken from sees neither card nor reminder.
      r.metadata = { ...(r.metadata ?? {}), toolName: request.toolName }
    } else if (named && request) {
      // What it was about: its title, and for one that expired undone, who and how much (its
      // card's lines), so the line can be acted on without opening it (approvals/attention-rows.ts).
      r.metadata = {
        ...(r.metadata ?? {}),
        ...(request.title ? { decisionTitle: request.title } : {}),
        ...(request.leftUndone ? { leftUndone: true } : {}),
        ...(request.leftUndone && request.lines.length > 0 ? { summaryLines: request.lines } : {}),
      }
    }
    const meta = resolveReferenceMetadataFromManifests(r.app, r.entity_type, orgId)
    const tabType = meta?.tabType ?? `${r.app}:${r.entity_type}`
    const occurredIso =
      r.occurred_at instanceof Date
        ? r.occurred_at.toISOString()
        : new Date(r.occurred_at).toISOString()
    // A `metadata.link` overrides the default deep-link. Generic — works for any
    // kind whose entity_id is not itself navigable (e.g. agent_notification). A
    // link may target an in-app tab (`tabType` + `entityId`) or an external URL
    // (`url`), the latter for entities with no in-app view (e.g. a Shopify order).
    const link = r.metadata?.link as
      | { tabType?: unknown; entityId?: unknown; url?: unknown; label?: unknown }
      | undefined

    let action: AttentionItem["action"]
    if (
      link &&
      typeof link === "object" &&
      typeof link.tabType === "string" &&
      typeof link.entityId === "string"
    ) {
      action = { type: "open_entity", tabType: link.tabType, entityId: link.entityId }
    } else if (link && typeof link === "object" && isHttpUrl(link.url)) {
      action = {
        type: "open_url",
        url: link.url,
        ...(typeof link.label === "string" ? { label: link.label } : {}),
      }
    } else {
      // No explicit link override. If the entity declares an external-only detail
      // view (externalLink, no in-app component), resolve the deep link now so the
      // client can open it directly — the in-app tab type no longer exists.
      const ext = externalOnlyDetail(orgId, r.app, r.entity_type)
        ? await (async () => {
            const vars = await connVarsFor(r.app)
            return vars
              ? getDetailExternalLink(orgId, r.app, r.entity_type, r.entity_id, vars)
              : null
          })()
        : null
      action = ext
        ? { type: "open_url", url: ext.url, label: ext.label }
        : { type: "open_entity", tabType, entityId: r.entity_id }
    }

    const item: AttentionItem = {
      id: r.id,
      app: r.app,
      entity: r.entity_type,
      entityId: r.entity_id,
      kind: r.kind as AttentionKind,
      summary: r.summary,
      urgency: Number(r.urgency),
      occurredAt: occurredIso,
      action,
      persisted: true,
      ...(r.metadata ? { metadata: r.metadata } : {}),
    }
    items.push(item)
  }
  return items
}

/** Only an absolute http(s) URL may become an open_url action: a link stored in
 *  metadata (agent-written) must never hand the client javascript:, data: or file:. */
function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false
  try {
    const { protocol } = new URL(value)
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}
