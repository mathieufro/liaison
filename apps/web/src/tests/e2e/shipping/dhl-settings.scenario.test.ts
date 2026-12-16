// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express connection on the shipping app's settings page, through the REAL connect form
// and credentials route (never the `_test/dhl` connect route, which stores a key without the
// check). The kernel runs the app's `checkBeforeStore` tool with the candidate key before it
// keeps it; the DHL mock (apps/api/test-support/harness/dhl-mock-fetch.ts, `refused_key` mode)
// answers 401 to one key and prices with any other.
//
//   * a key DHL refuses: the form stays open and says "DHL refused these credentials"; nothing
//     is stored (no DHL connection, the card absent), and the check did reach DHL
//   * environment "prod": refused before any DHL call, naming the environment field
//   * the good key: stored, the card says Test
//   * duties paid by the sender (DDP) for Switzerland, saved and read back
//   * Disconnect, Replace and every options block's Save are not fully covered by the chat dock
//
// Chat dock rule (owner, binding): a partial overlap by the chat dock is intended; never change
// layout, padding, position or the dock for it; only a FULLY hidden action is a bug, so these
// tests assert "not fully covered".
import { createHash } from "node:crypto"
import { api } from "@liaison/test-helpers"
import type { Page } from "@playwright/test"
import { loginAs } from "../fixtures/test"
import { assertBoxtalBundle, BOXTAL_BUNDLE, expect, test } from "./_boxtal-fixtures"
import { expectNotFullyCoveredByDock } from "./helpers/dock"
import { installBoxtalApp } from "./helpers/install-boxtal-app"
import { resetMock } from "./helpers/mock-boxtal"
import { SENDER, toolPost, unwrap } from "./helpers/seed-shipment"

test.setTimeout(240_000)

// The key the DHL mock's `refused_key` mode answers 401 to (dhl-mock-fetch.ts DHL_REFUSED_KEY).
const REFUSED_KEY = "liaison-e2e-refused-dhl-key"
// Inert values the mock accepts: never a DHL credential.
const GOOD_KEY = "liaison-e2e-not-a-dhl-key"
const SECRET = "liaison-e2e-not-a-dhl-secret"
const ACCOUNT = "123456789"

const OPTION_BLOCKS = ["duties", "insurance", "pickup", "customs", "returns"] as const

interface DhlRecord {
  method: string
  path: string
  authorizationSha256: string | null
}

async function dhlRequests(s: string, token: string): Promise<DhlRecord[]> {
  const resp = await api(s, "/api/_test/dhl/mock/requests", { token })
  const requests = unwrap(resp.body).requests
  return Array.isArray(requests) ? requests : []
}

function basicSha(key: string): string {
  const value = `Basic ${Buffer.from(`${key}:${SECRET}`).toString("base64")}`
  return createHash("sha256").update(value).digest("hex")
}

/** Whether the org has a DHL Express connection the shipping app can read. */
async function dhlConnected(s: string, token: string): Promise<boolean> {
  const status = await toolPost(s, token, "shipping", "dhl_connection_status", {})
  return status.status === 200 && typeof status.body.account_hint === "string"
}

/** Open the DHL connect form and submit these values. */
async function submitDhlForm(
  page: Page,
  values: { apiKey: string; environment: string },
): Promise<void> {
  const card = page.getByTestId("connections-conn-dhl_express")
  const connect = card.getByTestId("connections-connect-dhl_express")
  if (await connect.isVisible()) await connect.click()
  await expect(card.getByTestId("connect-field-apiKey")).toBeVisible({ timeout: 15_000 })
  await card.getByTestId("connect-field-apiKey").fill(values.apiKey)
  await card.getByTestId("connect-field-apiSecret").fill(SECRET)
  await card.getByTestId("connect-field-accountNumber").fill(ACCOUNT)
  await card.getByTestId("connect-field-environment").fill(values.environment)
  await card.getByTestId("connect-submit").click()
}

