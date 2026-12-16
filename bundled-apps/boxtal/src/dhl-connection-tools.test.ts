// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express connection tools (S15, HB-P4-6, A60): the check the kernel runs on a CANDIDATE
// key before storing it (`checkBeforeStore`), and the settings card's status. A refused key or
// account is a 4xx (the kernel keeps the old key), a malformed field is refused without a DHL
// call, DHL not answering is `connection_check_unavailable` (never a 5xx: it would read as a
// generic server fault), no ship-from address stores the key unchecked. The status never calls
// DHL and never carries the whole account number.
import { afterEach, describe, expect, it } from "bun:test"
import { ToolError } from "@liaison/app-sdk"
import MANIFEST from "../app.manifest.json"
import RATES_200 from "./backends/dhl/__fixtures__/rates/rates-200-nondoc.json"
import { DhlBackendTestAccess } from "./backends/dhl/index"
import type { CarrierAdminCtx, HostFetch } from "./backends/types"
import {
  accountHint,
  DHL_CHECKED_AT_KEY,
  dhlConnectionCheck,
  dhlConnectionStatus,
  onConnectionEstablished,
} from "./connection"
import { createMockDb } from "./test-db"

afterEach(() => DhlBackendTestAccess.reset())

type Reply = { status: number; body: string }

const SENDER_PARTY = {
  name: "Jo Doe",
  company: "Acme",
  email: "s@x.example",
  phone: "+33100000000",
  street: "1 Rue A",
  city: "Paris",
  postalCode: "75001",
  countryIsoCode: "FR",
  type: "BUSINESS",
}

const PROBLEM = (status: number, detail: string): Reply => ({
  status,
  body: JSON.stringify({ title: "Bad request", detail, status: String(status) }),
})

const NOW = Date.parse("2026-12-16T10:00:00.000Z")

function setup(opts: {
  replies?: Reply[]
  values?: Record<string, string>
  sender?: boolean
  seed?: Record<string, Array<Record<string, unknown>>>
  connected?: boolean
}) {
  const calls: string[] = []
  const queue = [...(opts.replies ?? [])]
  const fetch: HostFetch = async (url) => {
    calls.push(url)
    const next = queue.shift() ?? { status: 500, body: "{}" }
    return { status: next.status, headers: {}, body: next.body }
  }
  const values = opts.values ?? { environment: "test", accountNumber: "123456789" }
  const db = createMockDb({
    seed: {
      ...(opts.sender === false
        ? {}
        : { app_config: [{ id: "cfg-sender", key: "sender_address", value: SENDER_PARTY }] }),
      ...opts.seed,
    },
  })
  const ctx: CarrierAdminCtx = {
    orgId: "org-1",
    fetch,
    db,
    config: { get: async () => undefined, has: async () => false },
    connections: {
      dhl_express: {
        getSettings: async () =>
          opts.connected === false
            ? { values: {}, missing: ["apiKey", "apiSecret", "accountNumber", "environment"] }
            : { values, missing: [] as string[] },
        describe: async () => [
          {
            ownerType: "org",
            status: "active",
            statusMessage: null,
            updatedAt: "2026-12-16T08:00:00.000Z",
          },
        ],
      },
    },
  }
  return { ctx, calls, db }
}

const CHECKED_AT = "2026-12-16T08:00:05.000Z"
const CHECKED_ROW = { id: "cfg-checked", key: "dhl_connection_checked_at", value: CHECKED_AT }

async function refusal(p: Promise<unknown>): Promise<ToolError> {
  try {
    await p
  } catch (err) {
    if (err instanceof ToolError) return err
    throw err
  }
  throw new Error("expected a refusal")
}

