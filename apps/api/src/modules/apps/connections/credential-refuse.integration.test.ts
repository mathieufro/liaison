// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A credential field that declares `refusePattern` refuses the wrong kind of
// secret before anything is encrypted or stored: the payments connector's
// restricted-key field refuses a full secret key, live or test. The person
// reads why in their language, the response never echoes the value, and the
// connected-account rows are unchanged.
//
// A connection's `checkBeforeStore` tool runs on the CANDIDATE key: its readable values reach
// `connections_getSettings` in that run (not the stored ones), and the tool's 4xx refusal stops
// the save (the route then stores nothing, so the stored key stays), while a 5xx is not a refusal.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { app } from "~/app"
import { sql } from "~/db"
import type { UserContext } from "~/db/rls"
import { connectionConfigRegistry, toolRegistry } from "~/modules/apps/app-registries"
import { precheckCredentials } from "~/modules/apps/connections/precheck"
import { CredentialRefusedError } from "~/modules/apps/connections/service"
import { initSandboxPool, shutdownSandboxPool } from "~/modules/apps/sandbox/pool"
import * as minimal from "~/seed/tiers/minimal"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const MANIFEST = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../../../../bundled-apps/stripe/app.manifest.json"),
    "utf8",
  ),
)
const SECRET_KEYS = [
  `sk_live_${"51HxQzA9bC3dE4fG5hI6jK7l"}`,
  `sk_test_${"4eC39HqLyjWDarjtT1zdp7dc"}`,
]
const RESTRICTED = `rk_test_${"51HxQzA9bC3dE4fG5hI6jKmN"}`

const APP = "stripe"
let orgId = ""
let token = ""

async function save(restrictedKey: string, lang = "en") {
  const res = await app.request(`/api/connections/${APP}/${APP}/credentials`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Accept-Language": lang,
    },
    body: JSON.stringify({ credentials: { restrictedKey } }),
  })
  return { status: res.status, text: await res.text() }
}

async function storedRows(): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM kernel.connected_accounts
    WHERE org_id = ${orgId} AND app_name = ${APP}`
  return row?.n ?? 0
}

beforeAll(async () => {
  await acquireTestLock()
  const org = await minimal.secondOrg({ name: "Credential Refuse Org" })
  orgId = org.orgId
  token = await minimal.token(org.adminUserId)
  // The field's own rule only: the app's check before storage is not installed here.
  connectionConfigRegistry.set([orgId, APP, APP], {
    ...MANIFEST.connections[APP],
    checkBeforeStore: undefined,
  })
})

afterAll(async () => {
  connectionConfigRegistry.delete([orgId, APP, APP])
  await releaseTestLock()
})

describe("a credential field's refusePattern", () => {
  it("a secret key is refused, nothing is stored and the card says why", async () => {
    const before = await storedRows()
    for (const key of SECRET_KEYS) {
      const { status, text } = await save(key)
      expect(status).toBe(422)
      const body = JSON.parse(text) as {
        error: { code: string; message: string; details: unknown }
      }
      expect(body.error.code).toBe("secret_key_refused")
      expect(body.error.message).toStartWith("That is your secret key, so I did not keep it.")
      expect(body.error.details).toEqual({ field: "restrictedKey", stored: false })
      expect(text).not.toContain(key)
      expect(text).not.toContain(key.slice(8))
    }
    expect(await storedRows()).toBe(before)
  })

  it("the refusal reads in French for a French person", async () => {
    const { status, text } = await save(SECRET_KEYS[1] as string, "fr-FR,fr;q=0.9")
    expect(status).toBe(422)
    expect((JSON.parse(text) as { error: { message: string } }).error.message).toStartWith(
      "C’est votre clé secrète",
    )
  })

  it("a restricted key is kept", async () => {
    const before = await storedRows()
    const { status, text } = await save(RESTRICTED)
    expect(status).toBe(201)
    expect(text).not.toContain(RESTRICTED)
    expect(await storedRows()).toBe(before + 1)
  })
})

// A sandboxed app whose check echoes the candidate's readable environment in its refusal.
const PRECHECK_APP = "precheck-probe"
const PRECHECK_CONNECTION = "carrier"
const PRECHECK_BUNDLE = `
  class ToolError extends Error {
    constructor(message, opts) {
      super(message)
      this.name = "ToolError"
      this.safe = true
      this.code = opts.code
      this.retryable = opts.retryable === true
    }
  }
  async function check(params, ctx) {
    const raw = await ctx.connections.getSettings("${PRECHECK_CONNECTION}")
    const s = typeof raw === "string" ? JSON.parse(raw) : raw
    const env = s.values.environment
    if (env === "production") return { checked: true }
    if (env === "outage") throw new Error("upstream fell over")
    throw new ToolError("Environment: type test or production (saw " + env + ")", {
      code: "dhl_field_invalid",
    })
  }
`

describe("a connection's check before storage runs on the candidate key", () => {
  const bundlePath = join(tmpdir(), `precheck-probe-${process.pid}.js`)
  let actor: UserContext

  beforeAll(async () => {
    await Bun.write(bundlePath, PRECHECK_BUNDLE)
    await initSandboxPool()
    actor = { actorType: "user", userId: "", orgId, scopes: ["*"], dimensionGrants: {} }
    const [admin] = await sql<{ id: string }[]>`
      SELECT id FROM kernel.users WHERE org_id = ${orgId} ORDER BY created_at LIMIT 1`
    actor.userId = admin?.id ?? ""
    const credentialFields = [
      { name: "apiKey", label: "API key", type: "password" },
      { name: "environment", label: "Environment", type: "text", readable: true },
    ]
    connectionConfigRegistry.set([orgId, PRECHECK_APP, PRECHECK_CONNECTION], {
      type: "credentials",
      allowedDomains: ["carrier.example"],
      credentialFields,
      checkBeforeStore: "check",
    })
    const connections = {
      [PRECHECK_CONNECTION]: {
        type: "credentials",
        allowedDomains: ["carrier.example"],
        credentialFields,
      },
    }
    toolRegistry.set([orgId, PRECHECK_APP, "check"], {
      appName: PRECHECK_APP,
      name: "check",
      description: "check",
      requiredScopes: [`${PRECHECK_APP}:admin:connection`],
      readOnly: true,
      handler: { bundlePath, exportName: "check", core: false },
      _manifest: { name: PRECHECK_APP, schema: {}, events: {}, connections, network: {} },
    })
  })

  afterAll(async () => {
    toolRegistry.delete([orgId, PRECHECK_APP, "check"])
    connectionConfigRegistry.delete([orgId, PRECHECK_APP, PRECHECK_CONNECTION])
    await shutdownSandboxPool()
    rmSync(bundlePath, { force: true })
  })

  const precheck = (environment: string) =>
    precheckCredentials({
      actor,
      appName: PRECHECK_APP,
      connectionName: PRECHECK_CONNECTION,
      credentials: { apiKey: "candidate-key", environment },
    })

  it("the candidate's readable value reaches the check, and its 4xx refusal stops the save", async () => {
    const err = await precheck("Test").then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(CredentialRefusedError)
    if (!(err instanceof CredentialRefusedError)) return
    expect(err.code).toBe("dhl_field_invalid")
    expect(err.message).toContain("(saw Test)")
  })

  it("a candidate the check accepts goes through", async () => {
    await precheck("production")
  })

  it("a check that fails with a 5xx is not a refusal of the key", async () => {
    const err = await precheck("outage").then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).not.toBeNull()
    expect(err).not.toBeInstanceOf(CredentialRefusedError)
  })
})
