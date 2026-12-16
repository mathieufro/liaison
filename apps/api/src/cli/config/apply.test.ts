// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import { CANONICAL_ORDER, type ProvisionerRegistry, runConfigApply } from "~/cli/config/apply"
import { ConfigError } from "~/cli/config/parse"
import type { ProvisioningConfig } from "~/cli/config/schema"
import {
  buildProvisionContext,
  type PendingItem,
  type ProvisionContext,
  type ProvisionDbSeams,
  type Provisioner,
  type ProvisionPlan,
  type ProvisionResult,
} from "~/cli/provisioners/types"
import type { PrivilegedDb, RlsClient } from "~/db"

const baseConfig: ProvisioningConfig = { org: { slug: "fabrikam", name: "Fabrikam" } }

/** A spy provisioner that records when its plan/apply run, in a shared log. */
function spyProvisioner(
  key: string,
  callLog: string[],
  hooks?: {
    onApply?: (ctx: ProvisionContext) => void
    planThrows?: ConfigError
    result?: ProvisionResult
  },
): Provisioner<ProvisioningConfig> {
  return {
    key,
    async plan(): Promise<ProvisionPlan> {
      callLog.push(`${key}.plan`)
      if (hooks?.planThrows) throw hooks.planThrows
      return { actions: [`${key} planned`] }
    },
    async apply(ctx): Promise<ProvisionResult> {
      callLog.push(`${key}.apply`)
      hooks?.onApply?.(ctx)
      return hooks?.result ?? {}
    },
  }
}

/**
 * Test-double transaction handles. The stub provisioners + seam callbacks in
 * this driver-level suite never DEREFERENCE the handle (they assert ordering /
 * ctx wiring, not DB behavior). `RlsClient`/`PrivilegedDb` are brand-only types
 * with no value-level constructor off the real DB path, so a test fixture
 * fabricates them via the repo's standard test-double idiom
 * (`db as unknown as RlsClient`, used across the apps/api test suite) — this is
 * a mock handle, not a production-signature dodge.
 */
const fakeRls = {} as unknown as RlsClient
const fakePriv = {} as unknown as PrivilegedDb

/** DB seams that never touch a DB — they just run the callback with a sentinel. */
function fakeSeams(captured?: { orgId?: string }): ProvisionDbSeams {
  return {
    async withRlsContext(actorCtx, fn) {
      if (captured) captured.orgId = actorCtx.orgId
      return fn(fakeRls)
    },
    async withPrivilegedDb(_orgId, _reason, fn) {
      return fn(fakePriv)
    },
    async withSystemDb(_reason, fn) {
      return fn(fakePriv)
    },
  }
}