describe("dhl_connection_check (checkBeforeStore)", () => {
  it("the DHL connection runs it before storing a key, with no refusePattern (HB-P4-6)", () => {
    const conn = MANIFEST.connections.dhl_express
    expect(conn.checkBeforeStore).toBe("dhl_connection_check")
    expect(JSON.stringify(conn)).not.toContain("refusePattern")
    expect(MANIFEST.tools.dhl_connection_check).toMatchObject({
      readOnly: true,
      agentVisible: false,
    })
  })

  it("a priced rates answer -> checked", async () => {
    const { ctx, calls } = setup({ replies: [{ status: 200, body: JSON.stringify(RATES_200) }] })
    expect(await dhlConnectionCheck(ctx)).toEqual({ checked: true })
    expect(calls).toHaveLength(1)
  })

  it("DHL refuses the key (401) -> carrier_auth, a 4xx refusal", async () => {
    const { ctx } = setup({ replies: [PROBLEM(401, "Invalid credentials")] })
    const err = await refusal(dhlConnectionCheck(ctx))
    expect(err.code).toBe("carrier_auth")
    expect(err.retryable).toBe(false)
  })

  it("a wrong account -> carrier_account_invalid", async () => {
    const { ctx } = setup({
      replies: [PROBLEM(400, "#/accounts/0/number: The account number is not found or invalid")],
    })
    expect((await refusal(dhlConnectionCheck(ctx))).code).toBe("carrier_account_invalid")
  })

  it("no price on either lane -> carrier_account_invalid after two calls", async () => {
    const { ctx, calls } = setup({
      replies: [
        { status: 200, body: JSON.stringify({ products: [] }) },
        { status: 200, body: JSON.stringify({ products: [] }) },
      ],
    })
    expect((await refusal(dhlConnectionCheck(ctx))).code).toBe("carrier_account_invalid")
    expect(calls).toHaveLength(2)
  })

  for (const environment of ["Test", "prod"]) {
    it(`environment "${environment}" -> dhl_field_invalid naming the environment, no DHL call`, async () => {
      const { ctx, calls } = setup({ values: { environment, accountNumber: "123456789" } })
      const err = await refusal(dhlConnectionCheck(ctx))
      expect(err.code).toBe("dhl_field_invalid")
      expect(err.message).toBe("Environment: type test or production")
      expect(calls).toHaveLength(0)
    })
  }

  it("an account that is not 1 to 12 digits -> dhl_field_invalid naming the account", async () => {
    const { ctx, calls } = setup({ values: { environment: "test", accountNumber: "12-34" } })
    const err = await refusal(dhlConnectionCheck(ctx))
    expect(err.code).toBe("dhl_field_invalid")
    expect(err.message).toBe("DHL account number: 1 to 12 digits")
    expect(calls).toHaveLength(0)
  })

  it("DHL answers 503 -> connection_check_unavailable (a 4xx: nothing saved, the old key stays)", async () => {
    const { ctx } = setup({ replies: [PROBLEM(503, "Service unavailable")] })
    const err = await refusal(dhlConnectionCheck(ctx))
    expect(err.code).toBe("connection_check_unavailable")
    expect(err.message).toContain("nothing was saved")
  })

  it("DHL says the quota is spent (429) -> connection_check_unavailable, after 00:00 UTC", async () => {
    const { ctx } = setup({ replies: [PROBLEM(429, "Too many requests")] })
    const err = await refusal(dhlConnectionCheck(ctx))
    expect(err.code).toBe("connection_check_unavailable")
    expect(err.message).toContain("after 00:00 UTC")
    expect(err.message).not.toContain("minute")
  })

  it("an outage never promises a minute", async () => {
    const { ctx } = setup({ replies: [PROBLEM(503, "Service unavailable")] })
    expect((await refusal(dhlConnectionCheck(ctx))).message).not.toContain("minute")
  })

  it("today's stored quota spent: a new key is still checked, and the call is not counted (B2 M1)", async () => {
    const usage = {
      id: "q1",
      backend: "dhl_express",
      day: "2026-12-16",
      calls_rates: 250,
      calls_other: 0,
      exhausted_until: "2026-12-17T00:00:00.000Z",
    }
    DhlBackendTestAccess.setNow(() => NOW)
    const { ctx, calls, db } = setup({
      replies: [{ status: 200, body: JSON.stringify(RATES_200) }],
      seed: { carrier_quota_usage: [usage] },
    })
    expect(await dhlConnectionCheck(ctx)).toEqual({ checked: true })
    expect(calls).toHaveLength(1)
    expect(await db.findMany("carrier_quota_usage", {})).toEqual([usage])
  })

  it("no account price on the home lane, priced on the export lane -> checked after two calls (B2 L4)", async () => {
    // Every product listed without the account's price (no BILLC total): DHL's "no account price".
    const unpriced = structuredClone(RATES_200)
    for (const p of unpriced.products) {
      p.totalPrice = p.totalPrice.filter((t) => t.currencyType !== "BILLC")
    }
    const { ctx, calls } = setup({
      replies: [
        { status: 200, body: JSON.stringify(unpriced) },
        { status: 200, body: JSON.stringify(RATES_200) },
      ],
    })
    expect(await dhlConnectionCheck(ctx)).toEqual({ checked: true })
    expect(calls).toHaveLength(2)
  })

  it("no ship-from address -> accepted unchecked, zero DHL calls", async () => {
    const { ctx, calls } = setup({ sender: false })
    expect(await dhlConnectionCheck(ctx)).toEqual({
      checked: false,
      reason: "sender_address_missing",
    })
    expect(calls).toHaveLength(0)
  })
})

