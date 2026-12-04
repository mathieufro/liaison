// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Deferred tab (/invoicing/deferred, the sidebar's "Deferred" row): Shopify orders whose
// invoice did not issue automatically, with why. A TAX REVIEW park never clears on its own, so its
// row offers the two decisions `deferred_tax_override` takes; both are gated, so a click files an
// approval and the row says so. Keeping Stripe's rate for a product also remembers it, an invoicing
// settings change: a viewer without that access sees the button disabled, with the reason.

import { app } from "@liaison/host"
import { type Component, createResource, createSignal, For, Show } from "solid-js"
import { loadViewerAccess } from "./access"
import { tr } from "./i18n"
import { Button } from "./kit"

export interface DeferredItem {
  id: string
  status: string
  reason: string | null
  order_id: string | null
  order_number: string | null
  /** Set on a park about one of the app's own documents (not an order). */
  document_number?: string | null
  resolution_options?: Array<"shopify_reported" | "as_computed">
  /** What the park waits on (`stripe_invoice_id` names a Stripe invoice's park). */
  blocked_on?: Record<string, unknown> | null
}

/** Open parks only, tax reviews first (they wait for a person; the rest retry on their own). */
export function visibleDeferredItems(items: DeferredItem[]): DeferredItem[] {
  const open = items.filter((i) => i.status !== "resolved" && i.status !== "permanent_failure")
  return [...open].sort(
    (a, b) => Number(!!b.resolution_options?.length) - Number(!!a.resolution_options?.length),
  )
}

/**
 * A Stripe invoice parked on a line's rate whose line names its Stripe product: a person may keep
 * Stripe's rate and remember it for the product (`remember_for_product`).
 */
export function rememberableProduct(item: DeferredItem): boolean {
  const blocked = item.blocked_on ?? {}
  if (item.reason !== "stripe_tax_mismatch" || typeof blocked.stripe_invoice_id !== "string")
    return false
  const lines = Array.isArray(blocked.lines)
    ? (blocked.lines as Array<Record<string, unknown>>)
    : []
  return lines.some(
    (l) =>
      typeof l.product_ref === "string" &&
      l.product_ref !== "" &&
      typeof l.liaison_rate_bp === "number" &&
      l.liaison_rate_bp !== l.tax_rate_bp,
  )
}

/** The note a tax override click leaves on its row. */
export function taxOverrideNote(result: unknown): { text: string; isError: boolean } {
  if (result && typeof result === "object") {
    const r = result as Record<string, unknown>
    if ("blocked" in r || r.status === "pending_approval") {
      return { text: tr("Sent for approval."), isError: false }
    }
    if (r.status === "error") {
      const e = r.error as { message?: string; code?: string } | undefined
      return { text: e?.message ?? e?.code ?? tr("The action failed."), isError: true }
    }
  }
  return { text: tr("Issued."), isError: false }
}

/** Why a row waits, in words. Every reason a park can carry while it is open has its sentence. */
const DEFERRED_REASONS: Record<string, string> = {
  issue_interrupted: "Its PDF was not made when it was issued: it is made again",
  awaiting_fx_rate: "Waiting for the day's exchange rate",
  awaiting_customs_dependency: "Waiting for the customs data",
  issuer_incomplete:
    "Waiting for your company's legal details (SIREN, legal form, capital, RCS, address) in Settings",
  issuer_undecided:
    "Waiting for you to decide who issues the invoices of card payments, in Settings",
  issuer_profile_missing: "The issuer profile of card payments is missing",
  card_stream_missing: "No connected card payments issue it",
  issuer_timezone_invalid: "Your company's time zone is not valid, in Settings",
  issuer_mail_account_missing: "No mail account sends your invoices yet",
  stream_issuer_missing: "No issuer is chosen for this sales channel",
  issuer_mapping_missing: "No issuer is chosen for this shop",
  tax_regime_unconfigured: "Its tax regime is not set up in Settings",
  customer_email_missing: "Its customer has no email address",
  customer_address_missing: "Its customer has no billing address",
  contact_missing: "Its customer is not in your contacts yet",
  counterparty_incomplete: "The buyer's details are incomplete",
  buyer_vat_missing: "An EU business buyer charged no VAT has no VAT number",
  vat_id_unverified: "The buyer's VAT number is not validated in VIES, so no reverse charge",
  vat_id_malformed: "VIES rejects the buyer's VAT number as written, so no reverse charge",
  vies_unavailable:
    "VIES cannot be reached to confirm the buyer's VAT number: retried automatically",
  vies_no_egress:
    "This server cannot reach VIES to confirm the buyer's VAT number: an admin allows access to ec.europa.eu",
  shopify_tax_mismatch: "Shopify's tax differs from the computed tax",
  tax_on_exempt_treatment: "Tax was charged on an exempt sale",
  tax_rate_placeholder: "A tax rate is still a placeholder",
  stripe_tax_mismatch: "Stripe's tax differs from the computed tax",
  stripe_total_mismatch: "Stripe's total differs from the computed total",
  order_total_mismatch: "The order's total differs from the computed total",
  negative_total: "Its total is negative",
  pdf_render_failed: "Its PDF could not be made: it is tried again",
  email_failed: "Its email could not be sent: it is tried again",
  awaiting_email_dependency: "Waiting for its mail account",
  email_outcome_unknown: "Its email may not have gone: check the sent folder",
  stripe_payment_unmatched: "This payment matches no invoice",
  refund_waiting: "Its refund waits for the invoice",
  refund_failed: "Its refund could not be recorded",
  refund_failed_after_credit_note: "Its credit note was issued, the refund could not be recorded",
  invoice_not_found_for_refund: "No invoice was found for this refund",
  invoice_not_issued: "Its invoice is not issued yet",
  refund_line_item_unattributable: "A refunded line matches no invoice line",
  refund_shipping_unattributable: "The refunded shipping matches no invoice",
  sale_invalid: "The sale's data is not valid",
  sale_totals_mismatch: "The sale's totals do not add up",
  sale_total_mismatch: "The sale's total does not add up",
  sale_tax_rate_mismatch: "The sale's tax rate differs from the computed one",
  card_turned_down: "The card payment was turned down",
}

