// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Boxtal client shapes the orphan sweep and the settle tool were written against: a probe
// over a client that reads an order by id (and by external id when the client can), and the
// client a settle reads the named order back with. Kept for injected clients (tests, seams);
// the jobs themselves read through the backend.

import type { NormalizedOrder } from "../types"

/** Client shape the Boxtal probe needs. `findShippingOrderByExternalId` is
 *  optional because the live Boxtal API has no such read yet; when one exists,
 *  exposing it on the client is all the sweep needs to use it. */
export interface OrphanProbeClient {
  v3: {
    getShippingOrder(id: string): Promise<NormalizedOrder>
    findShippingOrderByExternalId?(externalId: string): Promise<NormalizedOrder | null>
  }
}

/** The client a settle reads the named order back with. */
export type SettleClient = { v3: { getShippingOrder(id: string): Promise<NormalizedOrder> } }

/** The read-only probe over a Boxtal client: order id first, external id second. */
export function boxtalOrderProbe(
  client: OrphanProbeClient,
): (row: {
  boxtal_order_id?: string | null
  external_id?: string | null
}) => Promise<NormalizedOrder | null> {
  return async (row) => {
    const orderId = typeof row.boxtal_order_id === "string" ? row.boxtal_order_id : ""
    if (orderId) return client.v3.getShippingOrder(orderId)
    const externalId = typeof row.external_id === "string" ? row.external_id : ""
    if (externalId && typeof client.v3.findShippingOrderByExternalId === "function") {
      return client.v3.findShippingOrderByExternalId(externalId)
    }
    // Nothing to ask Boxtal with: report it (stuck_list) rather than guess.
    return null
  }
}
