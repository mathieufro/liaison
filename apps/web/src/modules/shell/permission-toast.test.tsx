// SPDX-License-Identifier: FSL-1.1-ALv2
import { Route, Router } from "@solidjs/router"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { onMount } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiProvider, useApi } from "~/modules/shell/ApiContext"
import { ToastContainer } from "~/modules/shell/Toast"
import { resetToastStore } from "~/modules/shell/toast-store"

function jsonResp(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

// A tiny component that fires a denied POST on mount, exercising the ApiProvider
// 403 handler (which turns a scope-named denial into an actionable toast).
function DeniedTrigger() {
  const api = useApi()
  onMount(() => {
    api.post("/contacts", { name: "x" }).catch(() => {})
  })
  return <ToastContainer />
}

function renderTrigger() {
  render(() => (
    <Router>
      <Route
        path="*"
        component={() => (
          <ApiProvider>
            <DeniedTrigger />
          </ApiProvider>
        )}
      />
    </Router>
  ))
}

describe("permission-denied actionable toast", () => {
  beforeEach(() => {
    resetToastStore()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    resetToastStore()
  })

  it("403 with missingScope shows a scope-named toast with a Request access action that POSTs", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.includes("/scope-requests") && init?.method === "POST") {
        return jsonResp({ data: { id: "req-1", status: "pending" } }, 201)
      }
      // The denied action.
      return jsonResp(
        {
          error: {
            code: "PERMISSION_DENIED",
            message: "Permission denied",
            details: { missingScope: "kernel:contacts:write", requestable: true },
          },
        },
        403,
      )
    })
    vi.stubGlobal("fetch", fetchMock)

    renderTrigger()

    // Scope-named toast appears.
    await screen.findByText(/kernel:contacts:write/)

    // ...with a "Request access" action button.
    const btn = await screen.findByRole("button", { name: /request access/i })
    fireEvent.click(btn)

    // Clicking it POSTs to /scope-requests with the missing scope.
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/scope-requests"),
        expect.objectContaining({ method: "POST" }),
      ),
    )
  })

  it("403 without missingScope shows a plain toast and no action button", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResp({ error: { code: "PERMISSION_DENIED", message: "Permission denied" } }, 403),
    )
    vi.stubGlobal("fetch", fetchMock)

    renderTrigger()

    await waitFor(() => expect(screen.getByTestId("toast-error")).toBeInTheDocument())
    expect(screen.queryByRole("button", { name: /request access/i })).toBeNull()
  })

  it("a 403 naming no scope says the server's own words, never an unnamed refusal", async () => {
    const said =
      "Only the person, or someone with a capacity lead role, can set their days per week."
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResp({ error: { code: "not_allowed", message: said } }, 403)),
    )

    renderTrigger()

    await screen.findByText(said)
    expect(screen.queryByRole("button", { name: /request access/i })).toBeNull()
  })

  it("Request access asks for every scope the refusal names", async () => {
    const bodies: unknown[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.includes("/scope-requests") && init?.method === "POST") {
        bodies.push(JSON.parse(String(init.body)))
        return jsonResp({ data: { id: "req-2", status: "pending" } }, 201)
      }
      return jsonResp(
        {
          error: {
            code: "forbidden",
            message: "This action needs a:b:read and a:c:write.",
            details: {
              missingScope: "a:b:read",
              missingScopes: ["a:b:read", "a:c:write"],
              requestable: true,
            },
          },
        },
        403,
      )
    })
    vi.stubGlobal("fetch", fetchMock)

    renderTrigger()

    fireEvent.click(await screen.findByRole("button", { name: /request access/i }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ scopes: ["a:b:read", "a:c:write"] })
  })
  it("a refusal shows its way forward from details.refusal, after the server's words", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResp(
          {
            error: {
              code: "FORBIDDEN",
              message: "Forbidden",
              details: {
                refusal: {
                  kind: "other",
                  wayForward:
                    "an administrator of your organization can tell you who may do this, or do it themselves.",
                },
              },
            },
          },
          403,
        ),
      ),
    )

    renderTrigger()

    await screen.findByText(
      "You don't have permission for this action. Way forward: An administrator of your organization can tell you who may do this, or do it themselves.",
    )
    expect(screen.queryByRole("button", { name: /request access/i })).toBeNull()
  })

  it("a refusal whose words already say the way forward is not told twice", async () => {
    const said =
      "Only its owner can do this: deleting this table. Way forward: ask its owner to do it."
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResp(
          {
            error: {
              code: "owner_only",
              message: said,
              details: { refusal: { kind: "owner", wayForward: "ask its owner to do it" } },
            },
          },
          403,
        ),
      ),
    )

    renderTrigger()

    await screen.findByText(said)
  })

  it("missing access keeps the Request access action and never shows the agent's route words", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResp(
          {
            error: {
              code: "PERMISSION_DENIED",
              message: "Permission denied",
              details: {
                missingScope: "kernel:contacts:write",
                requestable: true,
                refusal: {
                  kind: "access",
                  wayForward: "ask for kernel:contacts:write with kernel__request_scope",
                },
              },
            },
          },
          403,
        ),
      ),
    )

    renderTrigger()

    await screen.findByRole("button", { name: /request access/i })
    expect(screen.getByTestId("toast-error").textContent).not.toContain("kernel__request_scope")
  })
})
