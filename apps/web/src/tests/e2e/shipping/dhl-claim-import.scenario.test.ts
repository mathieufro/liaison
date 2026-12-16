// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A DHL Express shipment bought outside Liaison, imported by its waybill number through the
// Shipments import box, then a claim on it once DHL reports an exception, on the real rendered
// screen against the DHL mock (apps/api/test-support/harness/dhl-mock-fetch.ts).
//
//   * the import box, seller "DHL Express waybill numbers", imports the AWB: tracking and the
//     waybill copy from DHL, the row in the list with the DHL detail pane
//   * DHL's tracking says the parcel is on hold (an exception): Open claim records the claim in
//     Liaison and shows the person how to file it with DHL (DHL has no claims API)
//   * the import box's Run and the detail pane's Void label and Open claim are not fully covered
//     by the chat dock
//
// Chat dock rule (owner, binding): a partial overlap by the chat dock is intended; never change
// layout, padding, position or the dock for it; only a FULLY hidden action is a bug, so these
// tests assert "not fully covered".
import { api } from "@liaison/test-helpers"
import { loginAs } from "../fixtures/test"
import { assertBoxtalBundle, BOXTAL_BUNDLE, expect, test } from "./_boxtal-fixtures"
import { clickUncovered, expectNotFullyCoveredByDock } from "./helpers/dock"
import { installBoxtalApp } from "./helpers/install-boxtal-app"
import { resetMock } from "./helpers/mock-boxtal"
import { SENDER, toolPost } from "./helpers/seed-shipment"

test.setTimeout(240_000)

/** A waybill number DHL's mock tracks: bought elsewhere, now on hold. */
const AWB = "4815162342"

test.describe("Shipping app: a DHL waybill imported, then claimed", () => {
  test("import by AWB, the exception row, a claim with its filing guide", async ({
    page,
    env,
    world,
    qa,
  }) => {
    assertBoxtalBundle()
    const s = env.serverUrl
    const token = qa.admin.token
    const orgId = world.org.id
    await resetMock(s, token)
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })
    await installBoxtalApp({
      serverUrl: s,
      token,
      orgId,
      bundlePath: BOXTAL_BUNDLE,
      seedSenderAddress: SENDER,
    })
    const connected = await api(s, "/api/_test/dhl/connect-for-test", {
      method: "POST",
      token,
      body: { orgId },
    })
    expect(connected.status, JSON.stringify(connected.body)).toBe(200)
    // DHL's tracking: the parcel is on hold ("OH", an exception).
    const tracked = await api(s, "/api/_test/dhl/mock/tracking", {
      method: "POST",
      token,
      body: { awb: AWB, typeCode: "OH", description: "Shipment on hold" },
    })
    expect(tracked.status, JSON.stringify(tracked.body)).toBe(200)

    await loginAs(page, env, qa.admin.email, "12345678")
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`http://localhost:${env.ports[1]}/shipping/shipments`)
    await expect(page.getByTestId("boxtal-shipments")).toBeVisible({ timeout: 30_000 })

    // 1. Import by waybill number.
    await page.getByTestId("boxtal-import-toggle").click()
    const seller = page.getByTestId("boxtal-import-seller")
    await expect(seller).toBeVisible({ timeout: 15_000 })
    await seller.selectOption("dhl_express")
    await page.getByTestId("boxtal-import-ids").fill(AWB)
    await clickUncovered(page, page.getByTestId("boxtal-import-run"), "the import box's Run")
    await expect(page.getByTestId("boxtal-import-result")).toContainText("Imported 1", {
      timeout: 30_000,
    })
    // The row is the AWB on DHL, in exception.
    await expect
      .poll(
        async () => {
          const got = await toolPost(s, token, "shipping", "get_shipment", { id: AWB })
          return got.status === 200
            ? `${String(got.body.carrier_backend)}|${String(got.body.tracking_status)}`
            : null
        },
        { timeout: 30_000 },
      )
      .toBe("dhl_express|EXCEPTION")

    // 2. The DHL detail pane: its actions are reachable.
    // The list row of the import, by the id the list's own search read gives it.
    let rowId = ""
    await expect
      .poll(
        async () => {
          const found = await toolPost(s, token, "shipping", "search", { query: AWB, limit: 5 })
          const results: unknown[] = Array.isArray(found.body.results) ? found.body.results : []
          const hit = results.find(
            (r) => typeof r === "object" && r !== null && "id" in r && typeof r.id === "string",
          )
          rowId = typeof hit === "object" && hit !== null && "id" in hit ? String(hit.id) : ""
          return rowId
        },
        { timeout: 30_000 },
      )
      .not.toBe("")
    await page.reload()
    const row = page.getByTestId(`boxtal-shipment-row-${rowId}`)
    await expect(row).toBeVisible({ timeout: 30_000 })
    await row.click()
    await expect(page.getByTestId("boxtal-dhl-detail")).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId("boxtal-dhl-awb")).toContainText(AWB)
    await expectNotFullyCoveredByDock(page, page.getByTestId("boxtal-dhl-cancel"), "Void label")
    await clickUncovered(page, page.getByTestId("boxtal-dhl-claim"), "Open claim")

    // 3. The claim: recorded in Liaison, and the guide to file it with DHL.
    const form = page.getByTestId("boxtal-dhl-claim-form")
    await expect(form).toBeVisible()
    await page.getByTestId("boxtal-dhl-claim-type").selectOption("damaged")
    await page.getByTestId("boxtal-dhl-claim-amount").fill("120")
    await clickUncovered(page, page.getByTestId("boxtal-dhl-claim-submit"), "the claim's submit")
    const note = page.getByTestId("boxtal-dhl-note")
    await expect(note).toContainText("Claim recorded in Liaison.", { timeout: 30_000 })
    await expect(note).toContainText(
      `File this claim with DHL Express customer service (MyDHL+ or your DHL contact), quoting waybill ${AWB}.`,
    )
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })
  })
})
