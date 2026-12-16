// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The combined offer picker, rendered in the prep grid:
// one list cheapest first with the seller named while two sellers quoted, the pick names its
// seller, a Boxtal-only row reads and calls exactly as before, a seller that gave no offer is
// disclosed, the keyboard drives the list, and Ship is off with the reason when the shown offer's
// seller cannot buy now. Layout (dock, sticky edge) is Playwright's. Synthetic data only.
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const invoked: Array<{ name: string; args: Record<string, unknown> }> = []
let listResult: () => Record<string, unknown> = () => ({ rows: [] })
let locale = "en"

vi.mock("@liaison/host", () => ({
  currentPath: () => "/shipping/queue/worklist",
  navigate: () => {},
  accessToken: () => null,
  getContext: () => ({ orgId: "org-test" }),
  fetch: () => Promise.reject(new Error("no fetch")),
  hostLocale: () => locale,
  fetchBlob: () => Promise.reject(new Error("no blob")),
  openFile: () => {},
  app: {
    createResource: (fetcher: () => Promise<unknown>) => createResource(fetcher),
    listMyApprovals: () => Promise.resolve([]),
    listDocumentTemplates: () => Promise.resolve([]),
    printDocuments: () => Promise.reject(new Error("no print")),
    opensFiles: () => false,
    openFile: async () => false,
    trackOpenRecord: () => {},
    invokeTool: async (name: string, args: Record<string, unknown> = {}) => {
      invoked.push({ name, args })
      if (name === "prep_list") {
        const base = listResult()
        const rows = (base.rows as Array<{ order_key: string }>) ?? []
        const keys = args.order_keys as string[] | undefined
        return {
          total: rows.length,
          last_sync_at: "2026-12-16T08:00:00.000Z",
          truncated: false,
          last_sync_error: null,
          invoicing_available: true,
          ...base,
          rows: keys ? rows.filter((r) => keys.includes(r.order_key)) : rows,
        }
      }
      if (name === "prep_select_offer") return { ok: true }
      throw new Error(`no ${name}`)
    },
  },
}))

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0))
}

interface Offer {
  carrier: string
  service: string
  currency: string
  offer_code: string
  delivery_date: string | null
  price_ht_minor: number
  price_ttc_minor: number
  is_pickup_point: boolean
  eta_business_days: number | null
  backend?: string
  seller_label?: string
}

function offer(
  code: string,
  carrier: string,
  service: string,
  priceMinor: number,
  extra: Partial<Offer> = {},
): Offer {
  return {
    carrier,
    service,
    currency: "EUR",
    offer_code: code,
    delivery_date: null,
    price_ht_minor: priceMinor,
    price_ttc_minor: Math.round(priceMinor * 1.2),
    is_pickup_point: false,
    eta_business_days: 2,
    ...extra,
  }
}

const BOXTAL_UPS = offer("UPSE-Standard", "UPS", "Standard", 1240)
const BOXTAL_RELAY = offer("MONR-CpourToi", "Mondial Relay", "Point Relais", 540, {
  is_pickup_point: true,
  eta_business_days: 3,
})
const DHL = (extra: Partial<Offer> = {}) =>
  offer("P", "DHL Express", "Express Worldwide", 1890, {
    backend: "dhl_express",
    seller_label: "DHL Express direct",
    eta_business_days: 1,
    ...extra,
  })
const via = (o: Offer): Offer => ({ ...o, backend: "boxtal", seller_label: "via Boxtal" })

