// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The detail of a shipment bought from DHL Express direct.
// One `get_shipment` read per open gives the view and the
// tracking checkpoints together (one DHL tracking call, never on re-render). The action row
// comes first in the main panel. Never Boxtal-only states ("Label on its way", the documents
// countdown, a Boxtal order id, a content category) and never a refund promise after a void:
// DHL has no cancel API, the label is voided in Liaison.
import { ConfirmDialog } from "@liaison/app-ui/kit"
import { app, hostLocale } from "@liaison/host"
import { type Component, createResource, createSignal, For, type JSX, Show } from "solid-js"
import { loadFileInto, openPreparingTab } from "./file-open"
import { tr } from "./i18n"
import { Badge, Button, formatWeight, inputClass, SectionLabel, TrackingStatusBadge } from "./kit"
import { readableService } from "./offer-list"

interface CarrierViewUi {
  seller: string
  service: string | null
  awb: string | null
  tracking_url: string | null
  pieces: Array<{
    id: string
    dims: { length: number; width: number; height: number } | null
    weight: number | null
  }>
  documents: Array<{ kind: "label" | "waybill"; file_id: string }>
  customs: { electronic: boolean; paper_copies?: number; reason?: string } | null
  terms: {
    incoterm: "DAP" | "DDP"
    insured_value: { value: number; currency: string } | null
  } | null
  pickup: { state: "booked" | "daily" | "failed" | "cancelled"; date?: string; dcn?: string } | null
  warnings: string[]
  last_checked_at: string | null
  next_check_at: string | null
  label_void: boolean
  label_missing_reason: string | null
  waybill_missing: boolean
  connection_missing: boolean
  tracking_paused_until: string | null
  events: Array<{ status: string | null; at: string | null; label: string | null }>
}

interface ShipmentRead {
  tracking_status: string | null
  carrier?: CarrierViewUi
  error?: { code: string; message: string }
}

export interface DhlShipmentDetailProps {
  shipment: {
    id: string
    title: string
    attributes: {
      tracking_status: string | null
      tracking_number?: string | null
      document_number?: string | null
    }
  }
}

function parseIso(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const d = new Date(iso.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"))
  return Number.isNaN(d.getTime()) || d.getTime() <= 0 ? null : d
}

/** Date and time to the minute in the reader's zone; a dash for anything unparseable. */
export function formatWhen(iso: string | null | undefined): string {
  const d = parseIso(iso)
  if (!d) return "-"
  return d.toLocaleString(hostLocale(), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })
}

/** A scan time DHL gave with no offset: the date and, when present, hours and minutes. */
const ZONELESS = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/

/**
 * A DHL scan time. With an offset it is an instant, shown in the reader's zone (the host exposes
 * no org zone). Without one it is the wall clock of the scan's location: shown as DHL
 * gave it, never converted through the reader's zone, and marked "local time".
 */
export function formatScanWhen(at: string | null | undefined): string {
  const m = at ? ZONELESS.exec(at) : null
  if (!m) return formatWhen(at)
  const [, day, hh, mm] = m
  const d = new Date(`${day}T${hh ?? "12"}:${mm ?? "00"}:00Z`)
  if (Number.isNaN(d.getTime())) return "-"
  if (!hh) {
    return d.toLocaleDateString(hostLocale(), { day: "numeric", month: "short", timeZone: "UTC" })
  }
  const when = d.toLocaleString(hostLocale(), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  })
  return tr("{{when}} local time", { when })
}

/** "3 hours ago" for a scan with an offset; nothing for a location's wall clock. */
function scanRelative(at: string | null | undefined): string {
  return at && ZONELESS.test(at) ? "" : relativeWhen(at)
}

/** "3 hours ago", "in 2 hours": empty for anything unparseable. */
export function relativeWhen(iso: string | null | undefined, now = Date.now()): string {
  const d = parseIso(iso)
  if (!d) return ""
  const minutes = Math.round((d.getTime() - now) / 60_000)
  const rtf = new Intl.RelativeTimeFormat(hostLocale(), { numeric: "auto" })
  if (Math.abs(minutes) < 60) return rtf.format(minutes, "minute")
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 48) return rtf.format(hours, "hour")
  return rtf.format(Math.round(hours / 24), "day")
}

