// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it, vi } from "vitest"

/** A fresh copy of the module: a new page, with the page's own id forgotten. */
async function freshPage(): Promise<typeof import("./device-id")> {
  vi.resetModules()
  return import("./device-id")
}

afterEach(() => {
  localStorage.clear()
})

describe("callDeviceId", () => {
  it("is stable per browser: kept and answered again, across a reload of the page", async () => {
    const first = (await freshPage()).callDeviceId()
    expect(first).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect((await freshPage()).callDeviceId()).toBe(first)
  })
  it("without storage, the page keeps one id", async () => {
    const { callDeviceId } = await freshPage()
    const refusing = {
      getItem: () => {
        throw new Error("denied")
      },
      setItem: () => {
        throw new Error("denied")
      },
    }
    expect(callDeviceId(refusing)).toBe(callDeviceId(refusing))
  })
})
