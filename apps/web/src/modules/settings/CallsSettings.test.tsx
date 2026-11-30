// SPDX-License-Identifier: FSL-1.1-ALv2
//
// T2.5 against CH-CALL-SETTINGS (S20): the switch, the health state with its
// reason and the docs link when the media server is down, transcripts by
// default, the link to the one transcription model setting, why transcripts
// are off, and "Phones will not ring" without push credentials.
import { Route, Router } from "@solidjs/router"
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { CallSettingsView } from "~/modules/calls/types"
import { ApiContext } from "~/modules/shell/ApiContext"
import CallsSettings from "./CallsSettings"

function settings(over: Partial<CallSettingsView> = {}): CallSettingsView {
  return {
    available: true,
    reason: null,
    healthReason: null,
    transcription: { available: true, reasons: [] },
    ringing: { apns: true, fcm: true },
    settings: { enabled: true, transcriptionDefault: true },
    ...over,
  }
}

function page(initial: CallSettingsView) {
  let current = initial
  const api = {
    get: vi.fn(async () => current),
    patch: vi.fn(async (_path: string, body: Partial<CallSettingsView["settings"]>) => {
      current = { ...current, settings: { ...current.settings, ...body } }
      return current
    }),
    post: vi.fn(),
  }
  render(() => (
    <Router>
      <Route
        path="/*"
        component={() => (
          <ApiContext.Provider value={api as never}>
            <CallsSettings />
          </ApiContext.Provider>
        )}
      />
    </Router>
  ))
  return api
}

afterEach(() => cleanup())

describe("Settings > Calls", () => {
  it("a healthy server: up, no docs link, the model linked to AI > Models, phones ring", async () => {
    page(settings())
    const health = await screen.findByTestId("calls-settings-health")
    expect(health.getAttribute("data-health")).toBe("ok")
    expect(health.textContent).toContain("The media server is up.")
    expect(screen.queryByTestId("calls-settings-docs")).toBeNull()
    expect(screen.getByTestId("calls-settings-model-link").getAttribute("href")).toBe(
      "/settings/ai-models",
    )
    expect(screen.queryByTestId("calls-settings-no-push")).toBeNull()
    expect(screen.queryByTestId("calls-settings-transcript-reasons")).toBeNull()
  })

  it("a media server down says why and links the docs", async () => {
    page(
      settings({ available: false, reason: "media_server_unhealthy", healthReason: "unreachable" }),
    )
    const health = await screen.findByTestId("calls-settings-health")
    expect(health.getAttribute("data-health")).toBe("media_server_unhealthy")
    expect(health.textContent).toContain("(unreachable)")
    expect(screen.getByTestId("calls-settings-docs").getAttribute("href")).toContain(
      "self-hosting/calls.md",
    )
  })

  it("no media server configured says so and links the docs", async () => {
    page(settings({ available: false, reason: "not_configured" }))
    expect((await screen.findByTestId("calls-settings-health")).textContent).toContain(
      "No media server is set up",
    )
    expect(screen.getByTestId("calls-settings-docs")).toBeTruthy()
  })

  it("a media server without TLS: Calls need a domain with TLS, with the docs link", async () => {
    page(settings({ available: false, reason: "needs_tls" }))
    const health = await screen.findByTestId("calls-settings-health")
    expect(health.getAttribute("data-health")).toBe("needs_tls")
    expect(health.textContent).toContain("Calls need a domain with TLS")
    expect(screen.getByTestId("calls-settings-docs")).toBeTruthy()
  })

  it("no push credentials: Phones will not ring", async () => {
    page(settings({ ringing: { apns: false, fcm: false } }))
    expect((await screen.findByTestId("calls-settings-no-push")).textContent).toContain(
      "Phones will not ring",
    )
  })

  it("lists why transcripts are off: no model, no Knowledge app", async () => {
    page(
      settings({
        transcription: {
          available: false,
          reasons: ["off_by_default", "no_transcription_model", "knowledge_app_off"],
        },
      }),
    )
    await screen.findByTestId("calls-settings-transcript-reasons")
    expect(
      screen.getByTestId("calls-settings-transcript-reason-no_transcription_model"),
    ).toBeTruthy()
    expect(
      screen.getByTestId("calls-settings-transcript-reason-knowledge_app_off").textContent,
    ).toContain("Knowledge app")
    expect(screen.queryByTestId("calls-settings-transcript-reason-off_by_default")).toBeNull()
  })

  it("the switches PATCH the org settings and show what the server answered", async () => {
    const api = page(settings())
    const enabled = await screen.findByTestId("calls-settings-enabled")
    expect(enabled.getAttribute("aria-checked")).toBe("true")
    fireEvent.click(enabled)
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith(
        "/settings/calls",
        { enabled: false },
        expect.anything(),
      ),
    )
    await waitFor(() => expect(enabled.getAttribute("aria-checked")).toBe("false"))
    fireEvent.click(screen.getByTestId("calls-settings-transcription-default"))
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith(
        "/settings/calls",
        { transcriptionDefault: false },
        expect.anything(),
      ),
    )
  })
})
