// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A client action row (kernel.client_actions) in a given state, for a test
// that needs a client link to exist on a target the minting path does not
// reach yet (a call's guest link, say) and only reads that the row is there.
// A test of the link itself mints it (`modules/client-actions/mint.ts`).
//
// Privileged: written over the system connection, every column the schema's.
import { withSystemDb } from "~/db/privileged"
import { clientActions } from "~/db/schema/kernel"

export type ClientActionRowSeed = typeof clientActions.$inferInsert

/** One client action row; its id. */
export async function seedClientActionRow(row: ClientActionRowSeed): Promise<string> {
  const [created] = await withSystemDb("seed-client-action-row", (db) =>
    db.insert(clientActions).values(row).returning({ id: clientActions.id }),
  )
  return created?.id as string
}
