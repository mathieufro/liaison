// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A client's request must reach someone who can answer it. The portal routes a request
// to the company's account manager (and their next in line while away); when none of
// them may reply to clients, the inbox admins hear of it too.
import type { PrivilegedDb } from "~/db"
import { withPrivilegedReadReusingHeld } from "~/db/privileged"
import { scopeHoldersInTx } from "~/modules/permissions/scope-holders"

/** The scope that lets a person write to the customer on a ticket. */
export const TICKET_REPLY_SCOPE = "tickets:tickets:reply"

/**
 * `{ noReplier: true }` when none of `recipientIds` may reply to the client: the tickets
 * manifest then routes the request's Home row to the inbox admins as well, so a client
 * request never sits only with people who cannot answer it.
 */
export async function noReplierMark(
  orgId: string,
  recipientIds: readonly string[],
  tx?: PrivilegedDb,
): Promise<{ noReplier?: true }> {
  if (recipientIds.length === 0) return {}
  const holders = tx
    ? await scopeHoldersInTx(tx, orgId, TICKET_REPLY_SCOPE)
    : await withPrivilegedReadReusingHeld(orgId, "tickets-portal-repliers", (ptx) =>
        scopeHoldersInTx(ptx, orgId, TICKET_REPLY_SCOPE),
      )
  const canReply = new Set(holders)
  return recipientIds.some((id) => canReply.has(id)) ? {} : { noReplier: true }
}
