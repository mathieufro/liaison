// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Finances API v2024-06-19 listTransactions: posted money movements (an
// order's shipment, a refund, a fee), at most 180 days per window; the last
// 48 hours may still be missing. Replaces the v0 financial events.

import type { SpApiClient } from "./client"

export const TRANSACTIONS_PATH = "/finances/2024-06-19/transactions"

interface RawTransaction {
  transactionId?: string
  transactionType?: string
  transactionStatus?: string
  description?: string
  postedDate?: string
  totalAmount?: { currencyAmount?: number; currencyCode?: string }
  sellingPartnerMetadata?: { marketplaceId?: string; accountType?: string }
  relatedIdentifiers?: Array<{ relatedIdentifierName?: string; relatedIdentifierValue?: string }>
  breakdowns?: Array<{
    breakdownType?: string
    breakdownAmount?: { currencyAmount?: number; currencyCode?: string }
  }>
}

export interface ListTransactionsAnswer {
  payload?: { nextToken?: string; transactions?: RawTransaction[] }
}

export interface TransactionSummary {
  transactionId: string | null
  type: string | null
  status: string | null
  description: string | null
  postedAt: string | null
  amount: number | null
  currency: string | null
  marketplaceId: string | null
  orderId: string | null
  settlementGroupId: string | null
  breakdown: Array<{ type: string; amount: number | null; currency: string | null }>
}

function related(t: RawTransaction, name: string): string | null {
  return (
    t.relatedIdentifiers?.find((r) => r.relatedIdentifierName === name)?.relatedIdentifierValue ??
    null
  )
}

export function summarizeTransaction(t: RawTransaction): TransactionSummary {
  return {
    transactionId: t.transactionId ?? null,
    type: t.transactionType ?? null,
    status: t.transactionStatus ?? null,
    description: t.description ?? null,
    postedAt: t.postedDate ?? null,
    amount: typeof t.totalAmount?.currencyAmount === "number" ? t.totalAmount.currencyAmount : null,
    currency: t.totalAmount?.currencyCode ?? null,
    marketplaceId: t.sellingPartnerMetadata?.marketplaceId ?? null,
    orderId: related(t, "ORDER_ID"),
    settlementGroupId: related(t, "FINANCIAL_EVENT_GROUP_ID"),
    breakdown: (t.breakdowns ?? []).map((b) => ({
      type: b.breakdownType ?? "unknown",
      amount:
        typeof b.breakdownAmount?.currencyAmount === "number"
          ? b.breakdownAmount.currencyAmount
          : null,
      currency: b.breakdownAmount?.currencyCode ?? null,
    })),
  }
}

export interface ListTransactionsParams {
  postedAfter?: string
  postedBefore?: string
  marketplaceId?: string
  transactionStatus?: string
  relatedIdentifierName?: string
  relatedIdentifierValue?: string
  nextToken?: string
}

export async function listTransactions(
  client: SpApiClient,
  p: ListTransactionsParams,
): Promise<ListTransactionsAnswer> {
  return client.get<ListTransactionsAnswer>(TRANSACTIONS_PATH, {
    postedAfter: p.postedAfter,
    postedBefore: p.postedBefore,
    marketplaceId: p.marketplaceId,
    transactionStatus: p.transactionStatus,
    relatedIdentifierName: p.relatedIdentifierName,
    relatedIdentifierValue: p.relatedIdentifierValue,
    nextToken: p.nextToken,
  })
}

export interface TransactionsPage {
  transactions: TransactionSummary[]
  count: number
  /** Sum per currency of this page's totals (a page, not the window). */
  pageTotals: Array<{ currency: string; amount: number }>
  nextToken: string | null
}

export function summarizeTransactionsPage(a: ListTransactionsAnswer): TransactionsPage {
  const transactions = (a.payload?.transactions ?? []).map(summarizeTransaction)
  const totals = new Map<string, number>()
  for (const t of transactions) {
    if (t.amount === null || t.currency === null) continue
    totals.set(t.currency, (totals.get(t.currency) ?? 0) + t.amount)
  }
  return {
    transactions,
    count: transactions.length,
    pageTotals: [...totals].map(([currency, amount]) => ({
      currency,
      amount: Math.round(amount * 100) / 100,
    })),
    nextToken: a.payload?.nextToken ?? null,
  }
}
