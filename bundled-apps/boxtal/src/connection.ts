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
import { dhlBackend } from "./backends/dhl/index"
import type { CarrierAdminCtx, WebhookRepairResult } from "./backends/types"
import { settingsSenderAddressGet } from "./settings"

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
  const valid = await validate(ctx, {
    sender: sender && missing.length === 0 ? assembleAddress(sender) : null,
  })
  // The kernel keeps a connection whose handler threw not active.
  if (!valid.ok) throw new ToolError(valid.error.message, { code: valid.error.code })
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
