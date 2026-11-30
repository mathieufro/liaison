// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A person's device rows (kernel.push_tokens) in a given state, for a test
// that needs a phone already registered: an alert token, a VoIP token beside
// it (paired or not), a native app's row. A test of the registration itself
// goes through `POST /api/push/tokens`.
//
// Privileged: written over the system connection, every column the schema's,
// so the defaults (kind `alert`, app `capacitor`, environment `production`)
// are the product's.
import { withSystemDb } from "~/db/privileged"
import { pushTokens } from "~/db/schema/kernel"

export type PushTokenRowSeed = typeof pushTokens.$inferInsert

/** One device token row; its id. */
export async function seedPushTokenRow(row: PushTokenRowSeed): Promise<string> {
  const [created] = await withSystemDb("seed-push-token-row", (db) =>
    db.insert(pushTokens).values(row).returning({ id: pushTokens.id }),
  )
  return created?.id as string
}
