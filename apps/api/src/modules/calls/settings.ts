// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The org's own call settings (R1-P5): calls on or off for the whole org, and
// whether a new call starts with its transcript on (D4: on). Stored in
// `organizations.settings.calls`; a missing key is the default.
import { sql as drizzleSql, eq } from "drizzle-orm"
import { withPrivilegedDb } from "~/db/privileged"
import { organizations } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"

export interface CallOrgSettings {
  enabled: boolean
  transcriptionDefault: boolean
}

export const DEFAULT_CALL_SETTINGS: CallOrgSettings = { enabled: true, transcriptionDefault: true }

/** Read `settings.calls` tolerantly: anything not a boolean is the default. */
export function parseCallSettings(raw: unknown): CallOrgSettings {
  const calls = raw && typeof raw === "object" ? (raw as Record<string, unknown>).calls : undefined
  const obj = calls && typeof calls === "object" ? (calls as Record<string, unknown>) : {}
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_CALL_SETTINGS.enabled,
    transcriptionDefault:
      typeof obj.transcriptionDefault === "boolean"
        ? obj.transcriptionDefault
        : DEFAULT_CALL_SETTINGS.transcriptionDefault,
  }
}

export async function readCallSettings(orgId: string): Promise<CallOrgSettings> {
  const [row] = await withPrivilegedDb(orgId, "calls:settings-read", (tx) =>
    tx
      .select({ settings: organizations.settings })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1),
  )
  return parseCallSettings(row?.settings)
}

/** Merge a change into `settings.calls` (admin only, checked by the route). */
export async function writeCallSettings(
  orgId: string,
  patch: Partial<CallOrgSettings>,
): Promise<CallOrgSettings> {
  const k = drizzleSql.raw(schemaRef("kernel"))
  const json = JSON.stringify(patch)
  await withPrivilegedDb(orgId, "calls:settings-write", (tx) =>
    tx.execute(drizzleSql`
      UPDATE ${k}.organizations
      SET settings = COALESCE(settings, '{}'::jsonb) ||
        jsonb_build_object('calls', COALESCE(settings->'calls', '{}'::jsonb) || ${json}::jsonb),
        updated_at = now()
      WHERE id = ${orgId}::uuid
    `),
  )
  return readCallSettings(orgId)
}
