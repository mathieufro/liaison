// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test-only routes for the shipping app's DHL Express connection, mounted at `/api/_test/dhl`
// when `qaSeedRoutesEnabled` (NODE_ENV=test, or ENABLE_QA_SEED_ROUTES). The shipping app itself
// is installed by the Boxtal install route (`/api/_test/boxtal/install-for-test`); these routes
// add its `dhl_express` credentials connection (inert values: the DHL mock in index.e2e.ts
// answers every call) and drive the mock (dhl-mock-fetch.ts): its mode, its recorded requests,
// the tracking event of an AWB, and a reset.
import { sql } from "drizzle-orm"
import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { z } from "zod"
import type { AppEnv } from "~/app-env"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { schemaRef } from "~/db/schema-ref"
import { qaSeedRoutesEnabled } from "~/lib/env"
import { zValidator } from "~/lib/validate"
import { createCredentialConnection } from "~/modules/apps/connections/service"
import {
  DHL_MOCK_MODES,
  type DhlMockMode,
  dhlMockRequests,
  resetDhlMock,
  setDhlMockMode,
  setDhlMockTrackingEvent,
} from "./dhl-mock-fetch"

/** Inert connection values: never a DHL credential, recognisably not one. */
export const DHL_TEST_CREDENTIALS = {
  apiKey: "liaison-e2e-not-a-dhl-key",
  apiSecret: "liaison-e2e-not-a-dhl-secret",
  accountNumber: "123456789",
  environment: "test",
} as const

export const dhlTestInstallRoutes = new Hono<AppEnv>()

function refuseUnlessEnabled(): void {
  if (!qaSeedRoutesEnabled) throw new HTTPException(404, { message: "Not found" })
}

const connectBodySchema = z.object({ orgId: z.string().uuid() })

dhlTestInstallRoutes.post("/connect-for-test", zValidator("json", connectBodySchema), async (c) => {
  refuseUnlessEnabled()
  const { orgId } = c.req.valid("json")
  const installer = await withSystemDb("dhl-test-connect:resolve-installer", async (db) => {
    const r = await db.execute(
      sql`SELECT id FROM ${sql.raw(schemaRef("kernel"))}.users WHERE org_id = ${orgId}
            ORDER BY created_at ASC LIMIT 1`,
    )
    const rows = Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])
    const first = rows[0]
    return typeof first === "object" && first !== null && "id" in first ? String(first.id) : null
  })
  if (!installer) throw new HTTPException(400, { message: "the org has no user to connect as" })
  // Org-owned: a privileged handle, as the production org-connection path.
  const connection = await withPrivilegedDb(orgId, "dhl-test-connect", (tx) =>
    createCredentialConnection(tx, orgId, installer, "shipping", "dhl_express", {
      identifier: DHL_TEST_CREDENTIALS.accountNumber,
      credentials: { ...DHL_TEST_CREDENTIALS },
      displayName: "DHL Express (test)",
      ownerType: "org",
    }),
  )
  return c.json({ ok: true, connection })
})

const modeSchema = z.object({
  mode: z.enum(DHL_MOCK_MODES as [DhlMockMode, ...DhlMockMode[]]),
})

dhlTestInstallRoutes.post("/mock/mode", zValidator("json", modeSchema), (c) => {
  refuseUnlessEnabled()
  setDhlMockMode(c.req.valid("json").mode)
  return c.json({ ok: true })
})

const trackingSchema = z.object({
  awb: z.string().min(1),
  typeCode: z.string().min(1).max(4),
  description: z.string().min(1).max(200),
})

dhlTestInstallRoutes.post("/mock/tracking", zValidator("json", trackingSchema), (c) => {
  refuseUnlessEnabled()
  const { awb, typeCode, description } = c.req.valid("json")
  setDhlMockTrackingEvent(awb, typeCode, description)
  return c.json({ ok: true })
})

dhlTestInstallRoutes.get("/mock/requests", (c) => {
  refuseUnlessEnabled()
  return c.json({ requests: dhlMockRequests() })
})

dhlTestInstallRoutes.post("/mock/reset", (c) => {
  refuseUnlessEnabled()
  resetDhlMock()
  return c.json({ ok: true })
})