function prepRow(key: string, offers: Offer[], quote: Record<string, unknown> = {}) {
  return {
    order_key: key,
    document_ref: `doc-${key}`,
    anchor_kind: "invoice",
    invoice_ref: `INV-${key}`,
    order_name: `#${key}`,
    order_created_at: "2026-12-01T10:00:00Z",
    customer: `Customer ${key}`,
    destination: "US",
    order_tags: [],
    products: "1xAA",
    grand_total_minor: 120000,
    currency: "EUR",
    parcels: [{ width: 20, height: 10, length: 30, weight: 2 }],
    package_count: 1,
    category: "sale",
    status: "to_prepare",
    status_note: null,
    staff_note: null,
    quote: {
      cheapest: offers[0] ?? null,
      alternates: offers.slice(1, 3),
      offers,
      selected_offer_code: null,
      selected: null,
      quoted_at: "2026-12-16T08:00:00Z",
      stale: false,
      ...quote,
    },
    state: "ready",
    excluded: false,
    validated: false,
    invoice: {
      state: "issued",
      document_id: `doc-${key}`,
      number: `INV-${key}`,
      approval_id: null,
      kind: "invoice",
    },
    shipment: null,
    recipient: {
      name: "Ada Client",
      phone: "+12125550100",
      email: "ada@example.com",
      street: "1 Main St",
      city: "New York",
      postalCode: "10001",
      countryIsoCode: "US",
      state: "NY",
      complete: true,
      missing_fields: [],
    },
  }
}

async function grid(rows: unknown[], extra: Record<string, unknown> = {}) {
  listResult = () => ({ rows, ...extra })
  const { PrepGrid } = await import("./PrepGrid")
  render(() => <PrepGrid />)
  await flush()
}

const est = (key: string) => `boxtal-prep-estimate-${key}`
async function openList(key: string) {
  fireEvent.click(screen.getByTestId(`${est(key)}-offer-trigger-button`))
  await flush()
  return screen.getByTestId(`${est(key)}-offer-list`)
}
const optionLabels = (list: HTMLElement) =>
  Array.from(list.querySelectorAll('[role="option"]')).map((o) => o.getAttribute("aria-label"))

beforeEach(() => {
  invoked.length = 0
  locale = "en"
  try {
    localStorage.clear()
  } catch {
    // no storage: the grid falls back to an inert one
  }
})
afterEach(() => cleanup())

describe("two sellers: one list, cheapest first, the seller named", () => {
  it("lists every offer with its seller chip and sends the picked offer's seller", async () => {
    await grid([prepRow("1", [via(BOXTAL_RELAY), via(BOXTAL_UPS), DHL()])])
    const list = await openList("1")
    expect(optionLabels(list)).toEqual([
      "Mondial Relay Point Relais: 5.40 EUR, in 3 days, Relay, via Boxtal",
      "UPS Standard: 12.40 EUR, in 2 days, Home, via Boxtal",
      "DHL Express Express Worldwide: 18.90 EUR, in 1 day, Home, DHL Express direct",
    ])
    expect(screen.getByTestId(`${est("1")}-offer-list-seller-dhl_express:P`).textContent).toBe(
      "DHL Express direct",
    )
    expect(
      screen.getByTestId(`${est("1")}-offer-list-seller-boxtal:UPSE-Standard`).textContent,
    ).toBe("via Boxtal")
    // Cheapest and fastest are tagged once each.
    expect(screen.getAllByTestId(`${est("1")}-offer-list-tag-cheapest`)).toHaveLength(1)
    expect(screen.getAllByTestId(`${est("1")}-offer-list-tag-fastest`)).toHaveLength(1)

    fireEvent.click(screen.getByTestId(`${est("1")}-offer-list-option-dhl_express:P`))
    await flush(8)
    const pick = invoked.find((c) => c.name === "prep_select_offer")
    expect(pick?.args).toEqual({ document_ref: "doc-1", offer_code: "P", backend: "dhl_express" })
  })

  it("the DHL mark's accessible name names the seller", async () => {
    await grid([prepRow("3", [via(BOXTAL_UPS), DHL()])])
    const list = await openList("3")
    const marks = Array.from(list.querySelectorAll('svg[role="img"]')).map((m) =>
      m.getAttribute("aria-label"),
    )
    expect(marks).toContain("DHL, DHL Express direct")
    expect(marks).toContain("UPS, via Boxtal")
  })

  it("the same carrier and service from two sellers: a seller tag follows the mark", async () => {
    const boxtalDhl = via(
      offer("DHLE-ExpressWorldwide", "DHL Express", "Express Worldwide", 1990, {
        eta_business_days: 1,
      }),
    )
    await grid([prepRow("4", [DHL(), boxtalDhl])])
    expect(screen.getByTestId(`${est("4")}-seller-tag`).textContent).toBe("direct")
    // No twin: no tag.
    cleanup()
    await grid([prepRow("5", [via(BOXTAL_UPS), DHL()])])
    expect(screen.queryByTestId(`${est("5")}-seller-tag`)).toBeNull()
  })
})