describe("dhl_connection_status", () => {
  it("not connected -> dhl_not_connected", async () => {
    const { ctx } = setup({ connected: false })
    expect((await refusal(dhlConnectionStatus(ctx, NOW))).code).toBe("dhl_not_connected")
  })

  it("connected -> the card's facts, no DHL call, never the whole account number", async () => {
    const { ctx, calls } = setup({
      values: { environment: "production", accountNumber: "961234567" },
      seed: {
        app_config: [{ id: "cfg-sender", key: "sender_address", value: SENDER_PARTY }, CHECKED_ROW],
        carrier_quota_usage: [
          {
            id: "q1",
            backend: "dhl_express",
            day: "2026-12-16",
            calls_rates: 30,
            calls_other: 10,
            exhausted_until: null,
          },
        ],
        shipment: [
          {
            id: "s1",
            carrier_backend: "dhl_express",
            carrier_order_id: "1234567890",
            tracking_status: "SHIPPED",
          },
          {
            id: "s2",
            carrier_backend: "dhl_express",
            carrier_order_id: "1234567891",
            tracking_status: "DELIVERED",
          },
          { id: "s3", boxtal_order_id: "o3", tracking_status: "SHIPPED" },
        ],
      },
    })
    const s = await dhlConnectionStatus(ctx, NOW)
    expect(calls).toHaveLength(0)
    expect(s).toMatchObject({
      environment: "production",
      account_hint: "ending 4567",
      state: "active",
      checked: true,
      last_checked_at: CHECKED_AT,
      quota: { used: 40, per_day: 250, exhausted_until: null, rates_paused: false },
      enabled_for_quotes: true,
      boxtal_connected: false,
      live_shipments: 1,
      warnings: [],
    })
    expect(JSON.stringify(s)).not.toMatch(/961234567|\b\d{5,12}\b/)
  })

  it("no ship-from address -> checked false with the not-checked-yet warning", async () => {
    const { ctx } = setup({ sender: false })
    const s = await dhlConnectionStatus(ctx, NOW)
    expect(s.checked).toBe(false)
    expect(s.warnings).toContain(
      "Account not checked yet: set the ship-from address; the first quote checks it",
    )
    expect(s.warnings).toContain("Test environment: shipments are not tracked there")
  })

  it("a key stored without a sender stays unchecked once a sender is set (B2 L3)", async () => {
    // The sender exists now, but no check was recorded: never inferred from today's address.
    const { ctx } = setup({})
    const s = await dhlConnectionStatus(ctx, NOW)
    expect(s.checked).toBe(false)
    expect(s.last_checked_at).toBe("2026-12-16T08:00:00.000Z")
  })

  it("short account numbers are never shown whole (B2 L2)", async () => {
    expect(accountHint("961234567")).toBe("ending 4567")
    expect(accountHint("123456")).toBe("ending 56")
    expect(accountHint("12345")).toBe("ending 45")
    expect(accountHint("1234")).toBe("hidden")
    expect(accountHint("7")).toBe("hidden")
    const { ctx } = setup({ values: { environment: "test", accountNumber: "1234" } })
    const s = await dhlConnectionStatus(ctx, NOW)
    expect(s.account_hint).toBe("hidden")
    expect(JSON.stringify(s)).not.toContain("1234")
  })

  it("the rates share used, with no DHL stop: rates paused until 00:00 UTC (B2 L4)", async () => {
    const { ctx } = setup({
      seed: {
        carrier_quota_usage: [
          {
            id: "q1",
            backend: "dhl_express",
            day: "2026-12-16",
            calls_rates: 150,
            calls_other: 0,
            exhausted_until: null,
          },
        ],
      },
    })
    const s = await dhlConnectionStatus(ctx, NOW)
    expect(s.quota).toMatchObject({
      used: 150,
      rates_paused: true,
      exhausted_until: "2026-12-17T00:00:00.000Z",
    })
    expect(s.warnings).toContain("DHL rates paused until 00:00 UTC (daily allowance used)")
  })

  it("quota spent -> rates paused until the next 00:00 UTC, in words", async () => {
    const { ctx } = setup({
      seed: {
        carrier_quota_usage: [
          {
            id: "q1",
            backend: "dhl_express",
            day: "2026-12-16",
            calls_rates: 10,
            calls_other: 0,
            exhausted_until: "2026-12-17T00:00:00.000Z",
          },
        ],
      },
    })
    const s = await dhlConnectionStatus(ctx, NOW)
    expect(s.quota).toMatchObject({
      rates_paused: true,
      exhausted_until: "2026-12-17T00:00:00.000Z",
    })
    expect(s.warnings).toContain("DHL rates paused until 00:00 UTC (daily allowance used)")
  })
})

describe("the DHL connect event records whether the key was checked (B2 L3)", () => {
  const event = {
    app: "kernel" as const,
    entity: "connected_account" as const,
    action: "create" as const,
    orgId: "org-1",
    data: { id: "c1", appName: "boxtal", connectionName: "dhl_express", identifier: "x" },
  }

  it("with a ship-from address: the check time is stored", async () => {
    const { ctx, db } = setup({ replies: [{ status: 200, body: JSON.stringify(RATES_200) }] })
    await onConnectionEstablished(event, ctx)
    const rows = (await db.findMany("app_config", {
      where: { key: DHL_CHECKED_AT_KEY },
    })) as Array<{
      value: unknown
    }>
    expect(typeof rows[0]?.value).toBe("string")
    expect((await dhlConnectionStatus(ctx, NOW)).checked).toBe(true)
  })

  it("without one: stored unchecked, and an earlier check time is cleared", async () => {
    const { ctx, db, calls } = setup({ sender: false, seed: { app_config: [CHECKED_ROW] } })
    await onConnectionEstablished(event, ctx)
    expect(calls).toHaveLength(0)
    const rows = (await db.findMany("app_config", {
      where: { key: DHL_CHECKED_AT_KEY },
    })) as Array<{
      value: unknown
    }>
    expect(rows[0]?.value).toBeNull()
    expect((await dhlConnectionStatus(ctx, NOW)).checked).toBe(false)
  })
})
