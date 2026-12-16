// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DhlOptionsSettings: the DHL Express options, last block of the settings page's "Carriers"
// section. Nothing at all, not even the heading, while DHL is not connected. One topic
// per block, each with its own Save that sends ONLY its keys through `settings_dhl_set` (a block
// never rewrites another block's settings), the default stated in words and each switch's
// consequence in one line: duties (DAP unless a country is picked for DDP), insurance, pickup,
// customs identity, returns (Import Express) and, while Boxtal is connected too, whether DHL
// Express offers sold by Boxtal show beside DHL Express direct. The form ends in
// `pb-dock-runway`: a long form ending in actions keeps its last Save above the chat dock.

import { app, hostLocale } from "@liaison/host"
import { type Component, createMemo, createSignal, For, type JSX, Show } from "solid-js"
import { countryName } from "./country"
import { tr } from "./i18n"
import { ISO_COUNTRIES } from "./iso-countries"

type Insurance = { mode: "off" | "above_threshold"; threshold: number; currency: string }

interface DhlValues {
  dhl_pickup_mode: "book_automatically" | "regular_daily"
  dhl_pickup_close_time: string
  dhl_pickup_location: string | null
  dhl_ddp_markets: string[]
  dhl_insurance: Insurance
  dhl_import_express_enabled: boolean
  shipper_eori: string | null
  dhl_sdt_numbers: Record<string, string>
}

interface Loaded {
  values: DhlValues
  eoriProposal: string | null
  origin: string | null
  /** The Boxtal policy switch: null while Boxtal is not connected (nothing to choose). */
  policy: { show: boolean; canChange: boolean } | null
}

const DEFAULTS: DhlValues = {
  dhl_pickup_mode: "book_automatically",
  dhl_pickup_close_time: "18:00",
  dhl_pickup_location: null,
  dhl_ddp_markets: [],
  dhl_insurance: { mode: "off", threshold: 0, currency: "EUR" },
  dhl_import_express_enabled: false,
  shipper_eori: null,
  dhl_sdt_numbers: {},
}

const LOCATION_MAX = 80
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

function field(obj: unknown, key: string): unknown {
  return typeof obj === "object" && obj !== null ? Reflect.get(obj, key) : undefined
}

function textOrNull(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null
}

/** The tool's effective values (`settings_dhl_get` already resolves defaults). */
function valuesOf(raw: unknown): DhlValues {
  const v = field(raw, "values")
  const pick = <K extends keyof DhlValues>(k: K): DhlValues[K] => {
    const x = field(v, k)
    return x === undefined || x === null ? DEFAULTS[k] : (x as DhlValues[K])
  }
  return {
    dhl_pickup_mode: pick("dhl_pickup_mode"),
    dhl_pickup_close_time: pick("dhl_pickup_close_time"),
    dhl_pickup_location: textOrNull(field(v, "dhl_pickup_location")),
    dhl_ddp_markets: pick("dhl_ddp_markets"),
    dhl_insurance: pick("dhl_insurance"),
    dhl_import_express_enabled: pick("dhl_import_express_enabled"),
    shipper_eori: textOrNull(field(v, "shipper_eori")),
    dhl_sdt_numbers: pick("dhl_sdt_numbers"),
  }
}

/** The status read refused this person (no `shipping:admin:connection`): an admin manages DHL. */
const ADMIN_ONLY = "admin_only" as const

async function load(): Promise<Loaded | typeof ADMIN_ONLY | null> {
  let refusedForScope = false
  const status: unknown = await app.invokeTool("dhl_connection_status", {}).catch((err) => {
    refusedForScope = field(err, "status") === 403
    return null
  })
  if (refusedForScope) return ADMIN_ONLY
  // Not connected (the `{error}` answer) or unreadable: no options to show.
  if (typeof field(status, "account_hint") !== "string") return null
  const boxtal = field(status, "boxtal_connected") === true
  const [dhl, sender, policy] = await Promise.all([
    app.invokeTool("settings_dhl_get", {}),
    app.invokeTool("settings_sender_address_get", {}).catch(() => null),
    boxtal ? app.invokeTool("settings_carrier_policy_get", {}).catch(() => null) : null,
  ])
  const origin = field(field(sender, "sender"), "countryIsoCode")
  const proposal = field(dhl, "shipper_eori_proposal")
  return {
    values: valuesOf(dhl),
    eoriProposal: typeof proposal === "string" ? proposal : null,
    origin: typeof origin === "string" && origin ? origin.toUpperCase() : null,
    policy:
      policy === null
        ? null
        : {
            show: field(policy, "show_boxtal_dhl") === true,
            canChange: field(policy, "can_change") === true,
          },
  }
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : tr("try again")
}

