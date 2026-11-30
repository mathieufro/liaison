// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "Invite a guest" in the call panel (D22, S15, S26): the typed name or email
// is posted to the call's guests route, the answer said in words, the call's
// guests listed with where each stands, and Withdraw deletes that link.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"
import { GuestInvite } from "~/modules/calls/GuestInvite"
import { I18nProvider } from "~/modules/i18n/i18n-context"
import { ApiContext } from "~/modules/shell/ApiContext"

const CALL = "11111111-1111-4111-8111-111111111111"

afterEach(cleanup)

describe("guest invite", () => {
  it("invites by email, lists the guests and withdraws one", async () => {
    let guests = [{ id: "g1", name: "Bo Outside", email: "bo@outside.example", state: "in_call" }]
    const api = {
      get: vi.fn(async () => guests),
      post: vi.fn(async () => ({
        id: "g2",
        deduped: false,
        mailed: true,
        name: "ana@outside.example",
        email: "ana@outside.example",
      })),
      delete: vi.fn(async (_path: string) => {
        guests = guests.map((g) => ({ ...g, state: "withdrawn" }))
        return { withdrawn: true }
      }),
    }
    render(() => (
      <I18nProvider>
        <ApiContext.Provider value={api as never}>
          <GuestInvite callId={CALL} />
        </ApiContext.Provider>
      </I18nProvider>
    ))
    fireEvent.click(screen.getByTestId("call-guest-invite-trigger"))
    expect(await screen.findByTestId("call-guest-row-g1")).toBeTruthy()
    expect(screen.getByTestId("call-guest-row-g1").textContent).toContain("In the call")
    fireEvent.input(screen.getByTestId("call-guest-invite-input"), {
      target: { value: "ana@outside.example" },
    })
    fireEvent.click(screen.getByTestId("call-guest-invite-send"))
    await waitFor(() =>
      expect(screen.getByTestId("call-guest-invite-note").textContent).toBe(
        "Invitation sent to ana@outside.example",
      ),
    )
    expect(api.post).toHaveBeenCalledWith(
      `/calls/${CALL}/guests`,
      { query: "ana@outside.example" },
      expect.anything(),
    )
    fireEvent.click(screen.getByTestId("call-guest-withdraw-g1"))
    await waitFor(() => expect(api.delete).toHaveBeenCalled())
    expect(api.delete.mock.calls[0]?.[0]).toBe(`/calls/${CALL}/guests/g1`)
    await waitFor(() =>
      expect(screen.getByTestId("call-guest-row-g1").textContent).toContain("Withdrawn"),
    )
  })
})
