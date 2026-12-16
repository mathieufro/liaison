// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express options (operator side): nothing
// while DHL is not connected; the defaults in words; each block's Save sends only its own keys;
// local refusals (origin country, amount without currency, a time past 23:59, a place over 80
// characters) send nothing; the EORI proposal is shown, never saved without Save; the Boxtal
// switch only while Boxtal is connected too; both switches apply at once; the form ends in
// pb-dock-runway. Dock coverage of each Save is Playwright's. Synthetic data only.
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const invoked: Array<{ name: string; args: Record<string, unknown> }> = []
let connected = true
let adminScope = true
let boxtal = false
let canChange = true
let dhlSetFails = false
let dhlGet: Record<string, unknown> = {}

vi.mock("@liaison/host", () => ({
  hostLocale: () => "en",
  app: {
    createResource: (fetcher: () => Promise<unknown>) => createResource(fetcher),
    invokeTool: async (name: string, args: Record<string, unknown> = {}) => {
      invoked.push({ name, args })
      if (name === "dhl_connection_status") {
        if (!adminScope) throw Object.assign(new Error("Forbidden"), { status: 403 })
        return connected
          ? { account_hint: "ending 6789", boxtal_connected: boxtal, environment: "test" }
          : { error: { code: "dhl_not_connected", message: "DHL Express is not connected." } }
      }
      if (name === "settings_dhl_get") return dhlGet
      if (name === "settings_sender_address_get") {
        return { sender: { countryIsoCode: "FR" }, missing: [] }
      }
      if (name === "settings_carrier_policy_get")
        return { show_boxtal_dhl: false, can_change: canChange }
      if (name === "settings_dhl_set" && dhlSetFails) throw new Error("Server unavailable")
      if (name === "settings_dhl_set" || name === "settings_carrier_policy_set") return { ok: true }
      throw new Error(`no ${name}`)
    },
  },
}))

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0))
}

const DEFAULT_VALUES = {
  dhl_pickup_mode: "book_automatically",
  dhl_pickup_close_time: "18:00",
  dhl_pickup_location: null,
  dhl_ddp_markets: [],
  dhl_insurance: { mode: "off", threshold: 0, currency: "EUR" },
  dhl_import_express_enabled: false,
  shipper_eori: null,
  dhl_sdt_numbers: {},
}

async function mount() {
  const { DhlOptionsSettings } = await import("./DhlOptionsSettings")
  render(() => <DhlOptionsSettings />)
  await flush()
}

const sets = () => invoked.filter((c) => c.name === "settings_dhl_set").map((c) => c.args)
const input = (testid: string, value: string) =>
  fireEvent.input(screen.getByTestId(testid), { target: { value } })

beforeEach(() => {
  invoked.length = 0
  connected = true
  adminScope = true
  boxtal = false
  canChange = true
  dhlSetFails = false
  dhlGet = { values: DEFAULT_VALUES, shipper_eori_proposal: null, show_boxtal_dhl: false }
})
afterEach(() => cleanup())

