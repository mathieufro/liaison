// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Connection lifecycle. Subscribed via `events.subscribes` to the kernel
// `connected_account:create`/`disconnect` events.
//
// On connect: validate the v3 credentials with a token exchange, read the
// kernel-minted webhook secret is set (`ctx.config.has("boxtalWebhookSecret")` —
// Task K-WEBHOOK-SECRET), and register TWO v3 subscriptions (TRACKING_CHANGED,
// DOCUMENT_CREATED) each carrying that secret (written into the request by the
// host, `configSecrets`: the bundle never reads it) and a callback URL of the form
// `${kernelPublicBaseUrl}/webhooks/{orgId}/boxtal/{endpoint}` (no /api prefix).
// Persist the returned subscription ids + a `webhook_status` flag.
//
// Degrade cleanly (status active connection, `webhook_status:"degraded"`, no
// subscription POST) when the public base URL or webhook secret is absent.
//
// On disconnect: DELETE each persisted subscription and clear the rows + flag.
//
// The Boxtal bodies live in the Boxtal backend (`backends/boxtal/webhooks.ts`); this module keeps
// the event entry points the manifest names and the `appName` check, and delegates.
//
// The `dhl_express` connection (A9, C9) has no webhooks: connecting checks the key, secret and
// account with one rates call from the sender address (deferred, connection kept, while no
// sender is set); disconnecting calls nothing upstream (DHL rows stop polling, rows are kept).

import { ToolError } from "@liaison/app-sdk"
import { assembleAddress } from "./address"
import { boxtalBackend } from "./backends/boxtal/index"
import { dhlBackend, dhlProbeQuote, readDhlConnection } from "./backends/dhl/index"
import { readQuotaUsage } from "./backends/dhl/quota-meter"
import { readDhlQuotaPerDay } from "./backends/dhl/settings"
import type {
  CarrierAddress,
  CarrierAdminCtx,
  QuoteRequest,
  WebhookRepairResult,
} from "./backends/types"
import { isReconcilable, type ReconcileRow } from "./reconcile-tracking"
import { loadBackendsEnabled, settingsSenderAddressGet } from "./settings"

interface ConnectionEventData {
  id: string
  appName: string
  orgId?: string
  connectionName: string
  identifier: string
  kernelPublicBaseUrl?: string
}

interface ConnectionEvent {
  app: "kernel"
  entity: "connected_account"
  action: "create" | "disconnect"
  orgId: string
  data: ConnectionEventData | { id: string; appName: string; connectionName?: string }
}

type ConnectionCtx = CarrierAdminCtx

/** Which of the app's connections the event is about (an event without one is Boxtal's). */
function connectionNameOf(event: ConnectionEvent): string {
  const name = event.data && "connectionName" in event.data ? event.data.connectionName : undefined
  return typeof name === "string" && name !== "" ? name : "boxtal"
}

async function connectDhl(ctx: ConnectionCtx): Promise<void> {
  const { sender, missing } = await settingsSenderAddressGet(ctx)
  const validate = dhlBackend.validateConnection
  if (!validate) return
  const from = sender && missing.length === 0 ? assembleAddress(sender) : null
  const valid = await validate(ctx, { sender: from })
  // The kernel keeps a connection whose handler threw not active.
  if (!valid.ok) throw new ToolError(valid.error.message, { code: valid.error.code })
  // With a ship-from address the key was checked before it was stored (checkBeforeStore) and
  // again here; without one it is stored unchecked (B2 L3: the card reads this, never today's
  // address).
  await recordDhlChecked(ctx, from ? new Date().toISOString() : null)
}