test.describe("Shipping app: the DHL Express connection in settings", () => {
  test("a refused key is never stored; the good key connects; DDP for Switzerland is saved", async ({
    page,
    env,
    world,
    qa,
  }) => {
    assertBoxtalBundle()
    const s = env.serverUrl
    const token = qa.admin.token
    await resetMock(s, token)
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })
    // The ship-from address is set, so the check prices a probe lane with the candidate key.
    await installBoxtalApp({
      serverUrl: s,
      token,
      orgId: world.org.id,
      bundlePath: BOXTAL_BUNDLE,
      seedSenderAddress: SENDER,
    })
    const mode = await api(s, "/api/_test/dhl/mock/mode", {
      method: "POST",
      token,
      body: { mode: "refused_key" },
    })
    expect(mode.status, JSON.stringify(mode.body)).toBe(200)
    expect(await dhlConnected(s, token)).toBe(false)

    await loginAs(page, env, qa.admin.email, "12345678")
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`http://localhost:${env.ports[1]}/settings/apps/shipping`)
    const card = page.getByTestId("connections-conn-dhl_express")
    await expect(card).toBeVisible({ timeout: 30_000 })

    // 1. A key DHL refuses: the form stays open with DHL's word, nothing is stored.
    await submitDhlForm(page, { apiKey: REFUSED_KEY, environment: "test" })
    await expect(card.getByTestId("connect-error")).toContainText("DHL refused these credentials", {
      timeout: 30_000,
    })
    await expect(card.getByTestId("connect-submit")).toBeVisible()
    // The check reached DHL with the candidate key, and nothing was kept.
    const refusedCalls = (await dhlRequests(s, token)).filter(
      (r) => r.path.endsWith("/rates") && r.authorizationSha256 === basicSha(REFUSED_KEY),
    )
    expect(refusedCalls.length).toBeGreaterThan(0)
    expect(await dhlConnected(s, token)).toBe(false)
    await expect(card.locator('li[data-testid^="connections-account-"]')).toHaveCount(0)

    // 2. Environment "prod": refused before any DHL call, naming the field.
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })
    await api(s, "/api/_test/dhl/mock/mode", {
      method: "POST",
      token,
      body: { mode: "refused_key" },
    })
    await submitDhlForm(page, { apiKey: GOOD_KEY, environment: "prod" })
    await expect(card.getByTestId("connect-error")).toContainText(
      "Environment: type test or production",
      { timeout: 30_000 },
    )
    expect(await dhlRequests(s, token)).toHaveLength(0)
    expect(await dhlConnected(s, token)).toBe(false)

    // 3. The good key: stored, and the card says Test.
    await submitDhlForm(page, { apiKey: GOOD_KEY, environment: "test" })
    await expect(card.locator('li[data-testid^="connections-account-"]')).toHaveCount(1, {
      timeout: 30_000,
    })
    expect(await dhlConnected(s, token)).toBe(true)
    await page.reload()
    await expect(page.getByTestId("boxtal-dhl-card-environment")).toHaveText("Test", {
      timeout: 30_000,
    })

    // 4. Duties paid by the sender for Switzerland.
    const options = page.getByTestId("boxtal-dhl-options")
    await expect(options).toBeVisible({ timeout: 30_000 })
    await page.getByTestId("boxtal-dhl-options-ddp-search").fill("Switz")
    await page.getByTestId("boxtal-dhl-options-ddp-add-CH").click()
    await expect(page.getByTestId("boxtal-dhl-options-ddp-CH")).toBeVisible()
    await page.getByTestId("boxtal-dhl-options-duties-save").click()
    await expect(page.getByTestId("boxtal-dhl-options-duties-saved")).toBeVisible({
      timeout: 15_000,
    })
    const saved = await toolPost(s, token, "shipping", "settings_dhl_get", {})
    const values = saved.body.values
    const markets =
      typeof values === "object" && values !== null && "dhl_ddp_markets" in values
        ? values.dhl_ddp_markets
        : null
    expect(markets, JSON.stringify(saved.body)).toEqual(["CH"])
    await page.reload()
    await expect(page.getByTestId("boxtal-dhl-options-ddp-CH")).toBeVisible({ timeout: 30_000 })

    // 5. The chat dock never fully covers the connection's actions or any Save.
    const account = card.locator('li[data-testid^="connections-account-"]').first()
    await expectNotFullyCoveredByDock(
      page,
      account.locator('[data-testid^="connections-disconnect-"]'),
      "Disconnect",
    )
    await expectNotFullyCoveredByDock(
      page,
      account.locator('[data-testid^="connections-reconnect-"]'),
      "Replace credentials",
    )
    for (const id of OPTION_BLOCKS) {
      await expectNotFullyCoveredByDock(
        page,
        page.getByTestId(`boxtal-dhl-options-${id}-save`),
        `the ${id} block's Save`,
      )
    }
    await api(s, "/api/_test/dhl/mock/reset", { method: "POST", token })
  })
})
