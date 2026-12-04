// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Deferred tab's "Keep Stripe's rate for this product": remembering a product's rate changes
// the invoicing settings, so a viewer without that access sees the button disabled with the reason,
// and the one-off decision ("Issue with Shopify's tax") stays offered.
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"

let settingsWrite = false

vi.mock("@liaison/host", () => ({
  hostLocale: () => "en",
  navigate: () => {},
  app: {
    invokeTool: async (tool: string) =>
      tool === "viewer_access"
        ? {
            documents_write: true,
            settings_read: true,
            settings_write: settingsWrite,
            approve: false,
          }
        : {
            items: [
              {
                id: "p1",
                status: "awaiting_data",
                reason: "stripe_tax_mismatch",
                order_id: "stripe:in_1",
                order_number: null,
                resolution_options: ["shopify_reported", "as_computed"],
                blocked_on: {
                  kind: "tax_check",
                  stripe_invoice_id: "in_1",
                  lines: [{ product_ref: "prod_PRESS", tax_rate_bp: 550, liaison_rate_bp: 2000 }],
                },
              },
            ],
          },
  },
}))

const { InvoicingDeferred } = await import("./DeferredList")
const { resetViewerAccess } = await import("./access")

afterEach(() => {
  cleanup()
  resetViewerAccess()
})

describe("remembering a Stripe product's rate from the Deferred tab", () => {
  it("is disabled with the reason for a viewer without invoicing settings access", async () => {
    settingsWrite = false
    render(() => <InvoicingDeferred />)
    await waitFor(() =>
      expect(screen.getByTestId("deferred-remember-p1").hasAttribute("disabled")).toBe(true),
    )
    expect(screen.getByTestId("deferred-remember-why-p1").textContent).toContain(
      "invoicing settings",
    )
  })

  it("is offered to a viewer who may change the invoicing settings", async () => {
    settingsWrite = true
    render(() => <InvoicingDeferred />)
    await waitFor(() => expect(screen.getByTestId("deferred-remember-p1")).toBeTruthy())
    await waitFor(() =>
      expect(screen.getByTestId("deferred-remember-p1").hasAttribute("disabled")).toBe(false),
    )
    expect(screen.queryByTestId("deferred-remember-why-p1")).toBeNull()
  })
})