export async function onConnectionEstablished(
  event: ConnectionEvent,
  ctx: ConnectionCtx,
): Promise<void> {
  if (event.data?.appName !== "boxtal") return
  if (connectionNameOf(event) === "dhl_express") return connectDhl(ctx)
  const data = event.data as ConnectionEventData

  // 1. Validate the credentials (a v3 token exchange); a refusal fails the connection.
  const valid = await boxtalBackend.validateConnection(ctx)
  if (!valid.ok) throw new Error(valid.error.message)

  // 2-3. Register the two v3 subscriptions (degrades without a base URL or webhook secret).
  await boxtalBackend.webhooks.register(ctx, {
    orgId: data.orgId ?? event.orgId ?? ctx.orgId,
    baseUrl: data.kernelPublicBaseUrl,
  })
}

export async function onConnectionDisconnected(
  event: ConnectionEvent,
  ctx: ConnectionCtx,
): Promise<void> {
  if (event.data?.appName !== "boxtal") return
  if (connectionNameOf(event) === "dhl_express") return
  await boxtalBackend.webhooks.unregister(ctx)
}

/**
 * webhooks_repair — re-point the Boxtal v3 subscriptions at the CURRENT
 * kernel-minted webhook secret. Fixes the "Invalid signature" 401 class where
 * Boxtal still signs with the secret of an older install/registration (every
 * delivery rejected, so tracking_status and documents stop syncing). Reuses
 * each stored subscription row's callback_url so no kernel base URL plumbing
 * is needed; rows only exist after a successful initial registration (if none
 * exist, reconnecting the app is the repair path).
 */
export async function webhooksRepair(ctx: ConnectionCtx): Promise<WebhookRepairResult> {
  return boxtalBackend.webhooks.repair(ctx)
}

// ── DHL Express: the check before storage and the settings card (HB-P4-6, A60, T6) ──────────

/** The DHL connection's fields as the connect form names them. */
const FIELD_MESSAGES = {
  environment: "Environment: type test or production",
  accountNumber: "DHL account number: 1 to 12 digits",
} as const

const UNAVAILABLE = "DHL Express did not answer the check; nothing was saved. Try again later."

/** DHL said this key's daily allowance is used (its own 429): it resets at 00:00 UTC. */
const ALLOWANCE_USED =
  "DHL says this key's daily API allowance is used; nothing was saved. Try again after 00:00 UTC."

/** app_config key: when the stored DHL key was last checked against DHL (B2 L3). A stored fact,
 *  written by the connect event right after the check; null when the key was stored unchecked. */
export const DHL_CHECKED_AT_KEY = "dhl_connection_checked_at"

async function recordDhlChecked(ctx: ConnectionCtx, at: string | null): Promise<void> {
  const rows = (await ctx.db.findMany("app_config", {
    where: { key: DHL_CHECKED_AT_KEY },
    limit: 1,
  })) as Array<{ id: string }>
  const row = rows[0]
  if (row) await ctx.db.update("app_config", String(row.id), { value: at })
  else await ctx.db.insert("app_config", { key: DHL_CHECKED_AT_KEY, value: at })
}

async function loadDhlCheckedAt(ctx: ConnectionCtx): Promise<string | null> {
  const rows = (await ctx.db.findMany("app_config", {
    where: { key: DHL_CHECKED_AT_KEY },
    limit: 1,
  })) as Array<{ value?: unknown }>
  const v = rows[0]?.value
  return typeof v === "string" && v !== "" ? v : null
}

/** A 1 kg probe on a lane (the sender's own country, else an export lane). */
function probeLane(sender: CarrierAddress, exportLane: boolean): QuoteRequest {
  const loc = sender.location
  const from = {
    country: loc.countryIsoCode,
    postalCode: loc.postalCode,
    city: loc.city,
    type: "entreprise",
    ...(loc.state ? { state: loc.state } : {}),
  }
  const to = !exportLane
    ? from
    : loc.countryIsoCode === "US"
      ? { country: "GB", postalCode: "EC1A 1BB", city: "London", type: "entreprise" }
      : { country: "US", postalCode: "10001", city: "New York", type: "entreprise", state: "NY" }
  return {
    from,
    to,
    parcels: [{ weight: 1, length: 10, width: 10, height: 10 }],
    customs_declarable: exportLane,
  }
}

