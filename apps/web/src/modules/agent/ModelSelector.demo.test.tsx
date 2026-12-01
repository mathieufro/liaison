// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A DEMO VISITOR WORKSPACE RUNS ON THE DEMO'S ONE MODEL. The composer's model
// control names it and offers nothing to pick (anything picked would be
// answered by the demo's model anyway), never a provider key, and says where a
// choice of models comes from: a workspace of one's own, the same link as
// Settings, Models.
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"
import { parseServedModels, setServedModels } from "~/lib/model-groups"
import { SERVED_MODELS_FIXTURE, SERVED_OPENROUTER_MODEL } from "~/lib/model-groups.fixture"
import { _resetDemoStore } from "~/modules/demo/demo-store"
import { BillingStateTestAccess } from "~/modules/settings/BillingState"
import ModelSelector from "./ModelSelector"

const UNLOCKED = { included: "100", purchased: "50", currency: "EUR" }
const PIN = {
  ...SERVED_OPENROUTER_MODEL,
  key: "openrouter/demo/pin",
  modelId: "openrouter/demo/pin",
  displayName: "Demo model",
}

function brandingWith(registerUrl?: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ data: { demo: registerUrl ? { registerUrl } : {} } }, { status: 200 }),
    ),
  )
}

function serveDemo(demoLocked: boolean) {
  setServedModels(
    parseServedModels(
      demoLocked
        ? { autoModelKey: null, autoResolvedKey: PIN.key, demoLocked: true, models: [PIN] }
        : SERVED_MODELS_FIXTURE,
    ),
  )
}

async function openFixed(): Promise<HTMLElement> {
  const trigger = screen.getByTestId("model-selector-demo-fixed")
  trigger.focus()
  fireEvent.keyDown(trigger, { key: "ArrowDown" })
  return await screen.findByTestId("model-demo-fixed-menu")
}

describe("ModelSelector on a demo visitor workspace", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    _resetDemoStore()
    BillingStateTestAccess.reset()
    setServedModels(null)
  })

  it("names the demo's model, offers no choice and links to a workspace of one's own", async () => {
    brandingWith("https://hosted.example/signup/")
    BillingStateTestAccess.setMode("self_hosted")
    serveDemo(true)
    const onSelect = vi.fn()
    render(() => <ModelSelector balance={UNLOCKED} selectedModelId={null} onSelect={onSelect} />)
    expect(screen.getByTestId("model-selector-label")).toHaveTextContent("Demo model")
    const menu = await openFixed()
    expect(within(menu).getByTestId("model-demo-fixed-name")).toHaveTextContent("Demo model")
    expect(menu).toHaveTextContent("Models are fixed on the demo")
    const link = await within(menu).findByTestId("model-demo-register")
    expect(link.getAttribute("href")).toBe("https://hosted.example/signup/?from=demo")
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link).toHaveTextContent("Create my workspace")
    // Nothing to pick, no reasoning level, and no hint at a key of one's own.
    expect(menu.querySelector("[data-testid^='model-option-']")).toBeNull()
    expect(screen.queryByTestId("reasoning-level-high")).toBeNull()
    expect(menu.textContent ?? "").not.toMatch(/add (a|your)/i)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it("names no link when the box has no signup page", async () => {
    brandingWith()
    serveDemo(true)
    render(() => <ModelSelector balance={UNLOCKED} selectedModelId={null} onSelect={() => {}} />)
    const menu = await openFixed()
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(within(menu).queryByTestId("model-demo-register")).toBeNull()
  })

  it("is the ordinary picker on any other workspace", () => {
    brandingWith("https://hosted.example/signup/")
    serveDemo(false)
    render(() => <ModelSelector balance={UNLOCKED} selectedModelId={null} onSelect={() => {}} />)
    expect(screen.queryByTestId("model-selector-demo-fixed")).toBeNull()
    expect(screen.getByLabelText("Select model")).toBeInTheDocument()
  })
})