/** A reason with no sentence yet, still read as words ("Something new"), never as its key. */
export function humanizeReason(code: string): string {
  const words = code
    .replace(/[_:.-]+/g, " ")
    .trim()
    .toLowerCase()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code
}

export function deferredReason(item: Pick<DeferredItem, "reason" | "status">): string {
  const code = item.reason ?? item.status
  const label = DEFERRED_REASONS[code]
  return label ? tr(label) : humanizeReason(code)
}

/** What the row is about: a document, a Stripe invoice, or a Shopify order ("#1093"). */
export function deferredSubject(
  item: Pick<DeferredItem, "document_number" | "order_number" | "order_id" | "blocked_on">,
): string {
  if (item.document_number !== undefined) return `${tr("Document")} ${item.document_number ?? "?"}`
  const stripeInvoice = item.blocked_on?.stripe_invoice_id
  if (typeof stripeInvoice === "string" && stripeInvoice !== "")
    return `${tr("Stripe invoice")} ${stripeInvoice}`
  const id = item.order_id?.startsWith("stripe:") ? item.order_id.slice("stripe:".length) : null
  if (id) return `${tr("Stripe invoice")} ${id}`
  return `${tr("Order")} ${item.order_number ?? item.order_id ?? "?"}`
}

async function loadDeferred(): Promise<DeferredItem[]> {
  const res = await app.invokeTool<{ items: DeferredItem[] }>("deferred_list", { limit: 200 })
  return visibleDeferredItems(res?.items ?? [])
}

export const InvoicingDeferred: Component<{ entityId?: string }> = () => {
  const [items, { refetch }] = createResource(loadDeferred)
  const [access] = createResource(loadViewerAccess)
  const canRemember = () => access()?.settings_write === true
  const [notes, setNotes] = createSignal<Record<string, { text: string; isError: boolean }>>({})

  const decide = async (id: string, mode: "shopify_reported" | "as_computed", remember = false) => {
    let note: { text: string; isError: boolean }
    try {
      note = taxOverrideNote(
        await app.invokeTool<unknown>("deferred_tax_override", {
          deferred_id: id,
          mode,
          ...(remember ? { remember_for_product: true } : {}),
        }),
      )
    } catch (e) {
      note = { text: e instanceof Error ? e.message : tr("The action failed."), isError: true }
    }
    setNotes({ ...notes(), [id]: note })
    refetch()
  }

  return (
    <div data-testid="invoicing-deferred" class="flex flex-col gap-3 p-5">
      <h1 class="text-[15px] font-semibold text-text">{tr("Deferred")}</h1>
      <Show
        when={(items() ?? []).length > 0}
        fallback={<div class="text-[12.5px] text-text-tertiary">{tr("Nothing is waiting.")}</div>}
      >
        <ul class="flex flex-col gap-2">
          <For each={items()}>
            {(item) => (
              <li
                data-testid={`deferred-row-${item.id}`}
                class="flex flex-col gap-1.5 rounded-md border border-border-subtle bg-surface px-4 py-3 text-[12.5px]"
              >
                <div class="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
                  <span
                    data-testid={`deferred-subject-${item.id}`}
                    class="min-w-0 font-medium break-words text-text"
                  >
                    {deferredSubject(item)}
                  </span>
                  <span
                    data-testid={`deferred-reason-${item.id}`}
                    class="min-w-0 break-words text-text-tertiary"
                  >
                    {deferredReason(item)}
                  </span>
                </div>
                <Show when={item.resolution_options?.length}>
                  <div class="text-text-secondary">
                    {tr("Its tax needs a decision before the invoice can be issued.")}
                  </div>
                  <div class="flex flex-wrap gap-2">
                    <Button onClick={() => void decide(item.id, "shopify_reported")}>
                      {tr("Issue with Shopify's tax")}
                    </Button>
                    <Button onClick={() => void decide(item.id, "as_computed")}>
                      {tr("Issue as computed")}
                    </Button>
                    <Show when={rememberableProduct(item)}>
                      <Button
                        testid={`deferred-remember-${item.id}`}
                        disabled={!canRemember()}
                        onClick={() => void decide(item.id, "shopify_reported", true)}
                      >
                        {tr("Keep Stripe's rate for this product")}
                      </Button>
                    </Show>
                  </div>
                  <Show when={rememberableProduct(item) && access() && !canRemember()}>
                    <div
                      data-testid={`deferred-remember-why-${item.id}`}
                      class="text-text-tertiary"
                    >
                      {tr(
                        "Remembering a product's rate changes the invoicing settings: ask an admin for that access.",
                      )}
                    </div>
                  </Show>
                </Show>
                <Show when={notes()[item.id]}>
                  {(n) => (
                    <div class={n().isError ? "text-error" : "text-text-secondary"}>{n().text}</div>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  )
}