describe("DHL product names", () => {
  it("read title-cased, with the carrier's full name on the tooltip and in the accessible name", async () => {
    await grid([prepRow("9", [DHL({ service: "EXPRESS WORLDWIDE EU" }), via(BOXTAL_UPS)])])
    const list = await openList("9")
    const option = screen.getByTestId(`${est("9")}-offer-list-option-dhl_express:P`)
    const name = screen.getByTestId(`${est("9")}-offer-list-service-dhl_express:P`)
    expect(name.textContent).toBe("Express Worldwide EU")
    expect(name.getAttribute("title")).toBe("DHL Express EXPRESS WORLDWIDE EU")
    expect(option.getAttribute("aria-label")).toBe(
      "DHL Express Express Worldwide EU: 18.90 EUR, in 1 day, Home, DHL Express direct",
    )
    expect(optionLabels(list)).toContain("UPS Standard: 12.40 EUR, in 2 days, Home, via Boxtal")
  })
})

describe("an offer's accessible name speaks the delivery the line shows", () => {
  // A day far enough ahead to read as a weekday and a date, never "today" or "tomorrow".
  const ahead = new Date()
  ahead.setDate(ahead.getDate() + 9)
  const iso = `${ahead.getFullYear()}-${String(ahead.getMonth() + 1).padStart(2, "0")}-${String(ahead.getDate()).padStart(2, "0")}`
  const dayWords = (loc: string) =>
    `${ahead.toLocaleDateString(loc, { weekday: "short" })}, ${ahead.toLocaleDateString(loc, { day: "numeric", month: "short" })}`
  /** The line's visible delivery words: the option's text minus the name, price and tags. */
  const visibleEta = (option: Element) =>
    option.querySelector("span.flex-wrap > span.whitespace-nowrap")?.textContent ?? null

  it("in English: the delivery day, not the transit days", async () => {
    await grid([prepRow("20", [DHL({ delivery_date: iso }), via(BOXTAL_UPS)])])
    const list = await openList("20")
    const option = screen.getByTestId(`${est("20")}-offer-list-option-dhl_express:P`)
    expect(visibleEta(option)).toBe(dayWords("en"))
    expect(option.getAttribute("aria-label")).toBe(
      `DHL Express Express Worldwide: 18.90 EUR, ${dayWords("en")}, Home, DHL Express direct`,
    )
    for (const label of optionLabels(list)) expect(label).not.toMatch(/\b\d+d\b/)
  })

  it("in French: the same words as the line, in French", async () => {
    locale = "fr"
    await grid([prepRow("21", [DHL({ delivery_date: iso }), via(BOXTAL_UPS)])])
    const list = await openList("21")
    const option = screen.getByTestId(`${est("21")}-offer-list-option-dhl_express:P`)
    expect(visibleEta(option)).toBe(dayWords("fr"))
    expect(option.getAttribute("aria-label")).toBe(
      `DHL Express Express Worldwide: 18.90 EUR, ${dayWords("fr")}, Domicile, DHL Express en direct`,
    )
    expect(optionLabels(list)).toContain(
      "UPS Standard: 12.40 EUR, en 2 jours, Domicile, via Boxtal",
    )
  })
})

