// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The products world's Meta ads connection: the sentinel token, the world's ad account and its
// Page, so the ads app resolves its connection and every read it makes reaches the stand-in
// (provider.ts), which answers it in-process.
//
// Called by the lively seed and nothing else, it takes no token from its caller and writes only
// the constants in sentinel.ts plus the seed's anchor, which the stand-in dates its campaigns and
// their delivery from (its story clock, never the wall clock).
import { and, eq } from "drizzle-orm"
import { withPrivilegedDb } from "~/db/privileged"
import { connectedAccounts } from "~/db/schema/kernel"
import { CryptoContext, encryptSecret } from "~/lib/crypto"
import {
  ADS_APP,
  DEMO_META_AD_ACCOUNT,
  DEMO_META_IDENTIFIER,
  DEMO_META_PAGE_ID,
  DEMO_META_SENTINEL_TOKEN,
  META_CONNECTION,
} from "./sentinel"

/** The fields the ads app's Meta connection declares. */
export function demoMetaCredentials(): Record<string, string> {
  return {
    accessToken: DEMO_META_SENTINEL_TOKEN,
    adAccountId: DEMO_META_AD_ACCOUNT,
    defaultPageId: DEMO_META_PAGE_ID,
  }
}

function connectionMatch(orgId: string) {
  return and(
    eq(connectedAccounts.orgId, orgId),
    eq(connectedAccounts.appName, ADS_APP),
    eq(connectedAccounts.connectionName, META_CONNECTION),
    eq(connectedAccounts.ownerType, "org"),
  )
}

/** Give `orgId` the world's Meta connection. Idempotent: a second call refreshes the row. */
export async function installDemoMetaConnection(opts: {
  orgId: string
  /** The seeded admin, for `created_by`. */
  createdByUserId: string
  /** The seed's anchor: the stand-in's history is dated from it. */
  anchor: Date
}): Promise<{ connectionId: string }> {
  const credentialsEncrypted = encryptSecret(
    JSON.stringify(demoMetaCredentials()),
    process.env.ENCRYPTION_KEY ?? "",
    CryptoContext.connectedAccountCredentials,
  )
  const connectionId = await withPrivilegedDb(opts.orgId, "install-demo-meta", async (tx) => {
    const [existing] = await tx
      .select({ id: connectedAccounts.id })
      .from(connectedAccounts)
      .where(connectionMatch(opts.orgId))
      .limit(1)
    const fields = {
      providerType: "credentials" as const,
      identifier: DEMO_META_IDENTIFIER,
      displayName: "Meta ads (demo stand-in)",
      credentialsEncrypted,
      status: "active" as const,
      statusMessage: null,
      disconnectedAt: null,
      metadata: {
        demo: true,
        anchor: opts.anchor.toISOString(),
        note: "Demo stand-in. No real ad account, no real token, nothing is spent.",
      },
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
        appName: ADS_APP,
        connectionName: META_CONNECTION,
        ownerType: "org",
        ownerId: null,
        createdBy: opts.createdByUserId,
      })
      .returning({ id: connectedAccounts.id })
    if (!row) throw new Error("demo Meta connection was not written")
    return row.id
  })
  return { connectionId }
}

/** The anchor the org's stand-in history is dated from, or null without a stand-in connection. */
export async function demoMetaAnchorOf(orgId: string): Promise<Date | null> {
  const rows = await withPrivilegedDb(orgId, "demo-meta-anchor", (tx) =>
    tx
      .select({ metadata: connectedAccounts.metadata })
      .from(connectedAccounts)
      .where(connectionMatch(orgId))
      .limit(1),
  )
  const metadata = rows[0]?.metadata as { demo?: unknown; anchor?: unknown } | null | undefined
  if (metadata?.demo !== true || typeof metadata.anchor !== "string") return null
  const at = new Date(metadata.anchor)
  return Number.isNaN(at.getTime()) ? null : at
}
