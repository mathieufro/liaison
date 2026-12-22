// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Cancel a DHL Express pickup by its dispatch confirmation number (edge 10,
// `exp-api-pickups-cancel`): `DELETE /pickups/{dcn}` with the requestor's name and a reason.
// The booking itself rides on the create (`pickup.isRequested`, create.ts).
import type { DhlClient } from "./client"

export const PICKUP_CANCEL_REASON = "not needed"

export async function dhlCancelPickup(
  client: DhlClient,
  dispatchConfirmationNumber: string,
  requestorName: string,
): Promise<void> {
  await client.request({
    method: "DELETE",
    path: `/pickups/${encodeURIComponent(dispatchConfirmationNumber)}`,
    query: { requestorName, reason: PICKUP_CANCEL_REASON },
  })
}
