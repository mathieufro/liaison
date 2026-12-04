// SPDX-License-Identifier: FSL-1.1-ALv2

import type { BridgeContext } from "~/modules/apps/sandbox/bridge/context"

/** Most record ids one `approvals_latestFor` call takes (a sandbox read page). */
const LATEST_FOR_MAX_IDS = 1000

/** Approval execution recording and handler-requested approvals. */
export function createApprovalsMethods(ctx: BridgeContext): Record<string, any> {
  const {
    appName,
    approvalContext,
    bridgeActingAgentId,
    bridgeOptions,
    bridgeSpawnParentFrame,
    bridgeTurnTaintScopes,
    bridgePersonClient,
    orgId,
    userId,
    callerScopes,
  } = ctx
  return {
    // The turn this handler runs in: which agent acts (null: no agent, a job or a webhook) and
    // whether a person is behind it (false for a routine tick, a background or coordinated turn,
    // a job). Read-only, from the frame captured when the bridge was built. `ctx.turn.get()`.
    // `viaMcp`: the call came over MCP, from a person's own coding agent: an agent, not the
    // person, so what it writes is agent text.
    // `origin`: where the call came from. "human-ui" only for a person's own click in the
    // interface reaching this tool directly (the REST tool route; `personScopes` is set for that
    // call alone, never across an app hop); "app" for a call another app made on such a click;
    // "approval" for an approved card (an agent's words, whoever approved them); else the
    // dispatch's own ("in-app-agent", "mcp", "dashboard", "system" for a job or a webhook).
    turn_get: async (): Promise<string> =>
      JSON.stringify({
        agentId: bridgeActingAgentId,
        hasPerson: bridgeSpawnParentFrame?.hasPerson === true,
        ...(bridgeOptions?.origin === "mcp" ? { viaMcp: true } : {}),
        origin: approvalContext
          ? "approval"
          : bridgeOptions?.origin === "human-ui"
            ? bridgeOptions.personScopes
              ? "human-ui"
              : "app"
            : (bridgeOptions?.origin ?? "system"),
      }),

    // An app refreshes the payload of one of ITS OWN approvals still awaiting a decision, after
    // the records it describes changed (a month-end card whose drafts were edited). Not a tool:
    // agents cannot reach it. `fields` maps payload paths to new values. The row lock, schema
    // validation, sign-off reset, taint narrowing and the thread note (`note`, or a default naming
    // the app and the fields) apply as to any edit (approvals/edit.ts, `appRestage`).
    // Returns `{ok:true, approval_id, payload_hash, changed}` or `{ok:false, code, message}` with
    // code `not_pending` (decided, expired or withdrawn: stage a new approval), `forbidden`
    // (another app's approval), `not_found` or `invalid_edit`.
    approvals_restagePayload: async (
      approvalRequestId: string,
      fieldsJson: string,
      note?: string,
    ): Promise<string> => {
      const id = String(approvalRequestId ?? "")
      const refuse = (code: string, message: string) => JSON.stringify({ ok: false, code, message })
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
        return refuse("not_found", `No approval ${id} in this organization. Nothing was changed.`)
      let fields: unknown
      try {
        fields = typeof fieldsJson === "string" ? JSON.parse(fieldsJson) : fieldsJson
      } catch {
        fields = null
      }
      if (!fields || typeof fields !== "object" || Array.isArray(fields))
        return refuse("invalid_edit", "fields must be an object of payload paths to new values.")
      // A turn whose taint cannot be known never widens an approval's readers.
      if (bridgeTurnTaintScopes === null)
        return refuse(
          "forbidden",
          `What this turn read is not known, so approval ${id} was not changed.`,
        )
      const { updatePayload, UpdatePayloadError } = await import("~/modules/approvals/edit")
      try {
        const result = await updatePayload({
          orgId,
          requestId: id,
          fields: fields as Record<string, unknown>,
          actor: {
            actorType: "user",
            userId,
            orgId,
            scopes: callerScopes ?? [],
            dimensionGrants: {},
          },
          actingAgentId: bridgeActingAgentId,
          turnTaintScopes: bridgeTurnTaintScopes,
          appRestage: {
            appName,
            ...(typeof note === "string" && note.trim() !== "" ? { note } : {}),
          },
        })
        return JSON.stringify({
          ok: true,
          approval_id: result.id,
          payload_hash: result.payloadHash,
          changed: result.lastEdit !== null,
        })
      } catch (err) {
        if (!(err instanceof UpdatePayloadError)) throw err
        if (err.code === "stale_status") {
          const status = (err.details as { currentStatus?: string } | undefined)?.currentStatus
          return refuse(
            "not_pending",
            `Approval ${id} is no longer waiting for a decision${status ? ` (${status})` : ""}, so its payload was not changed. Stage a new approval for the change.`,
          )
        }
        return refuse(err.code, err.message)
      }
    },

    // Where one of THIS app's own approval requests stands (a job releasing work whose approval
    // was declined or expired): `{status, expired}` (`expired`: pending or deferred past its deadline,
    // before the sweep reaches it), or `{status:null}` for an id that is not an
    // approval of this app in this org. Status only: never the payload or who decided.
    approvals_statusOf: async (approvalRequestId: string): Promise<string> => {
      const id = String(approvalRequestId ?? "")
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
        return JSON.stringify({ status: null })
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { extractRows } = await import("~/db")
      const { sql: drizzleSql } = await import("drizzle-orm")
      const { schemaRef } = await import("~/db/schema-ref")
      const KS = drizzleSql.raw(schemaRef("kernel"))
      const rows = await withPrivilegedDb(orgId, "approval-status-of", async (tx) =>
        extractRows<{ status: string; expired: boolean }>(
          await tx.execute(drizzleSql`
            SELECT status, (status IN ('pending', 'deferred') AND expires_at IS NOT NULL AND expires_at < now()) AS expired
            FROM ${KS}.approval_requests
            WHERE id = ${id} AND org_id = ${orgId} AND starts_with(tool_name, ${`${appName}:`})
            LIMIT 1`),
        ),
      )
      const r = rows[0]
      return JSON.stringify(
        r ? { status: r.status, expired: r.expired === true } : { status: null },
      )
    },

    // An app withdraws one of ITS OWN approvals still awaiting a decision, once the records it
    // would act on made it pointless (a draft already issued by another path). Not a tool: agents
    // cannot reach it. Only a `pending` request of this app's tools in this org moves, to
    // `cancelled` with `reason`; one being approved, decided or another app's is left alone.
    // Returns `{ok:true, approval_id}` or `{ok:false, code}` with code `not_pending` (not waiting,
    // or not this app's) or `not_found`.
    approvals_withdraw: async (approvalRequestId: string, reason?: string): Promise<string> => {
      const id = String(approvalRequestId ?? "")
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
        return JSON.stringify({ ok: false, code: "not_found" })
      const why =
        typeof reason === "string" && reason.trim() !== ""
          ? reason.trim().slice(0, 1000)
          : `Cancelled: ${appName} no longer needs this decision`
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { extractRows } = await import("~/db")
      const { sql: drizzleSql } = await import("drizzle-orm")
      const { schemaRef } = await import("~/db/schema-ref")
      const { cancelDeferredBundleSiblings, loadApprovalSummary } = await import(
        "~/modules/approvals/event-data"
      )
      const KS = drizzleSql.raw(schemaRef("kernel"))
      const cancelled = await withPrivilegedDb(orgId, "approval-app-withdraw", async (tx) => {
        const rows = extractRows<{ id: string }>(
          await tx.execute(drizzleSql`
            UPDATE ${KS}.approval_requests
               SET status = 'cancelled', decided_at = now(), reason = ${why}
             WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid AND status = 'pending'
               AND starts_with(tool_name, ${`${appName}:`})
            RETURNING id::text AS id`),
        )
        if (rows.length === 0) return false
        await cancelDeferredBundleSiblings(tx, id)
        await tx.queueEvent({
          app: "kernel",
          entity: "approval_request",
          action: "update",
          entityId: id,
          orgId,
          actorId: userId ?? null,
          actorType: "system",
          data: await loadApprovalSummary(tx, orgId, id),
        })
        return true
      })
      if (!cancelled) return JSON.stringify({ ok: false, code: "not_pending" })
      const { continueRoutinesAfterWithdrawal } = await import(
        "~/modules/approvals/withdraw-on-events"
      )
      await continueRoutinesAfterWithdrawal(orgId, [id])
      return JSON.stringify({ ok: true, approval_id: id })
    },

    // The approvals still awaiting a decision on this app's own tools whose payload carries
    // `payloadKey` (e.g. "finding_id"), newest first, optionally narrowed to some of this app's tool
    // names. An app derives "awaiting approval" for its own rows at read time from this, so a parked
    // call (the kernel gate parks an agent's call before the handler runs) shows on the row it
    // targets, and the row falls back to its stored state once the request is denied, expires or is
    // cancelled, with nothing written that can go stale. Org-pinned and limited to this app's tools
    // like `approvals_statusOf`; it returns the app's own staged payloads and never who decided.
    // Returns `[{id, tool_name, target_id, payload, created_at}]`.
    approvals_pendingFor: async (payloadKey: string, toolNamesJson?: string): Promise<string> => {
      const key = String(payloadKey ?? "")
      if (!/^[a-z_][a-z0-9_]{0,63}$/i.test(key)) return "[]"
      const prefix = `${appName}:`
      let toolNames: string[] | null = null
      if (toolNamesJson !== undefined && toolNamesJson !== null) {
        let parsed: unknown
        try {
          parsed = typeof toolNamesJson === "string" ? JSON.parse(toolNamesJson) : toolNamesJson
        } catch {
          return "[]"
        }
        toolNames = (Array.isArray(parsed) ? parsed : [parsed]).filter(
          (t): t is string => typeof t === "string" && t.startsWith(prefix),
        )
        if (toolNames.length === 0) return "[]"
      }
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { extractRows } = await import("~/db")
      const { sql: drizzleSql } = await import("drizzle-orm")
      const { schemaRef } = await import("~/db/schema-ref")
      const KS = drizzleSql.raw(schemaRef("kernel"))
      const toolFilter =
        toolNames === null
          ? drizzleSql``
          : drizzleSql`AND tool_name IN (${drizzleSql.join(
              toolNames.map((t) => drizzleSql`${t}`),
              drizzleSql`, `,
            )})`
      const rows = await withPrivilegedDb(orgId, "approval-pending-for", async (tx) =>
        extractRows<{
          id: string
          tool_name: string
          target_id: string
          payload: unknown
          created_at: string | Date
        }>(
          await tx.execute(drizzleSql`
            SELECT id, tool_name, current_payload->>${key} AS target_id, current_payload AS payload, created_at
            FROM ${KS}.approval_requests
            WHERE org_id = ${orgId}
              AND starts_with(tool_name, ${prefix})
              ${toolFilter}
              AND status IN ('pending', 'deferred')
              AND (expires_at IS NULL OR expires_at >= now())
              AND current_payload->>${key} IS NOT NULL
            ORDER BY created_at DESC
            LIMIT 500`),
        ),
      )
      return JSON.stringify(
        rows.map((r) => ({
          id: r.id,
          tool_name: r.tool_name,
          target_id: r.target_id,
          payload: r.payload,
          created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
        })),
      )
    },

    // The NEWEST request of this app's own tools for each of the records `targetIdsJson` lists
    // (at most LATEST_FOR_MAX_IDS; a job pages its records), matched on the payload's
    // `payloadKey`, whatever its status, so a job can tell a record whose approval ran out with no
    // decision (`expired`, offered again) from one a person turned down (`rejected`, left alone).
    // Org-pinned and limited to this app's tools like `approvals_pendingFor`; status only, never
    // who decided. A pending or deferred request past its deadline reads `expired`. Returns
    // `[{id, tool_name, target_id, status, created_at}]`, one row per listed record that has one.
    approvals_latestFor: async (
      payloadKey: string,
      targetIdsJson: string,
      toolNamesJson?: string,
    ): Promise<string> => {
      const key = String(payloadKey ?? "")
      if (!/^[a-z_][a-z0-9_]{0,63}$/i.test(key)) return "[]"
      let idsParsed: unknown
      try {
        idsParsed = typeof targetIdsJson === "string" ? JSON.parse(targetIdsJson) : targetIdsJson
      } catch {
        idsParsed = null
      }
      if (!Array.isArray(idsParsed)) {
        throw new Error("approvals.latestFor(key, ids, tools?): ids must be an array of record ids")
      }
      const targetIds = [
        ...new Set(idsParsed.filter((t): t is string => typeof t === "string" && t.length > 0)),
      ]
      if (targetIds.length > LATEST_FOR_MAX_IDS) {
        throw new Error(
          `approvals.latestFor: at most ${LATEST_FOR_MAX_IDS} ids a call (got ${targetIds.length}); page the records`,
        )
      }
      if (targetIds.length === 0) return "[]"
      const prefix = `${appName}:`
      let toolNames: string[] | null = null
      if (toolNamesJson !== undefined && toolNamesJson !== null) {
        let parsed: unknown
        try {
          parsed = typeof toolNamesJson === "string" ? JSON.parse(toolNamesJson) : toolNamesJson
        } catch {
          return "[]"
        }
        toolNames = (Array.isArray(parsed) ? parsed : [parsed]).filter(
          (t): t is string => typeof t === "string" && t.startsWith(prefix),
        )
        if (toolNames.length === 0) return "[]"
      }
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { extractRows } = await import("~/db")
      const { sql: drizzleSql } = await import("drizzle-orm")
      const { schemaRef } = await import("~/db/schema-ref")
      const KS = drizzleSql.raw(schemaRef("kernel"))
      const toolFilter =
        toolNames === null
          ? drizzleSql``
          : drizzleSql`AND tool_name IN (${drizzleSql.join(
              toolNames.map((t) => drizzleSql`${t}`),
              drizzleSql`, `,
            )})`
      const rows = await withPrivilegedDb(orgId, "approval-latest-for", async (tx) =>
        extractRows<{
          id: string
          tool_name: string
          target_id: string
          status: string
          created_at: string | Date
        }>(
          await tx.execute(drizzleSql`
            SELECT DISTINCT ON (r.target_id) r.id, r.tool_name, r.target_id, r.status, r.created_at
              FROM (
                SELECT id, tool_name, current_payload->>${key} AS target_id,
                       CASE WHEN status::text IN ('pending', 'deferred') AND expires_at IS NOT NULL
                                 AND expires_at < now() THEN 'expired' ELSE status::text END AS status,
                       created_at
                  FROM ${KS}.approval_requests
                 WHERE org_id = ${orgId}
                   AND starts_with(tool_name, ${prefix})
                   ${toolFilter}
                   AND current_payload->>${key} IN (${drizzleSql.join(
                     targetIds.map((t) => drizzleSql`${t}`),
                     drizzleSql`, `,
                   )})
              ) r
             ORDER BY r.target_id, r.created_at DESC`),
        ),
      )
      return JSON.stringify(
        rows.map((r) => ({
          id: r.id,
          tool_name: r.tool_name,
          target_id: r.target_id,
          status: r.status,
          created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
        })),
      )
    },

    // --- Approval bridge methods ---
    // These write to `kernel.approved_handler_executions`, the
    // approval-workflow's execution-tracking table. When the same handler
    // runs outside an approval (human direct call auto-execute past the
    // gate — see execute-tool.ts skipGateAsHumanApprover), there is no
    // approval row to attach to, so these become no-ops. The handler's
    // domain events + audit log still capture the action itself; only the
    // approval-lifecycle metadata is skipped.
    approval_recordStarted: async (toolName: string) => {
      if (!approvalContext) return
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { recordStarted } = await import("~/modules/approvals/handler-protocol")
      await withPrivilegedDb(orgId, "approval-record-started", (ptx) =>
        recordStarted(
          ptx,
          {
            orgId,
            approvalRequestId: approvalContext.approvalRequestId,
            approvalDeciderId: approvalContext.approvalDeciderId,
            toolName: approvalContext.toolName,
          },
          toolName,
        ),
      )
    },
    approval_recordSucceeded: async (toolName: string, externalRefJson?: string) => {
      if (!approvalContext) return
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { recordSucceeded } = await import("~/modules/approvals/handler-protocol")
      await withPrivilegedDb(orgId, "approval-record-succeeded", (ptx) =>
        recordSucceeded(
          ptx,
          {
            orgId,
            approvalRequestId: approvalContext.approvalRequestId,
            approvalDeciderId: approvalContext.approvalDeciderId,
            toolName: approvalContext.toolName,
          },
          toolName,
          externalRefJson ? JSON.parse(externalRefJson) : undefined,
        ),
      )
    },
    // The external effect LANDED: the provider call returned. Call it right after
    // that call and before any post-effect work, with what the provider created
    // (e.g. `{provider:"gmail",messageId,externalThreadId}`). If the handler is cut
    // off afterwards (the sandbox ceiling, a crash), the host promotes the row to
    // `succeeded` from this ref instead of parking the approval as unknown, and
    // never runs the provider call again. Call approval_recordStarted FIRST.
    approval_recordEffectLanded: async (toolName: string, externalRefJson: string) => {
      if (!approvalContext) return
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { recordEffectLanded } = await import("~/modules/approvals/handler-protocol")
      await withPrivilegedDb(orgId, "approval-record-effect-landed", (ptx) =>
        recordEffectLanded(
          ptx,
          {
            orgId,
            approvalRequestId: approvalContext.approvalRequestId,
            approvalDeciderId: approvalContext.approvalDeciderId,
            toolName: approvalContext.toolName,
          },
          toolName,
          JSON.parse(externalRefJson),
        ),
      )
    },
    // Async outputs: the side effect committed but its outputs materialize
    // later (e.g. a carrier label PDF). Records `awaiting_output` +
    // external_ref; the kernel's poll job (see the tool's `pollHandler`)
    // retrieves the outputs on the poll schedule and resumes the sequence
    // cascade. Call approval_recordStarted FIRST (this is an UPDATE).
    approval_recordAwaitingOutput: async (toolName: string, externalRefJson?: string) => {
      if (!approvalContext) return
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { recordAwaitingOutput } = await import("~/modules/approvals/handler-protocol")
      await withPrivilegedDb(orgId, "approval-record-awaiting", (ptx) =>
        recordAwaitingOutput(
          ptx,
          {
            orgId,
            approvalRequestId: approvalContext.approvalRequestId,
            approvalDeciderId: approvalContext.approvalDeciderId,
            toolName: approvalContext.toolName,
          },
          toolName,
          externalRefJson ? JSON.parse(externalRefJson) : undefined,
        ),
      )
    },
    approval_recordFailedNoEffect: async (toolName: string, errJson: string) => {
      if (!approvalContext) return
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { recordFailedNoEffect } = await import("~/modules/approvals/handler-protocol")
      await withPrivilegedDb(orgId, "approval-record-failed", (ptx) =>
        recordFailedNoEffect(
          ptx,
          {
            orgId,
            approvalRequestId: approvalContext.approvalRequestId,
            approvalDeciderId: approvalContext.approvalDeciderId,
            toolName: approvalContext.toolName,
          },
          toolName,
          JSON.parse(errJson),
        ),
      )
    },
    approval_recordAmbiguous: async (toolName: string, errJson: string) => {
      if (!approvalContext) return
      const { withPrivilegedDb } = await import("~/db/privileged")
      const { recordAmbiguous } = await import("~/modules/approvals/handler-protocol")
      await withPrivilegedDb(orgId, "approval-record-ambiguous", (ptx) =>
        recordAmbiguous(
          ptx,
          {
            orgId,
            approvalRequestId: approvalContext.approvalRequestId,
            approvalDeciderId: approvalContext.approvalDeciderId,
            toolName: approvalContext.toolName,
          },
          toolName,
          JSON.parse(errJson),
        ),
      )
    },

    // --- Handler-conditional gating (K6) ---
    // `ctx.requestApproval(input)` — a handler that decides mid-execution to park
    // for approval (e.g. an over-threshold invoice issuance, which can only be
    // evaluated after loading the per-issuer threshold) calls this to create a
    // pending approval. The post-approve re-entry re-invokes `input.tool_name`
    // with `input.current_payload` and `ctx.approval` populated. The arg arrives
    // JSON-stringified (SDK shape via `__wrap`); the return is JSON so `__wrap`
    // parses it back to `{ approval_id }`. Wiring is injected by
    // `executeToolHandler` (see `requestApprovalImpl`) to avoid a circular import.
    requestApproval: async (inputJson: string): Promise<string> => {
      const impl = bridgeOptions?.requestApprovalImpl
      if (!impl) {
        throw new Error("ctx.requestApproval is not available in this execution context")
      }
      const input = JSON.parse(inputJson) as {
        tool_name: string
        summary: string
        summary_detail?: {
          subtitle?: string
          lines?: string[]
          links?: Array<{ label: string; app: string; entityType: string; entityId: string }>
          latest_on?: string
        }
        current_payload: unknown
        editable_fields?: string[]
        auto_approvable?: boolean
        approve_scope?: string
        expiry_hours?: number
      }
      // FX13: the same captured value `ctx.executeTool` forwards below. A
      // handler that parks itself mid-run reaches the identical recording site
      // (`createApprovalRequest`) through this door, from the same frame-less
      // callback, so it must travel the same way.
      return JSON.stringify(
        await impl(
          input,
          // A person's own client's handler parks with no proposing taint (rule 14f).
          bridgePersonClient ? [] : bridgeTurnTaintScopes,
          bridgeActingAgentId,
          // The proposing run (depth, root), captured with the frame: an
          // approved re-entry nests what it spawns below it.
          bridgeSpawnParentFrame === null ? null : (bridgeSpawnParentFrame?.run ?? null),
        ),
      )
    },
  }
}