describe("runConfigApply driver", () => {
  test("runs provisioners in the fixed canonical order, org first", async () => {
    const callLog: string[] = []
    // Register out of canonical order to prove the driver imposes the order.
    const registry: ProvisionerRegistry = {
      admin: spyProvisioner("admin", callLog, {
        onApply: (ctx) => {
          // org.apply must have already set ctx.orgId before admin runs.
          expect(ctx.orgId).toBe("org-123")
        },
      }),
      org: spyProvisioner("org", callLog, {
        onApply: (ctx) => {
          ctx.orgId = "org-123"
        },
      }),
    }

    const res = await runConfigApply({
      config: baseConfig,
      format: "json",
      dryRun: false,
      validateByok: true,
      echoSupplied: false,
      registry,
      seams: fakeSeams(),
      log: () => {},
    })

    expect(res.exitCode).toBe(0)
    // Plans run first (both), then applies, each in canonical order.
    expect(callLog).toEqual(["org.plan", "admin.plan", "org.apply", "admin.apply"])
    // Sanity: canonical order really does put org before admin.
    expect(CANONICAL_ORDER.indexOf("org")).toBeLessThan(CANONICAL_ORDER.indexOf("admin"))
  })

  test("--dry-run runs plan only, never apply, and still emits a report", async () => {
    const callLog: string[] = []
    const registry: ProvisionerRegistry = {
      org: spyProvisioner("org", callLog),
      admin: spyProvisioner("admin", callLog),
    }

    const res = await runConfigApply({
      config: baseConfig,
      format: "json",
      dryRun: true,
      validateByok: true,
      echoSupplied: false,
      registry,
      seams: fakeSeams(),
      log: () => {},
    })

    expect(res.exitCode).toBe(0)
    expect(callLog).toEqual(["org.plan", "admin.plan"])
    expect(callLog).not.toContain("org.apply")
    expect(callLog).not.toContain("admin.apply")
    expect(res.report).toBeDefined()
    expect(res.report.ok).toBe(true)
  })

  test("a plan throwing ConfigError(exit 2) aborts before ANY apply and returns exit 2", async () => {
    const callLog: string[] = []
    const registry: ProvisionerRegistry = {
      org: spyProvisioner("org", callLog),
      // users plan throws (canonical: users runs after admin in plan order too)
      users: spyProvisioner("users", callLog, {
        planThrows: new ConfigError("unknown role 'wizard'"),
      }),
      admin: spyProvisioner("admin", callLog),
    }

    const res = await runConfigApply({
      config: baseConfig,
      format: "json",
      dryRun: false,
      validateByok: true,
      echoSupplied: false,
      registry,
      seams: fakeSeams(),
      log: () => {},
    })

    expect(res.exitCode).toBe(2)
    expect(res.report.ok).toBe(false)
    // No apply ran at all — the plan phase aborted.
    expect(callLog.some((c) => c.endsWith(".apply"))).toBe(false)
  })

  test("aggregates changed/unchanged/pending across provisioners", async () => {
    const callLog: string[] = []
    const pending: PendingItem = {
      kind: "oauth",
      app: "social",
      connection: "meta",
      action: "liaison connect social/meta",
    }
    const registry: ProvisionerRegistry = {
      org: spyProvisioner("org", callLog, {
        result: { section: { id: "org-1" }, changed: ["org.created"] },
      }),
      admin: spyProvisioner("admin", callLog, {
        result: { section: { id: "admin-1" }, unchanged: ["admin"] },
      }),
      apps: spyProvisioner("apps", callLog, {
        result: { changed: ["apps.social.enabled"], pending: [pending] },
      }),
    }

    const res = await runConfigApply({
      config: baseConfig,
      format: "json",
      dryRun: false,
      validateByok: true,
      echoSupplied: false,
      registry,
      seams: fakeSeams(),
      log: () => {},
    })

    expect(res.exitCode).toBe(0)
    expect(res.report.changed).toEqual(["org.created", "apps.social.enabled"])
    expect(res.report.unchanged).toEqual(["admin"])
    expect(res.report.pending).toEqual([pending])
    expect(res.report.sections.org).toEqual({ id: "org-1" })
    expect(res.report.sections.admin).toEqual({ id: "admin-1" })
  })
})

