// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The record of each same-price variant swap `order_edit_swap_variant` makes, kept in the app's own
// store (collection `variant_swaps`). Nothing a buyer, a storefront app or staff can write on the
// order (cart/note attributes, tags, metafields of another app) can name a swap: only this app
// writes the collection.
//
// - Written before the edit is committed (state `pending`), deleted when Shopify refuses the commit.
// - The first orders/updated delivery whose lines show the swap landed (the old line down to the
//   units it keeps, a line on the new variant with at least the moved units) carries it on the
//   order event as `variantSwaps`, and the record is then marked `delivered`: it is handed out once.
// - A record not seen landing within SWAP_RECORD_TTL_MS is never handed out.
//
// Invoicing (shopify-order-updated.ts) matches each delivered swap against its own baseline (the
// old line down by qty, the new line up by qty) before it treats the change as no billable change.

import type { StoreClient } from "@liaison/app-sdk"

export const VARIANT_SWAPS_COLLECTION = "variant_swaps"
export const SWAP_RECORD_TTL_MS = 3 * 24 * 60 * 60 * 1000

export type SwapRecordStore = Pick<StoreClient, "set" | "delete" | "update" | "query">

/** One swap, as the order event carries it. Ids are numeric, as Shopify's webhooks carry them. */
export interface VariantSwap {
  lineItemId: string
  from: string
  fromSku: string | null
  to: string
  toSku: string | null
  qty: number
  /** The units the old line keeps (already shipped). */
  keptOnOldLine: number
}

interface SwapRecordDoc extends VariantSwap {
  orderId: string
  state: "pending" | "delivered"
  createdAt: string
  deliveredAt?: string
}

/** The record's id: order, line and the edit session, so two swaps never share one. */
export function swapRecordId(orderId: string, lineItemId: string, editId: string): string {
  return `${orderId}:${lineItemId}:${editId}`
}

export async function writeSwapRecord(
  store: SwapRecordStore,
  id: string,
  orderId: string,
  swap: VariantSwap,
  now: Date = new Date(),
): Promise<void> {
  const doc: SwapRecordDoc = { ...swap, orderId, state: "pending", createdAt: now.toISOString() }
  await store.set<SwapRecordDoc>(VARIANT_SWAPS_COLLECTION, id, doc, { ifVersion: 0 })
}

export async function dropSwapRecord(store: SwapRecordStore, id: string): Promise<void> {
  await store.delete(VARIANT_SWAPS_COLLECTION, id)
}

/** The lines of an orders/updated payload, as far as a swap is judged on them. */
export interface PayloadLine {
  id?: number | string | null
  variant_id?: number | string | null
  quantity?: number | null
  current_quantity?: number | null
  fulfillable_quantity?: number | null
}

/** Units still on a line: Shopify's current quantity, the original one on an older payload. */
function onLine(l: PayloadLine): number {
  return l.current_quantity ?? l.quantity ?? 0
}

/** Whether the payload shows the swap landed: old line down to what it keeps, new line present. */
export function swapLanded(lines: PayloadLine[], s: VariantSwap): boolean {
  const old = lines.find((l) => l.id != null && String(l.id) === s.lineItemId)
  if (!old) return false
  const oldDone =
    old.current_quantity != null
      ? old.current_quantity === s.keptOnOldLine
      : (old.fulfillable_quantity ?? 0) === 0
  const onNew = lines
    .filter((l) => l.variant_id != null && String(l.variant_id) === s.to)
    .reduce((n, l) => n + onLine(l), 0)
  return oldDone && onNew >= s.qty
}

/**
 * The pending swaps of an order whose effect the payload shows, and the step that marks them
 * delivered (run after the event is emitted, so a failed emit hands them out again).
 */
export async function landedSwaps(
  store: SwapRecordStore,
  orderId: string,
  lines: PayloadLine[],
  now: Date = new Date(),
): Promise<{ swaps: VariantSwap[]; markDelivered: () => Promise<void> }> {
  const res = await store.query<SwapRecordDoc>(VARIANT_SWAPS_COLLECTION, {
    where: { orderId, state: "pending" },
    limit: 50,
  })
  const fresh = res.items.filter(
    (d) => now.getTime() - Date.parse(d.data.createdAt) <= SWAP_RECORD_TTL_MS,
  )
  const hits = fresh.filter((d) => swapLanded(lines, d.data))
  return {
    swaps: hits.map(({ data }) => ({
      lineItemId: data.lineItemId,
      from: data.from,
      fromSku: data.fromSku,
      to: data.to,
      toSku: data.toSku,
      qty: data.qty,
      keptOnOldLine: data.keptOnOldLine,
    })),
    markDelivered: async () => {
      for (const d of hits) {
        try {
          await store.update<SwapRecordDoc>(
            VARIANT_SWAPS_COLLECTION,
            d.id,
            { state: "delivered", deliveredAt: now.toISOString() },
            { ifVersion: d.version },
          )
        } catch (err) {
          // A concurrent delivery of the same order marked it first: it is delivered either way.
          if ((err as { code?: unknown } | null)?.code !== "version_conflict") throw err
        }
      }
    },
  }
}