export interface DhlConnectionCheckResult {
  /** The key was checked against DHL (false: stored unchecked, no ship-from address yet). */
  checked: boolean
  reason?: "sender_address_missing"
}

/**
 * The check the kernel runs on a CANDIDATE DHL key before it stores it (`checkBeforeStore`):
 * `connections` reads the candidate's fields and the fetch carries its key. A refusal is a 4xx
 * ToolError, so the kernel keeps the old key: a malformed field (no DHL call), refused
 * credentials or account, or DHL not answering (`connection_check_unavailable`: a 5xx would
 * surface as a generic server error). Without a ship-from address the key is accepted
 * unchecked, as the connect event always did (no new friction); the card says so.
 */
export async function dhlConnectionCheck(ctx: CarrierAdminCtx): Promise<DhlConnectionCheckResult> {
  const conn = await readDhlConnection(ctx.connections)
  if (!conn.ok) {
    const field = /environment/i.test(conn.error.message)
      ? "environment"
      : /account number/i.test(conn.error.message)
        ? "accountNumber"
        : null
    throw new ToolError(field ? FIELD_MESSAGES[field] : conn.error.message, {
      code: "dhl_field_invalid",
      retryable: false,
    })
  }
  const { sender, missing } = await settingsSenderAddressGet(ctx)
  if (!sender || missing.length > 0) return { checked: false, reason: "sender_address_missing" }
  const from = assembleAddress(sender)
  for (const exportLane of [false, true]) {
    try {
      const offers = await dhlProbeQuote(ctx, probeLane(from, exportLane))
      if (offers.length > 0) return { checked: true }
    } catch (err) {
      const c = dhlBackend.classifyError(err, "quote")
      if (c?.kind === "auth") {
        throw new ToolError("DHL refused these credentials. Check the API key and secret.", {
          code: "carrier_auth",
          retryable: false,
        })
      }
      if (c?.kind === "account") {
        throw new ToolError("DHL refused this account number.", {
          code: "carrier_account_invalid",
          retryable: false,
        })
      }
      // No account price on this lane: an export-only account is asked once more.
      if (c?.code === "carrier_no_account_price") continue
      if (c?.kind === "quota") {
        throw new ToolError(ALLOWANCE_USED, {
          code: "connection_check_unavailable",
          retryable: true,
        })
      }
      if (c?.kind === "upstream" || !c) {
        throw new ToolError(UNAVAILABLE, { code: "connection_check_unavailable", retryable: true })
      }
      // A refusal about the lane itself (an address DHL cannot price) says nothing against the
      // key: accepted.
      return { checked: true }
    }
  }
  throw new ToolError("DHL refused this account number: it has no DHL Express price.", {
    code: "carrier_account_invalid",
    retryable: false,
  })
}

interface DescribedAccount {
  status?: unknown
  statusMessage?: unknown
  updatedAt?: unknown
  ownerType?: unknown
}

/** The kernel's account rows of a connection (`connections.describe`), [] when unavailable. */
async function describeConnection(connections: unknown, name: string): Promise<DescribedAccount[]> {
  let raw: unknown = null
  if (typeof connections === "object" && connections !== null) {
    const flat: { describe?: unknown } = connections
    if (typeof flat.describe === "function") {
      raw = await flat.describe(name)
    } else {
      const entry: unknown = Reflect.get(connections, name)
      if (typeof entry === "object" && entry !== null) {
        const fn: unknown = Reflect.get(entry, "describe")
        if (typeof fn === "function") raw = await fn.call(entry)
      }
    }
  }
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(raw)) return []
  return raw.filter((r): r is DescribedAccount => typeof r === "object" && r !== null)
}