describe("one seller (Boxtal only): today's words, order and calls", () => {
  it("no seller chip, no tag after the mark, and the pick sends no backend", async () => {
    await grid([prepRow("10", [BOXTAL_RELAY, BOXTAL_UPS])])
    const list = await openList("10")
    // The option words, in the cached order, with no seller.
    expect(optionLabels(list)).toEqual([
      "Mondial Relay Point Relais: 5.40 EUR, in 3 days, Relay",
      "UPS Standard: 12.40 EUR, in 2 days, Home",
    ])
    expect(list.querySelector('[data-testid*="-seller-"]')).toBeNull()
    expect(screen.queryByTestId(`${est("10")}-seller-tag`)).toBeNull()
    expect(screen.queryByTestId(`${est("10")}-offer-list-disclosure`)).toBeNull()
    fireEvent.click(screen.getByTestId(`${est("10")}-offer-list-option-boxtal:UPSE-Standard`))
    await flush(8)
    const pick = invoked.find((c) => c.name === "prep_select_offer")
    expect(pick?.args).toEqual({ document_ref: "doc-10", offer_code: "UPSE-Standard" })
  })
})

describe("a seller that gave no offer is disclosed", () => {
  it("the footer names it in plain words and the remaining offers stay selectable", async () => {
    await grid([
      prepRow("20", [via(BOXTAL_UPS), via(BOXTAL_RELAY)], {
        backend_errors: [
          {
            backend: "dhl_express",
            code: "carrier_quota",
            message: "DHL Express: 429 Too Many Requests",
          },
        ],
      }),
    ])
    // Closed, the row already says a seller is missing.
    expect(screen.getByTestId(`${est("20")}-disclosure`).textContent).toBe(
      "DHL Express: daily API quota reached",
    )
    await openList("20")
    const footer = screen.getByTestId(`${est("20")}-offer-list-disclosure`)
    expect(footer.textContent).toContain("DHL Express: daily API quota reached")
    expect(footer.textContent).not.toContain("429")
    fireEvent.click(screen.getByTestId(`${est("20")}-offer-list-option-boxtal:MONR-CpourToi`))
    await flush(8)
    expect(invoked.find((c) => c.name === "prep_select_offer")?.args).toMatchObject({
      offer_code: "MONR-CpourToi",
      backend: "boxtal",
    })
  })

  it("an address refusal names the field", async () => {
    await grid([
      prepRow("21", [via(BOXTAL_UPS)], {
        backend_errors: [
          {
            backend: "dhl_express",
            code: "address_refused",
            message: "DHL Express: 420504: the postal code is invalid for the destination",
          },
          { backend: "boxtal", code: "no_offers", message: "Boxtal returned no offer" },
        ],
      }),
    ])
    expect(screen.getByTestId(`${est("21")}-disclosure`).textContent).toBe(
      "DHL Express: refused the address (postal code) (and 1 more)",
    )
  })
})

describe("keyboard", () => {
  it("arrows move, Enter picks, Escape closes and gives focus back to the trigger", async () => {
    await grid([prepRow("30", [via(BOXTAL_RELAY), via(BOXTAL_UPS), DHL()])])
    const trigger = screen.getByTestId(`${est("30")}-offer-trigger-button`)
    fireEvent.keyDown(trigger, { key: "ArrowDown" })
    await flush()
    const list = screen.getByTestId(`${est("30")}-offer-list`)
    expect(document.activeElement).toBe(list)
    const active = () => document.getElementById(list.getAttribute("aria-activedescendant") ?? "")
    // Opens on the shown offer (the cheapest).
    expect(active()?.getAttribute("data-offer-key")).toBe("boxtal:MONR-CpourToi")
    fireEvent.keyDown(list, { key: "ArrowDown" })
    expect(active()?.getAttribute("data-offer-key")).toBe("boxtal:UPSE-Standard")
    // Type-ahead by carrier.
    fireEvent.keyDown(list, { key: "d" })
    expect(active()?.getAttribute("data-offer-key")).toBe("dhl_express:P")
    fireEvent.keyDown(list, { key: "Escape" })
    await flush()
    expect(screen.queryByTestId(`${est("30")}-offer-list`)).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(invoked.some((c) => c.name === "prep_select_offer")).toBe(false)

    fireEvent.keyDown(trigger, { key: "ArrowDown" })
    await flush()
    const again = screen.getByTestId(`${est("30")}-offer-list`)
    fireEvent.keyDown(again, { key: "End" })
    fireEvent.keyDown(again, { key: "Enter" })
    await flush(8)
    expect(invoked.find((c) => c.name === "prep_select_offer")?.args).toMatchObject({
      offer_code: "P",
      backend: "dhl_express",
    })
    expect(screen.queryByTestId(`${est("30")}-offer-list`)).toBeNull()
  })
})

