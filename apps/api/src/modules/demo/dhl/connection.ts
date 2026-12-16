// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Installing a demo org's DHL Express connection: the sentinel key and secret,
// the placeholder account number, on DHL's test environment, so the shipping
// app sees DHL Express as a ready seller and its traffic reaches the demo
// responder (responder.ts), which answers it in-process.
//
// Demo mode refuses credential posts on every visitor door, and that stays as
// it is: this function is not that path. It is called by the demo seeder and
// nothing else, takes no key from its caller, and writes only the constants in
// sentinel.ts. The responder answers the sentinel and refuses any other key, so
// nothing a demo org holds is ever put on the wire.
//
// The row is org-owned, written on the privileged handle as the connection
// service does for its org-owned callers.
import { and, eq } from "drizzle-orm"
import { withPrivilegedDb } from "~/db/privileged"
import { connectedAccounts } from "~/db/schema/kernel"
import { CryptoContext, encryptSecret } from "~/lib/crypto"
import { demoId } from "~/seed/context"
import { jsonCell, upsertAppRow } from "~/seed/factories/app-tables"
import {
  DEMO_DHL_ACCOUNT_NUMBER,
  DEMO_DHL_CONNECTION,
  DEMO_DHL_IDENTIFIER,
  DEMO_DHL_SENTINEL_KEY,
} from "./sentinel"

/** The shipping app (its id is still `boxtal`). */
const APP_NAME = "boxtal"

/**
 * The shipping app's record of when the stored DHL key was checked (its
 * connection.ts `DHL_CHECKED_AT_KEY`). A connect through the app checks the
 * key and writes it; this row is installed directly, and the demo responder
 * answers its key, so it is recorded as checked when it is installed. Without
 * it the DHL card asks a demo visitor to set a ship-from address the demo
 * company already has.
 */
/** The shipping app's own key (bundled-apps/shipping/src/connection.ts `DHL_CHECKED_AT_KEY`);
 *  dhl-demo.test.ts fails if the two drift apart. */
export const DEMO_DHL_CHECKED_AT_KEY = "dhl_connection_checked_at"

/** The four fields the shipping app reads (backends/dhl/client.ts `readDhlConnection`). */
export function demoDhlCredentials(): Record<string, string> {
  return {
    apiKey: DEMO_DHL_SENTINEL_KEY,
    apiSecret: DEMO_DHL_SENTINEL_KEY,
    accountNumber: DEMO_DHL_ACCOUNT_NUMBER,
    environment: "test",
  }
}

/**
 * Give `orgId` the demo DHL Express connection. Idempotent: a second call
 * refreshes the sentinel on the same row.
 */
export async function installDemoDhlConnection(opts: {
  orgId: string
  /** The seeded admin, for `created_by`. */
  createdByUserId: string
}): Promise<{ connectionId: string }> {
  const credentialsEncrypted = encryptSecret(
    JSON.stringify(demoDhlCredentials()),
    process.env.ENCRYPTION_KEY ?? "",
    CryptoContext.connectedAccountCredentials,
  )
  const connectionId = await withPrivilegedDb(opts.orgId, "install-demo-dhl", async (tx) => {
    const match = and(
      eq(connectedAccounts.orgId, opts.orgId),
      eq(connectedAccounts.appName, APP_NAME),
      eq(connectedAccounts.connectionName, DEMO_DHL_CONNECTION),
      eq(connectedAccounts.ownerType, "org"),
    )
    const [existing] = await tx
      .select({ id: connectedAccounts.id })
      .from(connectedAccounts)
      .where(match)
      .limit(1)
    const fields = {
      providerType: "credentials" as const,
      identifier: DEMO_DHL_IDENTIFIER,
      displayName: "DHL Express (demo)",
      credentialsEncrypted,
      status: "active" as const,
      statusMessage: null,
      disconnectedAt: null,
      metadata: { demo: true, note: "Demo fixtures. No real carrier, no real credential." },
    }
    if (existing) {
      await tx
        .update(connectedAccounts)
        .set({ ...fields, updatedAt: new Date() })
        .where(eq(connectedAccounts.id, existing.id))
      return existing.id
    }
    const [row] = await tx
      .insert(connectedAccounts)
      .values({
        ...fields,
        orgId: opts.orgId,
        appName: APP_NAME,
        connectionName: DEMO_DHL_CONNECTION,
        ownerType: "org",
        ownerId: null,
        createdBy: opts.createdByUserId,
      })
      .returning({ id: connectedAccounts.id })
    if (!row) throw new Error("demo DHL Express connection was not written")
    return row.id
  })
  await withPrivilegedDb(opts.orgId, "install-demo-dhl-checked", (tx) =>
    upsertAppRow(tx, APP_NAME, "app_config", {
      id: demoId(opts.orgId, "app_config", DEMO_DHL_CHECKED_AT_KEY),
      org_id: opts.orgId,
      key: DEMO_DHL_CHECKED_AT_KEY,
      value: jsonCell(new Date().toISOString()),
    }),
  )
  return { connectionId }
}