export interface DhlConnectionStatus {
  environment: "test" | "production"
  /** "ending 6789" (see accountHint): never the whole number. */
  account_hint: string
  /** The kernel's state of the stored key: error carries the reason (connect event, a quote). */
  state: "active" | "error"
  state_message: string | null
  /** The key was checked when it was saved (a ship-from address was set). */
  checked: boolean
  /** When the key was saved (and checked, when `checked`). */
  last_checked_at: string | null
  quota: { used: number; per_day: number; exhausted_until: string | null; rates_paused: boolean }
  enabled_for_quotes: boolean
  /** The Boxtal connection is ready too (the "Enabled for quotes" switch shows only then). */
  boxtal_connected: boolean
  /** DHL shipments still tracked (not delivered, returned, lost or voided). */
  live_shipments: number
  warnings: string[]
}

function textOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null
}

/** The fields `isReconcilable` reads off a stored shipment row, or null for a non-row. */
function reconcileRowOf(raw: unknown): ReconcileRow | null {
  if (typeof raw !== "object" || raw === null) return null
  const id: unknown = Reflect.get(raw, "id")
  if (typeof id !== "string" && typeof id !== "number") return null
  const field = (k: string) => textOrNull(Reflect.get(raw, k))
  return {
    id,
    boxtal_order_id: field("boxtal_order_id"),
    carrier_order_id: field("carrier_order_id"),
    carrier_backend: field("carrier_backend"),
    order_status: field("order_status"),
    tracking_status: field("tracking_status"),
  }
}

/** "ending 6789" for an account of 7 digits or more, the last two for 5 or 6, nothing for 4 or
 *  fewer (B2 L2: four digits shown would be the whole number). */
export function accountHint(digits: string): string {
  if (digits.length > 6) return `ending ${digits.slice(-4)}`
  if (digits.length > 4) return `ending ${digits.slice(-2)}`
  return "hidden"
}

function hhmmUtc(iso: string): string {
  return iso.slice(11, 16)
}

/**
 * The DHL card's data (`connections` block status tool): no DHL call. Not connected ->
 * `dhl_not_connected`. Never returns the account number, only its last four digits.
 */
export async function dhlConnectionStatus(
  ctx: CarrierAdminCtx,
  nowMs: number = Date.now(),
): Promise<DhlConnectionStatus> {
  const conn = await readDhlConnection(ctx.connections)
  if (!conn.ok) {
    throw new ToolError("DHL Express is not connected.", {
      code: "dhl_not_connected",
      retryable: false,
    })
  }
  const [described, checkedAt, perDay, enabled, boxtalReady, rows] = await Promise.all([
    describeConnection(ctx.connections, "dhl_express"),
    loadDhlCheckedAt(ctx),
    readDhlQuotaPerDay(ctx),
    loadBackendsEnabled(ctx),
    boxtalBackend.ready(ctx),
    ctx.db.findMany("shipment", { where: { carrier_backend: "dhl_express" }, limit: 1000 }),
  ])
  const none: DescribedAccount = {}
  const account = described.find((a) => a.ownerType === "org") ?? described[0] ?? none
  const quota = await readQuotaUsage(ctx, "dhl_express", perDay, nowMs)
  const checked = checkedAt !== null
  const live = rows.filter((r) => {
    const row = reconcileRowOf(r)
    return row !== null && isReconcilable(row)
  }).length
  const warnings: string[] = []
  if (!checked) {
    warnings.push("Account not checked yet: set the ship-from address; the first quote checks it")
  }
  if (conn.value.environment === "test") {
    warnings.push("Test environment: shipments are not tracked there")
  }
  if (quota.rates_paused && quota.exhausted_until) {
    warnings.push(
      `DHL rates paused until ${hhmmUtc(quota.exhausted_until)} UTC (daily allowance used)`,
    )
  }
  const digits = conn.value.accountNumber
  return {
    environment: conn.value.environment,
    account_hint: accountHint(digits),
    state: account.status === "error" ? "error" : "active",
    state_message: typeof account.statusMessage === "string" ? account.statusMessage : null,
    checked,
    last_checked_at:
      checkedAt ?? (typeof account.updatedAt === "string" ? account.updatedAt : null),
    quota,
    enabled_for_quotes: enabled == null || enabled.includes("dhl_express"),
    boxtal_connected: boxtalReady.ok,
    live_shipments: live,
    warnings,
  }
}