describe("the shown offer's seller cannot buy now", () => {
  it("Ship is off and says why", async () => {
    await grid(
      [
        prepRow("40", [DHL(), via(BOXTAL_UPS)], {
          selected_offer_code: "P",
          selected: DHL(),
          selected_backend: "dhl_express",
        }),
      ],
      { unready_backends: [{ backend: "dhl_express", reason: "not_connected" }] },
    )
    const ship = screen.getByTestId("boxtal-prep-ship-40") as HTMLButtonElement
    expect(ship.disabled).toBe(true)
    expect(ship.title).toBe("DHL Express is not connected: pick another offer")
    expect(screen.getByTestId("boxtal-prep-ship-unready-40").textContent).toBe(
      "DHL Express is not connected: pick another offer",
    )
  })

  it("a ready seller: Ship stays on", async () => {
    await grid([prepRow("41", [via(BOXTAL_UPS), DHL()])])
    const ship = screen.getByTestId("boxtal-prep-ship-41") as HTMLButtonElement
    expect(ship.disabled).toBe(false)
    expect(screen.queryByTestId("boxtal-prep-ship-unready-41")).toBeNull()
  })
})

describe("the popover stays on screen", () => {
  const rect = (top: number, bottom: number) => ({
    top,
    bottom,
    left: 900,
    right: 1000,
    width: 100,
    height: bottom - top,
    x: 900,
    y: top,
    toJSON: () => ({}),
  })
  const scrolled: Element[] = []
  let restore: Array<() => void> = []

  beforeEach(() => {
    scrolled.length = 0
    const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 })
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    restore = [
      () => {
        if (innerHeight) Object.defineProperty(window, "innerHeight", innerHeight)
      },
      () => {
        Element.prototype.scrollIntoView = scroll
      },
    ]
  })
  afterEach(() => {
    for (const r of restore) r()
    vi.restoreAllMocks()
  })

  async function openAt(top: number, bottom: number) {
    const { OfferPopover } = await import("./OfferList")
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect(top, bottom))
    render(() => (
      <OfferPopover
        offers={[via(BOXTAL_RELAY), via(BOXTAL_UPS), DHL()]}
        selectedKey={null}
        testid="pop"
        triggerLabel="Offer"
        triggerTitle="Offer"
        onSelect={() => {}}
      >
        <span>Offer</span>
      </OfferPopover>
    ))
    fireEvent.click(screen.getByTestId("pop-trigger-button"))
    await flush()
    return screen.getByTestId("pop-popover")
  }

  it("a trigger near the bottom opens the list above it, inside the viewport", async () => {
    const pop = await openAt(840, 860)
    expect(pop.getAttribute("data-placement")).toBe("above")
    const top = Number.parseFloat(pop.style.top)
    expect(top).toBeGreaterThanOrEqual(8)
    expect(top).toBeLessThan(840)
  })

  it("a trigger near the top opens below it", async () => {
    const pop = await openAt(100, 120)
    expect(pop.getAttribute("data-placement")).toBe("below")
    expect(pop.style.top).toBe("124px")
  })

  it("the trigger names the list it controls, and arrows scroll the active option into view", async () => {
    await openAt(100, 120)
    const trigger = screen.getByTestId("pop-trigger-button")
    const list = screen.getByTestId("pop-list")
    expect(trigger.getAttribute("aria-controls")).toBe(list.id)
    scrolled.length = 0
    fireEvent.keyDown(list, { key: "ArrowDown" })
    const active = document.getElementById(list.getAttribute("aria-activedescendant") ?? "")
    expect(active).not.toBeNull()
    expect(scrolled).toContain(active)
  })
})
