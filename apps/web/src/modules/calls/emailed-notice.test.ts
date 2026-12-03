// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "vitest"
import en from "../../../../../packages/shared/src/i18n/locales/en/calls.json"
import { emailedAfterCallNotice } from "./emailed-notice"

const ui = en.ui as Record<string, string>
const i18n = {
  t: (key: string, params: Record<string, string | number> = {}) =>
    (ui[key.replace("calls.ui.", "")] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k) =>
      String(params[k]),
    ),
} as unknown as Parameters<typeof emailedAfterCallNotice>[0]

describe("emailedAfterCallNotice", () => {
  it("leads with the guest's name", () => {
    const n = emailedAfterCallNotice(i18n, ["Gail Asked"])
    expect(n.text).toBe("Emails summary to Gail Asked")
    expect(n.full).toBe("Summary and transcript will be emailed to Gail Asked")
  })
  it("names the first guest and counts the rest", () => {
    const n = emailedAfterCallNotice(i18n, ["Gail Asked", "Bo Outside"])
    expect(n.text).toBe("Emails summary to Gail Asked, +1")
    expect(n.full).toBe("Summary and transcript will be emailed to Gail Asked, Bo Outside")
  })
})