function formatDay(day: string | undefined): string {
  const d = parseIso(day ? `${day}T12:00:00Z` : null)
  return d
    ? d.toLocaleDateString(hostLocale(), { weekday: "short", day: "numeric", month: "short" })
    : "-"
}

function formatAmount(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat(hostLocale(), { style: "currency", currency }).format(value)
  } catch {
    return `${value} ${currency}`
  }
}

async function readShipment(id: string): Promise<ShipmentRead> {
  return app.invokeTool<ShipmentRead>("get_shipment", { id })
}

const DhlMark: Component = () => (
  <span
    class="inline-flex items-center rounded-[4px] bg-[#FFCC00] px-1.5 py-0.5 text-[10.5px] font-extrabold italic tracking-tight text-[#D40511]"
    data-testid="boxtal-dhl-mark"
  >
    DHL Express
  </span>
)

const Row: Component<{ label: string; testid?: string; children: JSX.Element }> = (props) => (
  <div class="flex flex-col gap-1">
    <dt class="text-[10.5px] font-medium uppercase tracking-wider text-text-tertiary">
      {props.label}
    </dt>
    <dd class="text-[12.5px] text-text" data-testid={props.testid}>
      {props.children}
    </dd>
  </div>
)

const Notice: Component<{ tone: "warning" | "muted"; testid: string; children: JSX.Element }> = (
  props,
) => (
  <p
    data-testid={props.testid}
    class={
      props.tone === "warning"
        ? "rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[12px] text-text"
        : "rounded-md border border-border-subtle bg-surface px-3 py-2 text-[12px] text-text-secondary"
    }
  >
    {props.children}
  </p>
)

const CLAIM_TYPES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "lost", label: "Lost" },
  { value: "damaged", label: "Damaged" },
  { value: "delay", label: "Late" },
]