describe("an app named by an id it was renamed away from", () => {
  const renames = [
    { from: "rename-alpha", to: "rename-beta", webhookAlias: true, toolAliasDays: 60 },
  ]

  test("is applied to the renamed app, with a notice naming the new id", async () => {
    const seen: ProvisioningConfig[] = []
    const registry: ProvisionerRegistry = {
      apps: {
        key: "apps",
        async plan(_ctx, cfg) {
          seen.push(cfg as ProvisioningConfig)
          return { actions: [] }
        },
        async apply() {
          return {}
        },
      },
    }
    const lines: string[] = []
    const config: ProvisioningConfig = {
      ...baseConfig,
      apps: [
        { name: "rename-alpha", enable: true },
        { name: "tickets", enable: true },
      ],
      knowledge: { sources: [{ type: "folder", app: "rename-alpha", path: "/docs" }] },
    }
    const res = await runConfigApply({
      config,
      format: "json",
      dryRun: true,
      validateByok: false,
      echoSupplied: false,
      registry,
      seams: fakeSeams(),
      log: (m) => lines.push(m),
      renames,
    })
    expect(res.exitCode).toBe(0)
    expect(seen[0]?.apps?.map((a) => a.name)).toEqual(["rename-beta", "tickets"])
    expect(seen[0]?.knowledge?.sources?.map((s) => s.app)).toEqual(["rename-beta"])
    expect(lines.filter((l) => l.startsWith("notice:"))).toEqual([
      "notice: apps[0].name: rename-alpha is now rename-beta; applied as rename-beta (update the file)",
      "notice: knowledge.sources[0].app: rename-alpha is now rename-beta; applied as rename-beta (update the file)",
    ])
    // The caller's config is left as it was.
    expect(config.apps?.[0]?.name).toBe("rename-alpha")
  })

  test("role and agent scopes of the old id are applied as the renamed app's scopes, with a notice", async () => {
    const seen: ProvisioningConfig[] = []
    const registry: ProvisionerRegistry = {
      roles: {
        key: "roles",
        async plan(_ctx, cfg) {
          seen.push(cfg as ProvisioningConfig)
          return { actions: [] }
        },
        async apply() {
          return {}
        },
      },
    }
    const lines: string[] = []
    const config: ProvisioningConfig = {
      ...baseConfig,
      roles: [
        {
          name: "ops",
          scopes: [
            "rename-alpha:items:read",
            "tickets:*",
            "rename-alpha",
            "rename-alphabet:x:read",
          ],
        },
      ],
      agents: [
        {
          handle: "ops-bot",
          displayName: "Ops",
          scopes: ["rename-alpha:*", "rename-beta:items:write"],
        },
      ],
    }
    const res = await runConfigApply({
      config,
      format: "json",
      dryRun: true,
      validateByok: false,
      echoSupplied: false,
      registry,
      seams: fakeSeams(),
      log: (m) => lines.push(m),
      renames,
    })
    expect(res.exitCode).toBe(0)
    // A role keeps the renamed app's scopes instead of being reconciled down to a dead id.
    expect(seen[0]?.roles?.[0]?.scopes).toEqual([
      "rename-beta:items:read",
      "tickets:*",
      "rename-beta",
      "rename-alphabet:x:read",
    ])
    expect(seen[0]?.agents?.[0]?.scopes).toEqual(["rename-beta:*", "rename-beta:items:write"])
    expect(lines.filter((l) => l.startsWith("notice:"))).toEqual([
      "notice: roles[0].scopes[0]: rename-alpha:items:read is now rename-beta:items:read; applied as rename-beta:items:read (update the file)",
      "notice: roles[0].scopes[2]: rename-alpha is now rename-beta; applied as rename-beta (update the file)",
      "notice: agents[0].scopes[0]: rename-alpha:* is now rename-beta:*; applied as rename-beta:* (update the file)",
    ])
    expect(config.roles?.[0]?.scopes[0]).toBe("rename-alpha:items:read")
  })

  test("an id no app was renamed away from passes unchanged and says nothing", async () => {
    const lines: string[] = []
    const seen: ProvisioningConfig[] = []
    const registry: ProvisionerRegistry = {
      apps: {
        key: "apps",
        async plan(_ctx, cfg) {
          seen.push(cfg as ProvisioningConfig)
          return { actions: [] }
        },
        async apply() {
          return {}
        },
      },
    }
    await runConfigApply({
      config: { ...baseConfig, apps: [{ name: "rename-beta", enable: true }] },
      format: "json",
      dryRun: true,
      validateByok: false,
      echoSupplied: false,
      registry,
      seams: fakeSeams(),
      log: (m) => lines.push(m),
      renames,
    })
    expect(seen[0]?.apps?.map((a) => a.name)).toEqual(["rename-beta"])
    expect(lines.filter((l) => l.startsWith("notice:"))).toEqual([])
  })
})

describe("buildProvisionContext (correction #5 — lazy orgId)", () => {
  test("ctx.rls() reads the org-provisioner-set orgId, not the initial empty string", async () => {
    const captured: { orgId?: string } = {}
    const ctx = buildProvisionContext({
      log: () => {},
      validateByok: true,
      seams: fakeSeams(captured),
    })

    // At construction the orgId is empty.
    expect(ctx.orgId).toBe("")

    // The org provisioner sets it AFTER construction.
    ctx.orgId = "org-late-bound"

    // rls must read ctx.orgId lazily at call time → the late-bound value.
    await ctx.rls(async () => {})
    expect(captured.orgId).toBe("org-late-bound")
    expect(captured.orgId).not.toBe("")
  })

  test("ctx.priv() and ctx.sys() run their callbacks via the injected seams", async () => {
    const ctx = buildProvisionContext({ log: () => {}, validateByok: false, seams: fakeSeams() })
    ctx.orgId = "org-x"
    let privRan = false
    let sysRan = false
    await ctx.priv("reason", async () => {
      privRan = true
    })
    await ctx.sys("reason", async () => {
      sysRan = true
    })
    expect(privRan).toBe(true)
    expect(sysRan).toBe(true)
  })
})