describe("DhlOptionsSettings", () => {
  it("without the admin connection scope -> one line saying an admin manages them", async () => {
    adminScope = false
    await mount()
    expect(screen.getByTestId("boxtal-dhl-options-admin").textContent).toBe(
      "An admin manages the DHL Express options.",
    )
    expect(screen.queryByTestId("boxtal-dhl-options")).toBeNull()
    expect(invoked.map((c) => c.name)).toEqual(["dhl_connection_status"])
  })

  it("DHL not connected -> nothing rendered, not even the heading", async () => {
    connected = false
    await mount()
    expect(screen.queryByTestId("boxtal-dhl-options")).toBeNull()
    expect(screen.queryByText("DHL Express options")).toBeNull()
  })

  it("defaults in words: DAP everywhere, insurance off, book automatically 18:00, Import Express off", async () => {
    await mount()
    expect(screen.getByTestId("boxtal-dhl-options-duties-none").textContent).toContain("DAP")
    expect(screen.getByRole("radio", { name: "Off" })).toHaveProperty("checked", true)
    expect(
      screen.getByRole("radio", { name: "Book a DHL pickup with the first label of the day" }),
    ).toHaveProperty("checked", true)
    expect(screen.getByTestId("boxtal-dhl-options-pickup-close")).toHaveProperty("value", "18:00")
    expect(
      screen.getByTestId("boxtal-dhl-options-import-express").getAttribute("aria-checked"),
    ).toBe("false")
  })

  it("add Switzerland to DDP -> one settings_dhl_set with only dhl_ddp_markets", async () => {
    await mount()
    input("boxtal-dhl-options-ddp-search", "Switz")
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-ddp-add-CH"))
    expect(screen.getByTestId("boxtal-dhl-options-ddp-CH").textContent).toContain("Switzerland")
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-duties-save"))
    await flush()
    expect(sets()).toEqual([{ dhl_ddp_markets: ["CH"] }])
    expect(screen.getByTestId("boxtal-dhl-options-duties-saved").textContent).toBe("Saved")
  })

  it("the origin country is refused inline, nothing sent", async () => {
    await mount()
    input("boxtal-dhl-options-ddp-search", "France")
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-ddp-add-FR"))
    expect(screen.getByTestId("boxtal-dhl-options-ddp-refused").textContent).toContain(
      "France is where you ship from",
    )
    expect(screen.queryByTestId("boxtal-dhl-options-ddp-FR")).toBeNull()
    expect(sets()).toEqual([])
  })

  it("an insured amount without a currency is refused, nothing sent", async () => {
    await mount()
    input("boxtal-dhl-options-insurance-amount", "500")
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-insurance-save"))
    await flush()
    expect(screen.getByTestId("boxtal-dhl-options-insurance-error").textContent).toContain(
      "3-letter code",
    )
    expect(sets()).toEqual([])
    input("boxtal-dhl-options-insurance-currency", "eur")
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-insurance-save"))
    await flush()
    expect(sets()).toEqual([
      { dhl_insurance: { mode: "above_threshold", threshold: 500, currency: "EUR" } },
    ])
  })

  it("24:00 is refused inline, nothing sent", async () => {
    await mount()
    input("boxtal-dhl-options-pickup-close", "24:00")
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-pickup-save"))
    await flush()
    expect(screen.getByTestId("boxtal-dhl-options-pickup-error").textContent).toContain("23:59")
    expect(sets()).toEqual([])
  })

  it("a pickup place of 81 characters is counted and refused, nothing sent", async () => {
    await mount()
    input("boxtal-dhl-options-pickup-location", "x".repeat(81))
    expect(screen.getByTestId("boxtal-dhl-options-pickup-count").textContent).toBe("81/80")
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-pickup-save"))
    await flush()
    expect(screen.getByTestId("boxtal-dhl-options-pickup-error").textContent).toContain("80")
    expect(sets()).toEqual([])
  })

  it("the pickup block's Save sends only the pickup keys", async () => {
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-pickup-regular"))
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-pickup-save"))
    await flush()
    expect(sets()).toEqual([
      { dhl_pickup_mode: "regular_daily", dhl_pickup_close_time: "18:00", dhl_pickup_location: "" },
    ])
  })

  it("the EORI proposal is shown and only saved on Save", async () => {
    dhlGet = { ...dhlGet, shipper_eori_proposal: "FR12345678901" }
    await mount()
    expect(screen.getByTestId("boxtal-dhl-options-eori-proposal").textContent).toContain(
      "FR12345678901",
    )
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-eori-use"))
    await flush()
    expect(screen.getByTestId("boxtal-dhl-options-eori")).toHaveProperty("value", "FR12345678901")
    expect(sets()).toEqual([])
    fireEvent.click(screen.getByTestId("boxtal-dhl-options-customs-save"))
    await flush()
    expect(sets()).toEqual([{ shipper_eori: "FR12345678901", dhl_sdt_numbers: {} }])
  })

  it("DHL alone -> no Boxtal switch", async () => {
    await mount()
    expect(screen.queryByTestId("boxtal-dhl-options-boxtal-dhl")).toBeNull()
    expect(invoked.some((c) => c.name === "settings_carrier_policy_get")).toBe(false)
  })

  it("both connected -> the switch; on sends settings_carrier_policy_set {show_boxtal_dhl: true}", async () => {
    boxtal = true
    await mount()
    const toggle = screen.getByRole("switch", { name: "Show DHL Express offers sold by Boxtal" })
    fireEvent.click(toggle)
    await flush()
    expect(invoked.find((c) => c.name === "settings_carrier_policy_set")?.args).toEqual({
      show_boxtal_dhl: true,
    })
    expect(toggle.getAttribute("aria-checked")).toBe("true")
  })

  it("without the permission to change it -> the switch is disabled, with the reason", async () => {
    boxtal = true
    canChange = false
    await mount()
    const toggle = screen.getByRole("switch", { name: "Show DHL Express offers sold by Boxtal" })
    expect(toggle).toHaveProperty("disabled", true)
    expect(screen.getByTestId("boxtal-dhl-options-boxtal-dhl-locked").textContent).toContain(
      "permission",
    )
  })

  it("the Import Express switch applies at once, like the quote switch: no Save to press", async () => {
    await mount()
    const toggle = screen.getByRole("switch", {
      name: "Import Express is enabled on our DHL account",
    })
    expect(screen.queryByTestId("boxtal-dhl-options-returns-save")).toBeNull()
    fireEvent.click(toggle)
    await flush()
    expect(sets()).toEqual([{ dhl_import_express_enabled: true }])
    expect(toggle.getAttribute("aria-checked")).toBe("true")
  })

  it("a refused Import Express change flips the switch back and says why", async () => {
    dhlSetFails = true
    await mount()
    const toggle = screen.getByTestId("boxtal-dhl-options-import-express")
    fireEvent.click(toggle)
    await flush()
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    expect(screen.getByTestId("boxtal-dhl-options-returns-error").textContent).toContain(
      "Server unavailable",
    )
  })

  it("the form ends in pb-dock-runway", async () => {
    await mount()
    expect(screen.getByTestId("boxtal-dhl-options").className).toContain("pb-dock-runway")
  })
})
