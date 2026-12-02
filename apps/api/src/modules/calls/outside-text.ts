// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A guest's words are outside text (D22, R1-S7): whoever reads a call's
// content for a model asks here whether a guest took part, and marks the turn
// when one did (taint.ts). Members' words are the organisation's own.
import { and, eq, inArray, isNotNull, or } from "drizzle-orm"
import { withPrivilegedDb } from "~/db/privileged"
import { callParticipants, calls } from "~/db/schema/kernel"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Is one of these Knowledge documents a call's transcript or summary document
 * whose call had a guest (knowledge bridge reads)? The summary is the model's
 * reading of the guest's words, so it is outside text too.
 */
export async function callDocumentsWithGuests(
  orgId: string,
  documentIds: readonly string[],
): Promise<boolean> {
  const ids = [...new Set(documentIds.filter((d) => UUID.test(d)))]
  if (ids.length === 0) return false
  return withPrivilegedDb(orgId, "calls:document-guests", async (tx) => {
    const [row] = await tx
      .select({ id: calls.id })
      .from(calls)
      .innerJoin(callParticipants, eq(callParticipants.callId, calls.id))
      .where(
        and(
          eq(calls.orgId, orgId),
          or(inArray(calls.documentId, ids), inArray(calls.summaryDocumentId, ids)),
          isNotNull(callParticipants.clientActionId),
        ),
      )
      .limit(1)
    return !!row
  })
}
