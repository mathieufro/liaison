// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express card under the Carriers connections:
// nothing while DHL is not connected, the environment named in words (never color alone), the
// account by its last digits, whether the key was checked, today's API allowance and the paused
// state, and the "Enabled for quotes" switch only while Boxtal is connected too. Synthetic data.
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const invoked: Array<{ name: string; args: Record<string, unknown> }> = []
let status: () => unknown = () => ({})
let setResult: () => Promise<unknown> = async () => ({ ok: true })

vi.mock("@liaison/host", () => ({
  hostLocale: () => "en",
  app: {
    createResource: (fetcher: () => Promise<unknown>) => createResource(fetcher),
    invokeTool: async (name: string, args: Record<string, unknown> = {}) => {
      invoked.push({ name, args })
      if (name === "dhl_connection_status") return status()
      if (name === "settings_dhl_set") return setResult()
      throw new Error(`no ${name}`)
    },
  },
}))

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0))
}

const NOW = Date.parse("2026-12-16T10:00:00.000Z")

function connected(over: Record<string, unknown> = {}) {
  return {
    environment: "production",
    account_hint: "ending 6789",
    state: "active",
    state_message: null,
    checked: true,
    last_checked_at: "2026-12-16T08:00:00.000Z",
    quota: { used: 40, per_day: 250, exhausted_until: null, rates_paused: false },
    enabled_for_quotes: true,
    boxtal_connected: false,
    live_shipments: 0,
    warnings: [],
    ...over,
  }
}

async function mount() {
  const { DhlConnectionDetails } = await import("./DhlConnectionDetails")
  render(() => <DhlConnectionDetails now={() => NOW} />)
  await flush()
}

beforeEach(() => {
  invoked.length = 0
  setResult = async () => ({ ok: true })
})
afterEach(() => cleanup())

describe("DhlConnectionDetails", () => {
  it("not connected (the not-connected envelope) -> renders nothing", async () => {
    status = () => ({
      error: { code: "dhl_not_connected", message: "DHL Express is not connected." },
    })
    await mount()
    expect(screen.queryByTestId("boxtal-dhl-card")).toBeNull()
  })

  it("test environment -> a Test badge that says the word, the account by its last digits", async () => {
    status = () => connected({ environment: "test" })
    await mount()
    const badge = screen.getByTestId("boxtal-dhl-card-environment")
    expect(badge.textContent).toBe("Test")
    expect(screen.getByTestId("boxtal-dhl-card-account").textContent).toBe("Account ending 6789")
    expect(screen.getByTestId("boxtal-dhl-card").textContent).not.toMatch(/\d{5,}/)
  })

  it("test environment -> says, inside the DHL card, that test shipments are not tracked", async () => {
    status = () => connected({ environment: "test" })
    await mount()
    const card = screen.getByTestId("boxtal-dhl-card")
    expect(card.contains(screen.getByTestId("boxtal-dhl-card-test-note"))).toBe(true)
    expect(screen.getByTestId("boxtal-dhl-card-test-note").textContent).toBe(
      "Test environment: shipments are not tracked there",
    )
  })

  it("production -> no test note", async () => {
    status = () => connected({ environment: "production" })
    await mount()
    expect(screen.queryByTestId("boxtal-dhl-card-test-note")).toBeNull()
  })

  it("a short account number -> hidden, never shown whole", async () => {
    status = () => connected({ account_hint: "hidden" })
    await mount()
    expect(screen.getByTestId("boxtal-dhl-card-account").textContent).toBe("Account number hidden")
  })

  it("production -> Production, checked 2 h ago, today's usage of the allowance", async () => {
    status = () => connected()
    await mount()
    expect(screen.getByTestId("boxtal-dhl-card-environment").textContent).toBe("Production")
    expect(screen.getByTestId("boxtal-dhl-card-checked").textContent).toBe("Key checked 2 h ago")
    expect(screen.getByTestId("boxtal-dhl-card-usage").textContent).toContain(
      "40 of 250 DHL API calls today",
    )
    const meter = screen.getByRole("meter")
    expect(meter.getAttribute("aria-valuenow")).toBe("40")
    expect(meter.getAttribute("aria-valuemax")).toBe("250")
  })

  it("no ship-from address -> not checked yet, with the reason", async () => {
    status = () => connected({ checked: false })
    await mount()
    expect(screen.getByTestId("boxtal-dhl-card-checked").textContent).toBe(
      "Not checked yet: set the ship-from address; the first quote checks the key",
    )
  })

  it("the kernel marked the key in error -> the error in words, first", async () => {
    status = () => connected({ state: "error", state_message: "DHL refused the account number." })
    await mount()
    expect(screen.getByTestId("boxtal-dhl-card-checked").textContent).toBe(
      "Needs attention: DHL refused the account number.",
    )
  })

  it("quota spent -> rates paused until the resume time, in words", async () => {
    status = () =>
      connected({
        quota: {
          used: 250,
          per_day: 250,
          exhausted_until: "2026-12-17T00:00:00.000Z",
          rates_paused: true,
        },
      })
    await mount()
    expect(screen.getByTestId("boxtal-dhl-card-usage").textContent).toContain(
      "DHL rates paused until 00:00 UTC: today's allowance is used",
    )
  })

  it("DHL alone -> no Enabled for quotes switch", async () => {
    status = () => connected({ boxtal_connected: false })
    await mount()
    expect(screen.queryByRole("switch")).toBeNull()
  })

  it("both connected -> the switch; off sends backends_enabled [boxtal]", async () => {
    status = () => connected({ boxtal_connected: true })
    await mount()
    const toggle = screen.getByRole("switch", { name: "Enabled for quotes" })
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    fireEvent.click(toggle)
    await flush()
    expect(invoked.find((c) => c.name === "settings_dhl_set")?.args).toEqual({
      backends_enabled: ["boxtal"],
    })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
  })

  it("a refused switch write -> back to its state, with the reason", async () => {
    status = () => connected({ boxtal_connected: true })
    setResult = async () => {
      throw new Error("Not allowed")
    }
    await mount()
    const toggle = screen.getByRole("switch", { name: "Enabled for quotes" })
    fireEvent.click(toggle)
    await flush()
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    expect(screen.getByTestId("boxtal-dhl-card-toggle-error").textContent).toContain(
      "Could not save: Not allowed",
    )
  })

  it("live DHL shipments -> what disconnecting does to them", async () => {
    status = () => connected({ live_shipments: 3 })
    await mount()
    expect(screen.getByTestId("boxtal-dhl-card-live").textContent).toBe(
      "3 DHL shipments are in transit: disconnecting pauses their tracking. Nothing is deleted.",
    )
  })
})