export const DhlShipmentDetail: Component<DhlShipmentDetailProps> = (props) => {
  // One read per open: keyed by the shipment id, so a re-render never reads DHL again.
  const [read, { refetch }] = createResource(() => props.shipment.id, readShipment)
  const view = (): CarrierViewUi | null =>
    read.state === "ready" ? (read.latest?.carrier ?? null) : null
  const status = (): string | null =>
    (read.state === "ready" ? read.latest?.tracking_status : null) ??
    props.shipment.attributes.tracking_status
  const awb = (): string | null => view()?.awb ?? props.shipment.attributes.tracking_number ?? null
  const filingGuide = (): string => {
    const value = awb()
    return value
      ? tr(
          "File this claim with DHL Express customer service (MyDHL+ or your DHL contact), quoting waybill {{awb}}. Keep the packaging and photos of the damage.",
          { awb: value },
        )
      : tr(
          "File this claim with DHL Express customer service (MyDHL+ or your DHL contact), quoting the shipment's waybill. Keep the packaging and photos of the damage.",
        )
  }

  const [copied, setCopied] = createSignal(false)
  const copyAwb = async (): Promise<void> => {
    const value = awb()
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
    }
  }

  const [note, setNote] = createSignal<{ text: string; error: boolean } | null>(null)
  const failed = (err: unknown, fallback: string): void => {
    setNote({ text: err instanceof Error ? err.message : fallback, error: true })
  }

  // Cancel: gated (a person approves); the label is voided in Liaison, never "cancelled at DHL".
  const [askCancel, setAskCancel] = createSignal(false)
  // A void waiting for approval: no second void or claim is offered meanwhile.
  const [voidPending, setVoidPending] = createSignal(false)
  const cancel = async (): Promise<void> => {
    setAskCancel(false)
    setNote(null)
    try {
      const res = await app.invokeTool<{ status?: string; error?: { message?: string } }>(
        "cancel_shipment",
        { id: props.shipment.id },
      )
      if (res?.error) {
        setNote({ text: res.error.message ?? tr("The void was refused."), error: true })
      } else if (res?.status === "pending_approval") {
        setVoidPending(true)
        setNote({
          text: tr("Sent for approval. The label is voided in Liaison once it is approved."),
          error: false,
        })
      } else {
        // Voided now: read the row again, so the void notice shows and Void label goes.
        setNote({ text: tr("Voided in Liaison."), error: false })
        void refetch()
      }
    } catch (err) {
      failed(err, tr("The void was refused."))
    }
  }

  // Open claim: gated too; type and amount are what claim_open needs.
  const [claimOpen, setClaimOpen] = createSignal(false)
  const [claimType, setClaimType] = createSignal("lost")
  const [claimAmount, setClaimAmount] = createSignal("")
  const submitClaim = async (): Promise<void> => {
    const amount = Number(claimAmount().replace(",", "."))
    if (!Number.isFinite(amount) || amount <= 0) {
      setNote({ text: tr("Enter the amount to claim."), error: true })
      return
    }
    setNote(null)
    try {
      const res = await app.invokeTool<{
        status?: string
        filing_guide?: string
        error?: { message?: string }
      }>("claim_open", { shipment_id: props.shipment.id, type: claimType(), amount })
      if (res?.error) {
        setNote({ text: res.error.message ?? tr("The claim was refused."), error: true })
        return
      }
      setClaimOpen(false)
      setNote({
        text:
          res?.status === "pending_approval"
            ? tr(
                "Claim sent for approval. Once approved it is recorded in Liaison, and you file it with DHL Express.",
              )
            : // Recorded: how to file it with DHL (waybill, packaging, photos), in the reader's
              // language; the result's filing_guide says the same to the agent.
              `${tr("Claim recorded in Liaison.")} ${filingGuide()}`,
        error: false,
      })
    } catch (err) {
      failed(err, tr("The claim was refused."))
    }
  }

  // Re-fetch waybill: get_documents asks DHL once for a requested document the create missed.
  const [refetching, setRefetching] = createSignal(false)
  const refetchWaybill = async (): Promise<void> => {
    setRefetching(true)
    setNote(null)
    try {
      const res = await app.invokeTool<{
        files?: Array<{ kind: string; file_id: string }>
        error?: { message?: string }
      }>("get_documents", { id: props.shipment.id })
      if (res?.error) setNote({ text: res.error.message ?? tr("DHL did not answer."), error: true })
      else if ((res?.files ?? []).some((f) => f.kind === "waybill")) void refetch()
      else setNote({ text: tr("DHL has no waybill for this shipment yet."), error: true })
    } catch (err) {
      failed(err, tr("DHL did not answer."))
    } finally {
      setRefetching(false)
    }
  }

  const openFile = (fileId: string, name: string): void => {
    const win = openPreparingTab()
    void loadFileInto(fileId, win, name).catch((err) => {
      win?.close()
      failed(err, tr("The file could not be opened."))
    })
  }

  const [packInvoice, setPackInvoice] = createSignal<{ file_id: string; copies: number } | null>(
    null,
  )
  const printPack = (): void => {
    const win = openPreparingTab()
    setNote(null)
    void (async () => {
      try {
        const res = await app.invokeTool<{
          label?: { file_id: string } | null
          label_error?: string
          invoice?: { file_id: string | null; copies: number }
        }>("print_pack", { shipment_id: props.shipment.id })
        if (res?.invoice?.file_id && res.invoice.copies > 0) {
          setPackInvoice({ file_id: res.invoice.file_id, copies: res.invoice.copies })
        }
        if (res?.label?.file_id) await loadFileInto(res.label.file_id, win, "label")
        else {
          win?.close()
          setNote({
            text: res?.label_error ?? tr("DHL returned no label: void and re-create"),
            error: true,
          })
        }
      } catch (err) {
        win?.close()
        failed(err, tr("The print pack could not be opened."))
      }
    })()
  }

  const voided = (): boolean => view()?.label_void === true || status() === "CANCELLED"
  const label = () => view()?.documents.find((d) => d.kind === "label")
  // A row Liaison did not buy here (imported by waybill, or adopted after an unanswered create)
  // records why it has no label: DHL does not serve it again, and voiding it would not help.
  const noLabelText = () =>
    view()?.label_missing_reason
      ? tr("Not retrievable from DHL: print it from MyDHL+")
      : tr("DHL returned no label: void and re-create")
  const waybill = () => view()?.documents.find((d) => d.kind === "waybill")

  return (
    <div data-testid="boxtal-dhl-detail" class="flex min-h-0 flex-col">
      {/* Actions first (chat dock rule: main-panel action rows go at the top). */}
      <div
        data-testid="boxtal-dhl-actions"
        class="flex flex-wrap items-center gap-2 border-b border-border-subtle px-5 py-2.5"
      >
        <Show when={!voided() && !voidPending()}>
          <Button variant="secondary" testid="boxtal-dhl-cancel" onClick={() => setAskCancel(true)}>
            {tr("Void label")}
          </Button>
          <Button
            variant="secondary"
            testid="boxtal-dhl-claim"
            onClick={() => setClaimOpen(!claimOpen())}
          >
            {tr("Open claim")}
          </Button>
        </Show>
        <Show when={view()?.waybill_missing && !voided()}>
          <Button
            variant="ghost"
            testid="boxtal-dhl-refetch-waybill"
            disabled={refetching()}
            onClick={() => void refetchWaybill()}
          >
            {refetching() ? tr("Asking DHL…") : tr("Re-fetch waybill")}
          </Button>
        </Show>
      </div>

      <header class="border-b border-border-subtle px-5 py-4">
        <div class="flex flex-wrap items-center gap-2">
          <DhlMark />
          <span class="text-[11px] text-text-tertiary" data-testid="boxtal-dhl-seller">
            {tr("direct")}
          </span>
          <Show when={view()?.service}>
            <span class="text-[11px] text-text-tertiary">·</span>
            <span
              class="text-[12px] text-text-secondary"
              data-testid="boxtal-dhl-service"
              title={view()?.service ?? undefined}
            >
              {readableService({ carrier: "DHL Express", service: view()?.service ?? "" })}
            </span>
          </Show>
          <span class="ml-auto">
            <TrackingStatusBadge status={status()} testid="boxtal-dhl-status" />
          </span>
        </div>
        <h2 class="mt-2 text-[15px] font-semibold text-text">{props.shipment.title}</h2>
        <Show when={awb()}>
          <div class="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px]">
            <span class="text-text-tertiary">{tr("Waybill")}</span>
            <span class="font-mono tabular-nums text-text" data-testid="boxtal-dhl-awb">
              {awb()}
            </span>
            <button
              type="button"
              class="rounded px-1.5 py-0.5 text-[11px] text-text-secondary hover:bg-surface-hover"
              data-testid="boxtal-dhl-awb-copy"
              onClick={() => void copyAwb()}
            >
              {copied() ? tr("Copied") : tr("Copy")}
            </button>
            <Show when={view()?.tracking_url}>
              {(url) => (
                <a
                  href={url()}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-[12px] text-accent hover:underline"
                  data-testid="boxtal-dhl-tracking-link"
                >
                  {tr("Track on dhl.com")}
                </a>
              )}
            </Show>
          </div>
        </Show>
      </header>

      <div class="flex flex-col gap-5 px-5 py-5">
        <Show when={note()}>
          {(n) => (
            <p
              data-testid="boxtal-dhl-note"
              class={n().error ? "text-[12px] text-danger" : "text-[12px] text-text-secondary"}
            >
              {n().text}
            </p>
          )}
        </Show>

        <Show when={claimOpen()}>
          <form
            data-testid="boxtal-dhl-claim-form"
            class="flex flex-wrap items-end gap-2 rounded-lg border border-border-subtle p-3"
            onSubmit={(e) => {
              e.preventDefault()
              void submitClaim()
            }}
          >
            <label class="flex flex-col gap-1 text-[11px] text-text-tertiary">
              {tr("What happened")}
              <select
                class={inputClass}
                value={claimType()}
                data-testid="boxtal-dhl-claim-type"
                onChange={(e) => setClaimType(e.currentTarget.value)}
              >
                <For each={CLAIM_TYPES}>
                  {(t) => <option value={t.value}>{tr(t.label)}</option>}
                </For>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-[11px] text-text-tertiary">
              {tr("Amount")}
              <input
                class={inputClass}
                inputmode="decimal"
                value={claimAmount()}
                data-testid="boxtal-dhl-claim-amount"
                onInput={(e) => setClaimAmount(e.currentTarget.value)}
              />
            </label>
            <Button type="submit" testid="boxtal-dhl-claim-submit">
              {tr("Send for approval")}
            </Button>
          </form>
        </Show>

        <Show when={voided()}>
          <Notice tone="warning" testid="boxtal-dhl-void">
            {tr(
              "Voided in Liaison. Destroy the printed label. DHL bills per your contract for labels that were not used.",
            )}
          </Notice>
        </Show>
        <Show when={view()?.connection_missing}>
          <Notice tone="warning" testid="boxtal-dhl-connection-missing">
            {tr("DHL connection missing: tracking paused")}
          </Notice>
        </Show>
        <Show when={view()?.tracking_paused_until}>
          <Notice tone="muted" testid="boxtal-dhl-paused">
            {tr("Tracking paused until 00:00 UTC (daily DHL allowance used)")}
          </Notice>
        </Show>
        <Show when={read.state === "errored" || (read.state === "ready" && read.latest?.error)}>
          <Notice tone="warning" testid="boxtal-dhl-read-error">
            {read.state === "ready"
              ? (read.latest?.error?.message ?? "")
              : tr("The shipment could not be read. Try again in a minute.")}
          </Notice>
        </Show>
        <Show when={read.state === "pending" || read.state === "unresolved"}>
          <p class="text-[12px] text-text-tertiary" data-testid="boxtal-dhl-loading">
            {tr("Reading the shipment…")}
          </p>
        </Show>

        <Show when={view()}>
          {(v) => (
            <>
              {/* Pieces. */}
              <section class="flex flex-col gap-2" data-testid="boxtal-dhl-pieces">
                <SectionLabel>{tr("Pieces")}</SectionLabel>
                <Show
                  when={v().pieces.length > 0}
                  fallback={<p class="text-[12px] text-text-tertiary">-</p>}
                >
                  <table class="w-full text-[12px]">
                    <thead>
                      <tr class="text-left text-[10.5px] uppercase tracking-wider text-text-tertiary">
                        <th class="py-1 font-medium">{tr("Piece")}</th>
                        <th class="py-1 font-medium">{tr("Size (cm)")}</th>
                        <th class="py-1 text-right font-medium">{tr("Weight")}</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-border-subtle">
                      <For each={v().pieces}>
                        {(p, i) => (
                          <tr data-testid={`boxtal-dhl-piece-${i()}`}>
                            <td class="py-1.5 font-mono tabular-nums text-text">{p.id}</td>
                            <td class="py-1.5 tabular-nums text-text-secondary">
                              {p.dims ? `${p.dims.length}×${p.dims.width}×${p.dims.height}` : "-"}
                            </td>
                            <td class="py-1.5 text-right tabular-nums text-text-secondary">
                              {p.weight == null ? "-" : formatWeight(p.weight)}
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </Show>
              </section>

              {/* Documents: the label stored at create is its only copy. */}
              <section class="flex flex-col gap-2" data-testid="boxtal-dhl-documents">
                <div class="flex items-center justify-between">
                  <SectionLabel>{tr("Documents")}</SectionLabel>
                  <Show when={label() && !voided()}>
                    <Button variant="ghost" testid="boxtal-dhl-print-pack" onClick={printPack}>
                      {tr("Print pack")}
                    </Button>
                  </Show>
                </div>
                <ul class="divide-y divide-border-subtle rounded-lg border border-border-subtle">
                  <li class="flex items-center justify-between gap-3 px-3 py-2">
                    <span class="text-[12.5px] text-text">{tr("Label")}</span>
                    <Show
                      when={label()}
                      fallback={
                        <span class="text-[12px] text-warning" data-testid="boxtal-dhl-no-label">
                          {noLabelText()}
                        </span>
                      }
                    >
                      {(l) => (
                        <Button
                          variant="ghost"
                          testid="boxtal-dhl-doc-label"
                          onClick={() => openFile(l().file_id, "label")}
                        >
                          {tr("Open")}
                        </Button>
                      )}
                    </Show>
                  </li>
                  <Show when={waybill() || v().waybill_missing}>
                    <li class="flex items-center justify-between gap-3 px-3 py-2">
                      <span class="text-[12.5px] text-text">{tr("Waybill")}</span>
                      <Show
                        when={waybill()}
                        fallback={
                          <span class="text-[12px] text-text-tertiary">
                            {tr("Not received from DHL")}
                          </span>
                        }
                      >
                        {(w) => (
                          <Button
                            variant="ghost"
                            testid="boxtal-dhl-doc-waybill"
                            onClick={() => openFile(w().file_id, "waybill")}
                          >
                            {tr("Open")}
                          </Button>
                        )}
                      </Show>
                    </li>
                  </Show>
                  <Show when={v().customs}>
                    <li class="flex items-center justify-between gap-3 px-3 py-2">
                      <span class="text-[12.5px] text-text">
                        {tr("Customs invoice (ours)")}
                        <Show when={props.shipment.attributes.document_number}>
                          <span class="ml-1.5 font-mono text-[11.5px] text-text-tertiary">
                            {props.shipment.attributes.document_number}
                          </span>
                        </Show>
                      </span>
                      <Show
                        when={packInvoice()}
                        fallback={
                          <span class="text-[11.5px] text-text-tertiary">
                            {tr("In the print pack")}
                          </span>
                        }
                      >
                        {(inv) => (
                          <Button
                            variant="ghost"
                            testid="boxtal-dhl-doc-invoice"
                            onClick={() => openFile(inv().file_id, "invoice")}
                          >
                            {tr("Open ({{copies}} copies)", { copies: inv().copies })}
                          </Button>
                        )}
                      </Show>
                    </li>
                  </Show>
                </ul>
              </section>

              {/* Customs, terms, pickup. */}
              <dl class="grid grid-cols-2 gap-x-6 gap-y-4" data-testid="boxtal-dhl-terms">
                <Show when={v().customs}>
                  {(c) => (
                    <div class="col-span-2">
                      <Row label={tr("Customs")} testid="boxtal-dhl-customs">
                        {c().electronic
                          ? tr("Sent electronically (Paperless Trade)")
                          : tr("Paper copies required: {{count}} in the print pack", {
                              count: c().paper_copies ?? 3,
                            })}
                        <Show when={!c().electronic && c().reason}>
                          <span class="block text-[11.5px] text-text-tertiary">
                            {tr(c().reason ?? "")}
                          </span>
                        </Show>
                      </Row>
                    </div>
                  )}
                </Show>
                <Show when={v().terms}>
                  {(t) => (
                    <>
                      <Row label={tr("Incoterm")} testid="boxtal-dhl-incoterm">
                        {t().incoterm}
                        <Show when={t().incoterm === "DDP"}>
                          <span class="block text-[11.5px] text-text-tertiary">
                            {tr("Duties billed to your DHL account")}
                          </span>
                        </Show>
                      </Row>
                      <Row label={tr("Insurance")} testid="boxtal-dhl-insurance">
                        {(() => {
                          const iv = t().insured_value
                          return iv
                            ? tr("Insured for {{amount}}", {
                                amount: formatAmount(iv.value, iv.currency),
                              })
                            : tr("Not insured")
                        })()}
                      </Row>
                    </>
                  )}
                </Show>
                <Show when={v().pickup}>
                  {(p) => (
                    <div class="col-span-2">
                      <Row label={tr("Pickup")} testid="boxtal-dhl-pickup">
                        {p().state === "booked"
                          ? p().dcn
                            ? tr("Pickup booked for {{date}} (ref {{dcn}})", {
                                date: formatDay(p().date),
                                dcn: p().dcn ?? "",
                              })
                            : tr("Pickup booked for {{date}}", { date: formatDay(p().date) })
                          : p().state === "daily"
                            ? tr("Daily pickup")
                            : p().state === "failed"
                              ? tr("Pickup booking failed: book it in MyDHL+")
                              : tr("Pickup cancelled")}
                      </Row>
                    </div>
                  )}
                </Show>
              </dl>

              <Show when={v().warnings.length > 0}>
                <section class="flex flex-col gap-1.5" data-testid="boxtal-dhl-warnings">
                  <SectionLabel>{tr("DHL warnings")}</SectionLabel>
                  <ul class="flex flex-col gap-1">
                    <For each={v().warnings}>
                      {(w) => (
                        <li class="flex items-start gap-2 text-[12px] text-text-secondary">
                          <Badge tone="warning">!</Badge>
                          <span>{w}</span>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
              </Show>

              {/* Tracking, newest first. */}
              <section class="flex flex-col gap-2.5" data-testid="boxtal-dhl-tracking">
                <SectionLabel>{tr("Tracking")}</SectionLabel>
                <Show
                  when={v().events.length > 0}
                  fallback={
                    <p class="text-[12px] text-text-tertiary" data-testid="boxtal-dhl-no-scan">
                      {tr("No DHL scan yet")}
                    </p>
                  }
                >
                  <ol class="flex flex-col">
                    <For each={v().events}>
                      {(ev, i) => (
                        <li
                          data-testid={`boxtal-dhl-event-${i()}`}
                          class="relative flex gap-3 pb-4 pl-4 last:pb-0"
                        >
                          <span
                            class={
                              i() === 0
                                ? "absolute left-0 top-1 h-1.5 w-1.5 rounded-full bg-accent"
                                : "absolute left-0 top-1 h-1.5 w-1.5 rounded-full bg-border-strong"
                            }
                          />
                          <Show when={i() < v().events.length - 1}>
                            <span class="absolute left-[2.5px] top-2.5 h-full w-px bg-border-subtle" />
                          </Show>
                          <div class="flex flex-1 flex-col gap-0.5">
                            <span class="text-[12.5px] text-text">
                              {ev.label ?? ev.status ?? tr("Update")}
                            </span>
                            <span class="text-[11px] text-text-tertiary" title={ev.at ?? undefined}>
                              {formatScanWhen(ev.at)}
                              <Show when={scanRelative(ev.at)}>{(r) => <span> · {r()}</span>}</Show>
                            </span>
                          </div>
                        </li>
                      )}
                    </For>
                  </ol>
                </Show>
                <Show when={v().last_checked_at}>
                  <p class="text-[11px] text-text-tertiary" data-testid="boxtal-dhl-checked">
                    {v().next_check_at
                      ? tr("Last checked {{last}}, next check about {{next}}", {
                          last: formatWhen(v().last_checked_at),
                          next: formatWhen(v().next_check_at),
                        })
                      : tr("Last checked {{last}}", { last: formatWhen(v().last_checked_at) })}
                  </p>
                </Show>
              </section>
            </>
          )}
        </Show>
      </div>

      <ConfirmDialog
        open={askCancel()}
        title={tr("Void this DHL label?")}
        body={tr(
          "DHL has no cancel: the label is voided in Liaison and you destroy the printed copy. DHL bills per your contract for labels that were not used. A person approves the void first.",
        )}
        confirmLabel={tr("Void label")}
        danger
        testid="boxtal-dhl-void-confirm"
        cancelTestid="boxtal-dhl-void-dismiss"
        onCancel={() => setAskCancel(false)}
        onConfirm={() => void cancel()}
      />
    </div>
  )
}
