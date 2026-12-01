// SPDX-License-Identifier: FSL-1.1-ALv2
// A link mail says the last day its link works on the organisation's calendar, as the page does,
// never the UTC date (B2b-13): an org far east of UTC reads the day its link ends there.
import { afterAll, describe, expect, it } from "bun:test"
import { sql } from "~/db"
import { civilDayIn } from "~/modules/approvals/group-key"
import { k, useClientActionWorld, waitForMail } from "../../../test-support/client-actions-kit"
import { mintClientAction } from "./mint"

const kit = useClientActionWorld("linkmailzone", "contract")
const ZONE = "Pacific/Kiritimati"

afterAll(async () => {
  await sql`UPDATE kernel.organizations SET timezone = 'UTC' WHERE id = ${kit.w.orgId}`
})

describe("a link mail's last day", () => {
  it("is the day the link ends in the organisation's time zone", async () => {
    await sql`UPDATE kernel.organizations SET timezone = ${ZONE} WHERE id = ${kit.w.orgId}`
    const before = kit.capture.sent.length
    const r = await mintClientAction({
      orgId: kit.w.orgId,
      kind: "accept",
      targetApp: kit.targetApp,
      targetType: kit.targetType,
      targetId: crypto.randomUUID(),
      invitedEmail: kit.w.clientA.email,
      invitedName: "Client",
      expiresInDays: 7,
      createdByUserId: kit.w.admin.userId,
    })
    const mail = await waitForMail(
      kit,
      (m) =>
        kit.capture.sent.indexOf(m) >= before &&
        m.template === "client-action.link" &&
        m.to === kit.w.clientA.email,
    )
    const [row] = await sql`SELECT expires_at FROM ${k("client_actions")} WHERE id = ${r.id}`
    const ends = new Date(row?.expires_at as string)
    const local = civilDayIn(ends, ZONE)
    const utc = ends.toISOString().slice(0, 10)
    expect(String(mail.text)).toContain(local)
    if (utc !== local) expect(String(mail.text)).not.toContain(utc)
  })
})
