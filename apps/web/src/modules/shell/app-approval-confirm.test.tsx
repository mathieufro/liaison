// SPDX-License-Identifier: FSL-1.1-ALv2
// The host's approval dialog cannot be swapped or flipped under the person's
// finger: busy while open, taps bound to what was shown, Confirm inert at first.
import { cleanup, render, screen } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  APPROVAL_CONFIRM_ARM_MS,
  AppApprovalConfirmHost,
  appApprovalConfirmRequest,
  confirmAppApproval,
  settleAppApprovalConfirm,
} from "~/modules/shell/app-approval-confirm"

const deny = { app: "fixture", decision: "deny" as const, title: "Delete item", lines: ["item-1"] }
const approve = { ...deny, decision: "approve" as const }
const other = { app: "fixture", decision: "approve" as const, title: "Delete all", lines: ["all"] }

afterEach(() => {
  settleAppApprovalConfirm(false)
  cleanup()
  vi.useRealTimers()
})

describe("confirmAppApproval", () => {
  it("refuses a new request while one is open, and the open one stays", async () => {
    const first = confirmAppApproval(deny, 1_000)
    const shown = appApprovalConfirmRequest()
    await expect(confirmAppApproval(approve, 1_100)).rejects.toThrow("decideApproval: busy")
    await expect(confirmAppApproval(other, 1_200)).rejects.toThrow("decideApproval: busy")
    expect(appApprovalConfirmRequest()).toEqual(shown)
    expect(appApprovalConfirmRequest()?.decision).toBe("deny")
    settleAppApprovalConfirm(true, shown?.fingerprint, 2_000)
    await expect(first).resolves.toBe(true)
  })

  it("a tap confirms only the content it was drawn with, and not in the first half second", async () => {
    const asked = confirmAppApproval(approve, 1_000)
    const shown = appApprovalConfirmRequest()
    if (!shown) throw new Error("no dialog")
    settleAppApprovalConfirm(true, shown.fingerprint, 1_000 + APPROVAL_CONFIRM_ARM_MS - 1)
    expect(appApprovalConfirmRequest()).not.toBeNull()
    settleAppApprovalConfirm(true, "another dialog's content", 5_000)
    expect(appApprovalConfirmRequest()).not.toBeNull()
    settleAppApprovalConfirm(true, undefined, 5_000)
    expect(appApprovalConfirmRequest()).not.toBeNull()
    settleAppApprovalConfirm(true, shown.fingerprint, 1_000 + APPROVAL_CONFIRM_ARM_MS)
    await expect(asked).resolves.toBe(true)
  })

  it("caps the text so the app's attribution stays on screen", () => {
    void confirmAppApproval({
      ...deny,
      title: "T".repeat(5_000),
      lines: Array(40).fill("L".repeat(900)),
    })
    const shown = appApprovalConfirmRequest()
    expect(shown?.title.length).toBe(200)
    expect(shown?.lines).toHaveLength(12)
    expect(shown?.lines.every((l) => l.length === 300)).toBe(true)
  })

  it("draws Confirm disabled, then live after half a second", async () => {
    vi.useFakeTimers()
    render(() => <AppApprovalConfirmHost />)
    const asked = confirmAppApproval(approve)
    const ok = screen.getByTestId("app-approval-confirm-ok")
    expect(screen.getByTestId("app-approval-confirm")).toHaveTextContent("fixture")
    expect(ok).toBeDisabled()
    ok.click()
    expect(appApprovalConfirmRequest()).not.toBeNull()
    vi.advanceTimersByTime(APPROVAL_CONFIRM_ARM_MS + 10)
    expect(ok).not.toBeDisabled()
    ok.click()
    await expect(asked).resolves.toBe(true)
  })
})