const inputClass =
  "rounded-md border border-border-subtle bg-surface px-2 py-1 text-[12.5px] text-text placeholder:text-text-tertiary focus:border-accent focus:outline-none"

/** One topic with its own Save, inline confirmation and refusal. */
const Block: Component<{
  id: string
  title: string
  help: string
  children: JSX.Element
  /** A local refusal (nothing is sent), else null. */
  invalid?: () => string | null
  save: () => Promise<unknown>
}> = (props) => {
  const [busy, setBusy] = createSignal(false)
  const [saved, setSaved] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  async function onSave(): Promise<void> {
    const local = props.invalid?.() ?? null
    setSaved(false)
    if (local) {
      setError(local)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await props.save()
      setSaved(true)
    } catch (err) {
      setError(tr("Could not save: {{reason}}", { reason: errorText(err) }))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      data-testid={`boxtal-dhl-options-${props.id}`}
      aria-labelledby={`boxtal-dhl-options-${props.id}-title`}
      class="flex flex-col gap-2 rounded-md border border-border-subtle px-4 py-3"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="flex flex-col gap-0.5">
          <h4 id={`boxtal-dhl-options-${props.id}-title`} class="text-[13px] font-medium text-text">
            {props.title}
          </h4>
          <p class="text-[12px] text-text-secondary">{props.help}</p>
        </div>
        <button
          type="button"
          data-testid={`boxtal-dhl-options-${props.id}-save`}
          disabled={busy()}
          onClick={() => void onSave()}
          class="shrink-0 rounded-md border border-border-subtle px-2.5 py-1 text-[12px] font-medium text-text hover:bg-surface-hover disabled:opacity-60"
        >
          {busy() ? tr("Saving…") : tr("Save")}
        </button>
      </div>
      {props.children}
      <Show when={error()}>
        {(msg) => (
          <p
            role="alert"
            data-testid={`boxtal-dhl-options-${props.id}-error`}
            class="text-[12px] text-warning"
          >
            {msg()}
          </p>
        )}
      </Show>
      <Show when={saved() && !error()}>
        <p
          role="status"
          data-testid={`boxtal-dhl-options-${props.id}-saved`}
          class="text-[12px] text-success"
        >
          {tr("Saved")}
        </p>
      </Show>
    </section>
  )
}

const setDhl = (patch: Record<string, unknown>) => app.invokeTool("settings_dhl_set", patch)

const DutiesBlock: Component<{ initial: string[]; origin: string | null; locale: string }> = (
  props,
) => {
  const [markets, setMarkets] = createSignal<string[]>([...props.initial])
  const [query, setQuery] = createSignal("")
  const [refusal, setRefusal] = createSignal<string | null>(null)
  const name = (code: string) => countryName(code, props.locale)
  const matches = createMemo(() => {
    const q = query().trim().toLowerCase()
    if (!q) return []
    return ISO_COUNTRIES.filter(
      (c) => !markets().includes(c) && (c.toLowerCase() === q || name(c).toLowerCase().includes(q)),
    ).slice(0, 8)
  })
  function add(code: string): void {
    if (code === props.origin) {
      setRefusal(
        tr("{{country}} is where you ship from: DDP applies to the countries you ship to", {
          country: name(code),
        }),
      )
      return
    }
    setRefusal(null)
    setMarkets([...markets(), code].sort())
    setQuery("")
  }
  return (
    <Block
      id="duties"
      title={tr("Duties and taxes")}
      help={tr(
        "By default the recipient pays duties and taxes on delivery (DAP). Pick the countries where you pay them instead (DDP).",
      )}
      save={() => setDhl({ dhl_ddp_markets: markets() })}
    >
      <span class="text-[12.5px] text-text">{tr("Paid by you (DDP) for:")}</span>
      <Show
        when={markets().length > 0}
        fallback={
          <span data-testid="boxtal-dhl-options-duties-none" class="text-[12px] text-text-tertiary">
            {tr("No country: the recipient pays everywhere (DAP)")}
          </span>
        }
      >
        <ul class="flex flex-wrap gap-1.5" aria-label={tr("Countries where you pay duties")}>
          <For each={markets()}>
            {(code) => (
              <li
                data-testid={`boxtal-dhl-options-ddp-${code}`}
                class="inline-flex items-center gap-1 rounded-full border border-border-subtle px-2 py-0.5 text-[12px] text-text"
              >
                {name(code)}
                <button
                  type="button"
                  aria-label={tr("Remove {{country}}", { country: name(code) })}
                  onClick={() => setMarkets(markets().filter((c) => c !== code))}
                  class="text-text-tertiary hover:text-text"
                >
                  ×
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <input
        type="search"
        data-testid="boxtal-dhl-options-ddp-search"
        aria-label={tr("Add a country")}
        placeholder={tr("Add a country")}
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
        class={`${inputClass} max-w-xs`}
      />
      <Show when={matches().length > 0}>
        <div class="flex flex-wrap gap-1.5">
          <For each={matches()}>
            {(code) => (
              <button
                type="button"
                data-testid={`boxtal-dhl-options-ddp-add-${code}`}
                onClick={() => add(code)}
                class="rounded-full border border-dashed border-border-subtle px-2 py-0.5 text-[12px] text-text-secondary hover:border-accent hover:text-text"
              >
                {tr("Add {{country}}", { country: name(code) })}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={refusal()}>
        {(msg) => (
          <p
            role="alert"
            data-testid="boxtal-dhl-options-ddp-refused"
            class="text-[12px] text-warning"
          >
            {msg()}
          </p>
        )}
      </Show>
      <p class="text-[12px] text-text-tertiary">
        {tr(
          "DDP needs DHL to bill duties and taxes to your DHL account: ask your DHL account manager.",
        )}
      </p>
    </Block>
  )
}

const InsuranceBlock: Component<{ initial: Insurance }> = (props) => {
  const [mode, setMode] = createSignal(props.initial.mode)
  const [amount, setAmount] = createSignal(
    props.initial.mode === "above_threshold" ? String(props.initial.threshold) : "",
  )
  const [currency, setCurrency] = createSignal(
    props.initial.mode === "above_threshold" ? props.initial.currency : "",
  )
  const invalid = (): string | null => {
    if (mode() === "off") return null
    const n = Number(amount().replace(",", "."))
    if (amount().trim() === "" || !Number.isFinite(n) || n < 0) {
      return tr("Enter an amount of 0 or more")
    }
    if (!/^[A-Za-z]{3}$/.test(currency().trim())) {
      return tr("Enter the currency, a 3-letter code such as EUR")
    }
    return null
  }
  return (
    <Block
      id="insurance"
      title={tr("Insurance")}
      help={tr("Off by default. Each draft can still change it for its own shipment.")}
      invalid={invalid}
      save={() =>
        setDhl({
          dhl_insurance:
            mode() === "off"
              ? { mode: "off" }
              : {
                  mode: "above_threshold",
                  threshold: Number(amount().replace(",", ".")),
                  currency: currency().trim().toUpperCase(),
                },
        })
      }
    >
      <fieldset class="flex flex-col gap-1.5">
        <legend class="sr-only">{tr("Insurance")}</legend>
        <label class="flex items-center gap-2 text-[12.5px] text-text">
          <input
            type="radio"
            name="boxtal-dhl-insurance"
            checked={mode() === "off"}
            onChange={() => setMode("off")}
          />
          {tr("Off")}
        </label>
        <label class="flex flex-wrap items-center gap-2 text-[12.5px] text-text">
          <input
            type="radio"
            name="boxtal-dhl-insurance"
            data-testid="boxtal-dhl-options-insurance-on"
            checked={mode() === "above_threshold"}
            onChange={() => setMode("above_threshold")}
          />
          {tr("Insure shipments worth at least")}
          <input
            type="text"
            inputmode="decimal"
            data-testid="boxtal-dhl-options-insurance-amount"
            aria-label={tr("Amount")}
            value={amount()}
            onInput={(e) => {
              setAmount(e.currentTarget.value)
              setMode("above_threshold")
            }}
            class={`${inputClass} w-24 tabular-nums`}
          />
          <input
            type="text"
            data-testid="boxtal-dhl-options-insurance-currency"
            aria-label={tr("Currency")}
            placeholder="EUR"
            maxLength={3}
            value={currency()}
            onInput={(e) => {
              setCurrency(e.currentTarget.value.toUpperCase())
              setMode("above_threshold")
            }}
            class={`${inputClass} w-16 uppercase`}
          />
        </label>
      </fieldset>
    </Block>
  )
}

const PickupBlock: Component<{ values: DhlValues }> = (props) => {
  const [mode, setMode] = createSignal(props.values.dhl_pickup_mode)
  const [close, setClose] = createSignal(props.values.dhl_pickup_close_time)
  const [location, setLocation] = createSignal(props.values.dhl_pickup_location ?? "")
  const invalid = (): string | null => {
    if (!TIME_RE.test(close().trim())) return tr("Enter a closing time from 00:00 to 23:59")
    if (location().trim().length > LOCATION_MAX) {
      return tr("The pickup place is at most {{max}} characters", { max: LOCATION_MAX })
    }
    return null
  }
  return (
    <Block
      id="pickup"
      title={tr("Pickup")}
      help={tr("By default a DHL pickup is booked with the first label of the day.")}
      invalid={invalid}
      save={() =>
        setDhl({
          dhl_pickup_mode: mode(),
          dhl_pickup_close_time: close().trim(),
          dhl_pickup_location: location().trim(),
        })
      }
    >
      <fieldset class="flex flex-col gap-1.5">
        <legend class="sr-only">{tr("Pickup")}</legend>
        <label class="flex items-center gap-2 text-[12.5px] text-text">
          <input
            type="radio"
            name="boxtal-dhl-pickup"
            checked={mode() === "book_automatically"}
            onChange={() => setMode("book_automatically")}
          />
          {tr("Book a DHL pickup with the first label of the day")}
        </label>
        <label class="flex items-center gap-2 text-[12.5px] text-text">
          <input
            type="radio"
            name="boxtal-dhl-pickup"
            data-testid="boxtal-dhl-options-pickup-regular"
            checked={mode() === "regular_daily"}
            onChange={() => setMode("regular_daily")}
          />
          {tr("We have a regular daily DHL pickup")}
        </label>
      </fieldset>
      <div class="flex flex-wrap items-end gap-3">
        <label class="flex flex-col gap-1 text-[12px] text-text-secondary">
          {tr("Closing time (HH:MM)")}
          <input
            type="text"
            inputmode="numeric"
            data-testid="boxtal-dhl-options-pickup-close"
            value={close()}
            onInput={(e) => setClose(e.currentTarget.value)}
            class={`${inputClass} w-20 tabular-nums`}
          />
        </label>
        <label class="flex min-w-0 flex-1 flex-col gap-1 text-[12px] text-text-secondary">
          <span class="flex justify-between gap-2">
            {tr("Where the driver collects (optional)")}
            <span
              data-testid="boxtal-dhl-options-pickup-count"
              class={`tabular-nums ${location().trim().length > LOCATION_MAX ? "text-warning" : ""}`}
            >
              {location().trim().length}/{LOCATION_MAX}
            </span>
          </span>
          <input
            type="text"
            data-testid="boxtal-dhl-options-pickup-location"
            placeholder={tr("e.g. Reception, building B")}
            value={location()}
            onInput={(e) => setLocation(e.currentTarget.value)}
            class={inputClass}
          />
        </label>
      </div>
    </Block>
  )
}

const CustomsBlock: Component<{ values: DhlValues; proposal: string | null; locale: string }> = (
  props,
) => {
  const [eori, setEori] = createSignal(props.values.shipper_eori ?? "")
  const [rows, setRows] = createSignal(
    Object.entries(props.values.dhl_sdt_numbers).map(([country, number]) => ({ country, number })),
  )
  const invalid = (): string | null => {
    for (const r of rows()) {
      if (r.number.trim() === "") continue
      if (!/^[A-Za-z]{2}$/.test(r.country.trim())) {
        return tr("Each SDT number needs its 2-letter country code")
      }
    }
    return null
  }
  const setRow = (i: number, patch: Partial<{ country: string; number: string }>) =>
    setRows(rows().map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <Block
      id="customs"
      title={tr("Customs identity")}
      help={tr("Printed on the customs documents of your exports.")}
      invalid={invalid}
      save={() => {
        const numbers: Record<string, string> = {}
        for (const r of rows()) {
          if (r.number.trim()) numbers[r.country.trim().toUpperCase()] = r.number.trim()
        }
        return setDhl({ shipper_eori: eori().trim(), dhl_sdt_numbers: numbers })
      }}
    >
      <label class="flex flex-col gap-1 text-[12px] text-text-secondary">
        {tr("Shipper EORI number")}
        <input
          type="text"
          data-testid="boxtal-dhl-options-eori"
          value={eori()}
          onInput={(e) => setEori(e.currentTarget.value)}
          class={`${inputClass} max-w-xs uppercase`}
        />
      </label>
      <Show when={props.proposal && eori().trim() === "" ? props.proposal : null}>
        {(proposal) => (
          <p
            data-testid="boxtal-dhl-options-eori-proposal"
            class="flex flex-wrap items-center gap-2 text-[12px] text-text-secondary"
          >
            {tr("Suggested from your invoicing profile: {{eori}}", { eori: proposal() })}
            <button
              type="button"
              data-testid="boxtal-dhl-options-eori-use"
              onClick={() => setEori(proposal())}
              class="rounded border border-border-subtle px-1.5 text-[12px] text-text hover:bg-surface-hover"
            >
              {tr("Use it")}
            </button>
            <span class="text-text-tertiary">{tr("Saved only when you press Save")}</span>
          </p>
        )}
      </Show>
      <div class="flex flex-col gap-1.5">
        <span class="text-[12px] text-text-secondary">
          {tr("Simplified duty and tax numbers (SDT), per destination country")}
        </span>
        <For each={rows()}>
          {(row, i) => (
            <div class="flex items-center gap-2">
              <input
                type="text"
                aria-label={tr("Country code")}
                placeholder="GB"
                maxLength={2}
                value={row.country}
                onInput={(e) => setRow(i(), { country: e.currentTarget.value.toUpperCase() })}
                class={`${inputClass} w-14 uppercase`}
              />
              <span class="w-28 truncate text-[12px] text-text-tertiary">
                {/^[A-Za-z]{2}$/.test(row.country) ? countryName(row.country, props.locale) : ""}
              </span>
              <input
                type="text"
                aria-label={tr("SDT number")}
                value={row.number}
                onInput={(e) => setRow(i(), { number: e.currentTarget.value })}
                class={`${inputClass} min-w-0 flex-1`}
              />
              <button
                type="button"
                aria-label={tr("Remove this number")}
                onClick={() => setRows(rows().filter((_, j) => j !== i()))}
                class="text-text-tertiary hover:text-text"
              >
                ×
              </button>
            </div>
          )}
        </For>
        <button
          type="button"
          data-testid="boxtal-dhl-options-sdt-add"
          onClick={() => setRows([...rows(), { country: "", number: "" }])}
          class="self-start text-[12px] text-accent hover:underline"
        >
          {tr("Add an SDT number")}
        </button>
      </div>
    </Block>
  )
}

const Switch: Component<{
  testid: string
  labelId: string
  checked: boolean
  disabled?: boolean
  onToggle: () => void
}> = (props) => (
  <button
    type="button"
    role="switch"
    data-testid={props.testid}
    aria-labelledby={props.labelId}
    aria-checked={props.checked}
    disabled={props.disabled}
    onClick={() => props.onToggle()}
    class={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 ${props.checked ? "bg-accent" : "bg-border"}`}
  >
    <span
      class={`inline-block h-4 w-4 rounded-full bg-surface shadow transition-transform ${props.checked ? "translate-x-4" : "translate-x-0.5"}`}
    />
  </button>
)

/** Returns: the Import Express switch applies at once, like "Carriers in quotes" below it. */
const ReturnsBlock: Component<{ initial: boolean }> = (props) => {
  const [on, setOn] = createSignal(props.initial)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  async function toggle(): Promise<void> {
    const next = !on()
    setOn(next)
    setBusy(true)
    setError(null)
    try {
      await setDhl({ dhl_import_express_enabled: next })
    } catch (err) {
      setOn(!next)
      setError(tr("Could not save: {{reason}}", { reason: errorText(err) }))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      data-testid="boxtal-dhl-options-returns"
      aria-labelledby="boxtal-dhl-options-returns-title"
      class="flex flex-col gap-2 rounded-md border border-border-subtle px-4 py-3"
    >
      <div class="flex flex-col gap-0.5">
        <h4 id="boxtal-dhl-options-returns-title" class="text-[13px] font-medium text-text">
          {tr("Returns")}
        </h4>
        <p class="text-[12px] text-text-secondary">
          {tr("Off by default: DHL return labels need Import Express on your DHL account.")}
        </p>
      </div>
      <div class="flex items-center justify-between gap-3">
        <span id="boxtal-dhl-import-express-label" class="text-[12.5px] text-text">
          {tr("Import Express is enabled on our DHL account")}
        </span>
        <Switch
          testid="boxtal-dhl-options-import-express"
          labelId="boxtal-dhl-import-express-label"
          checked={on()}
          disabled={busy()}
          onToggle={() => void toggle()}
        />
      </div>
      <p class="text-[12px] text-text-tertiary">
        {on()
          ? tr("Return labels can be bought from DHL Express")
          : tr("Return labels are bought from Boxtal only")}
      </p>
      <Show when={error()}>
        {(msg) => (
          <p
            role="alert"
            data-testid="boxtal-dhl-options-returns-error"
            class="text-[12px] text-warning"
          >
            {msg()}
          </p>
        )}
      </Show>
    </section>
  )
}

/** "Show DHL Express offers sold by Boxtal": applies at once, like the card's quote switch. */
const BoxtalDhlSwitch: Component<{ show: boolean; canChange: boolean }> = (props) => {
  const [on, setOn] = createSignal(props.show)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  async function toggle(): Promise<void> {
    const next = !on()
    setOn(next)
    setBusy(true)
    setError(null)
    try {
      await app.invokeTool("settings_carrier_policy_set", { show_boxtal_dhl: next })
    } catch (err) {
      setOn(!next)
      setError(tr("Could not save: {{reason}}", { reason: errorText(err) }))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      data-testid="boxtal-dhl-options-boxtal-dhl"
      class="flex flex-col gap-1 rounded-md border border-border-subtle px-4 py-3"
    >
      <h4 class="text-[13px] font-medium text-text">{tr("Carriers in quotes")}</h4>
      <div class="flex items-center justify-between gap-3">
        <span id="boxtal-dhl-resold-label" class="text-[12.5px] text-text">
          {tr("Show DHL Express offers sold by Boxtal")}
        </span>
        <Switch
          testid="boxtal-dhl-options-boxtal-dhl-toggle"
          labelId="boxtal-dhl-resold-label"
          checked={on()}
          disabled={!props.canChange || busy()}
          onToggle={() => void toggle()}
        />
      </div>
      <p class="text-[12px] text-text-tertiary">
        {on()
          ? tr("Quotes list DHL Express offers sold by Boxtal beside DHL Express direct")
          : tr("Quotes list DHL Express direct only")}
      </p>
      <Show when={!props.canChange}>
        <p
          data-testid="boxtal-dhl-options-boxtal-dhl-locked"
          class="text-[12px] text-text-secondary"
        >
          {tr("Changing this needs the permission to edit shipping settings.")}
        </p>
      </Show>
      <Show when={error()}>
        {(msg) => (
          <p role="alert" class="text-[12px] text-warning">
            {msg()}
          </p>
        )}
      </Show>
    </section>
  )
}

export const DhlOptionsSettings: Component = () => {
  const [read] = app.createResource(load)
  const loaded = (): Loaded | null => {
    const r = read()
    return r && r !== ADMIN_ONLY ? r : null
  }
  const locale = () => hostLocale()
  return (
    <>
      <Show when={read() === ADMIN_ONLY}>
        <p data-testid="boxtal-dhl-options-admin" class="text-[12.5px] text-text-secondary">
          {tr("An admin manages the DHL Express options.")}
        </p>
      </Show>
      <Show when={loaded()}>
        {(l) => (
          <div data-testid="boxtal-dhl-options" class="flex flex-col gap-3 pb-dock-runway">
            <h3 class="text-[14px] font-semibold text-text">{tr("DHL Express options")}</h3>
            <DutiesBlock
              initial={l().values.dhl_ddp_markets}
              origin={l().origin}
              locale={locale()}
            />
            <InsuranceBlock initial={l().values.dhl_insurance} />
            <PickupBlock values={l().values} />
            <CustomsBlock values={l().values} proposal={l().eoriProposal} locale={locale()} />
            <ReturnsBlock initial={l().values.dhl_import_express_enabled} />
            <Show when={l().policy}>
              {(p) => <BoxtalDhlSwitch show={p().show} canChange={p().canChange} />}
            </Show>
          </div>
        )}
      </Show>
    </>
  )
}
