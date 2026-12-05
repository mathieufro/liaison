// SPDX-License-Identifier: FSL-1.1-ALv2
//
// kernel.product_code_rules and the resolve read: the rules round-trip through the tools a
// shipping app's settings forward to, one org never sees or writes another's rules (FORCE RLS),
// a SKU's own short_code attribute wins over the rules, and the stock_exclude attribute is typed.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import { extractRows, sql } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import { organizations, users } from "~/db/schema/kernel"
import { registerKernelAgentTools } from "~/modules/agent/tools/kernel-tools"
import {
  handleProductCodeRulesGet,
  handleProductCodeRulesSet,
  handleProductCodesResolve,
  summarizeProductCodeRulesSet,
} from "~/modules/agent/tools/product-attribute-tools"
import { toolRegistry } from "~/modules/apps/app-registries"
import {
  getProductCodeRules,
  resolveProductCodes,
  setProductCodeRules,
} from "~/modules/product-attributes/product-code-rules-store"
import { upsertProductAttributes } from "~/modules/product-attributes/service"

describe("kernel.product_code_rules", () => {
  const ORG_A = crypto.randomUUID()
  const ORG_B = crypto.randomUUID()
  const USER_A = crypto.randomUUID()
  const USER_B = crypto.randomUUID()
  const tag = ORG_A.slice(0, 8)

  const ctx = (orgId: string, userId: string): UserContext => ({
    actorType: "user",
    userId,
    orgId,
    scopes: ["*"],
    dimensionGrants: {},
  })

  beforeAll(async () => {
    for (const [org, user, name] of [
      [ORG_A, USER_A, "a"],
      [ORG_B, USER_B, "b"],
    ] as const) {
      await withSystemDb("product-code-rules-test-seed", async (db) => {
        await db
          .insert(organizations)
          .values({ id: org, name: `ProductCodes ${name}`, slug: `prod-codes-${name}-${tag}` })
        await db.insert(users).values({
          id: user,
          orgId: org,
          email: `prod-codes-${name}-${tag}@test.com`,
          name,
          passwordHash: "x",
        })
      })
    }
  })

  afterAll(async () => {
    await sql`DELETE FROM kernel.product_code_rules WHERE org_id IN (${ORG_A}, ${ORG_B})`
    await sql`DELETE FROM kernel.product_attributes WHERE org_id IN (${ORG_A}, ${ORG_B})`
    await sql`DELETE FROM kernel.users WHERE org_id IN (${ORG_A}, ${ORG_B})`
    await sql`DELETE FROM kernel.organizations WHERE id IN (${ORG_A}, ${ORG_B})`
  })

  it("gates the rules write like the per-SKU attribute write, with a card naming each change", async () => {
    await registerKernelAgentTools(ORG_A)
    const set = toolRegistry.get([ORG_A, "kernel", "product_code_rules_set"])
    const upsert = toolRegistry.get([ORG_A, "kernel", "product_attributes_upsert"])
    expect(upsert?.gated).toBe(true)
    expect(set?.gated).toBe(true)
    expect(set?.requiredScopes).toEqual(["kernel:products:write"])
    const card = await summarizeProductCodeRulesSet({
      aliases: [{ sku: "K1-HARDCOVER", code: "HC" }],
      strip_suffixes: [],
    })
    expect(card.lines).toEqual(["Strip suffixes: cleared", "Aliases: K1-HARDCOVER -> HC"])
  })

  it("reads the empty, unconfigured rules before anything is set", async () => {
    const got = await withRlsContext(ctx(ORG_A, USER_A), (tx) =>
      handleProductCodeRulesGet({}, { orgId: ORG_A, userId: USER_A, db: tx }),
    )
    expect(got).toEqual({
      strip_prefixes: [],
      strip_suffixes: [],
      aliases: [],
      ranks: [],
      configured: false,
    })
  })

  it("round-trips the rules, replacing only the fields sent, in one row", async () => {
    await withRlsContext(ctx(ORG_A, USER_A), (tx) =>
      handleProductCodeRulesSet(
        {
          strip_prefixes: ["ACME-"],
          strip_suffixes: ["-B2B"],
          aliases: [{ sku: "k1-hardcover", code: "HC" }],
          ranks: [{ code: "k1", rank: 1 }],
        },
        { orgId: ORG_A, userId: USER_A, db: tx },
      ),
    )
    const after = await withRlsContext(ctx(ORG_A, USER_A), (tx) =>
      handleProductCodeRulesSet(
        { aliases: [{ sku: "PLATE", code: "MP" }] },
        { orgId: ORG_A, userId: USER_A, db: tx },
      ),
    )
    const expected = {
      strip_prefixes: ["ACME-"],
      strip_suffixes: ["-B2B"],
      aliases: [{ sku: "PLATE", code: "MP" }],
      ranks: [{ code: "K1", rank: 1 }],
      configured: true,
    }
    expect(after).toEqual(expected)
    expect(
      await withRlsContext(ctx(ORG_A, USER_A), (tx) => getProductCodeRules(tx, ORG_A)),
    ).toEqual(expected)
    const rows = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM kernel.product_code_rules WHERE org_id = ${ORG_A}`
    expect(rows[0]?.n).toBe(1)
  })

  it("refuses a malformed alias, writing nothing", async () => {
    await expect(
      withRlsContext(ctx(ORG_A, USER_A), (tx) =>
        setProductCodeRules(tx, {
          orgId: ORG_A,
          userId: USER_A,
          input: { aliases: [{ sku: "K2", code: "WAY-TOO-LONG-CODE" }] },
        }),
      ),
    ).rejects.toThrow(/Invalid alias\(es\).*"K2"/)
    const got = await withRlsContext(ctx(ORG_A, USER_A), (tx) => getProductCodeRules(tx, ORG_A))
    expect(got.aliases).toEqual([{ sku: "PLATE", code: "MP" }])
  })

  it("keeps one org's rules invisible and unwritable to another", async () => {
    const theirs = await withRlsContext(ctx(ORG_B, USER_B), (tx) => getProductCodeRules(tx, ORG_A))
    expect(theirs.configured).toBe(false)
    const raw = await withRlsContext(ctx(ORG_B, USER_B), async (tx) =>
      extractRows<{ n: number }>(
        await tx.execute(drizzleSql`SELECT count(*)::int AS n FROM kernel.product_code_rules`),
      ),
    )
    expect(raw[0]?.n).toBe(0)
    await expect(
      withRlsContext(ctx(ORG_B, USER_B), (tx) =>
        setProductCodeRules(tx, {
          orgId: ORG_A,
          userId: USER_B,
          input: { strip_prefixes: ["X-"] },
        }),
      ),
    ).rejects.toThrow()
    const mine = await withRlsContext(ctx(ORG_A, USER_A), (tx) => getProductCodeRules(tx, ORG_A))
    expect(mine.strip_prefixes).toEqual(["ACME-"])
  })

  it("resolves SKUs: the short_code attribute first, then the org's rules", async () => {
    await withRlsContext(ctx(ORG_A, USER_A), (tx) =>
      upsertProductAttributes(tx, {
        orgId: ORG_A,
        userId: USER_A,
        items: [{ sku: "ACME-K1-PLATE-B2B", key: "short_code", value: "PL" }],
      }),
    )
    const out = await withRlsContext(ctx(ORG_A, USER_A), (tx) =>
      handleProductCodesResolve(
        { skus: ["ACME-K1-PLATE-B2B", "ACME-PLATE-B2B", "ACME-MYSTERY", "LOOSE"] },
        { orgId: ORG_A, userId: USER_A, db: tx },
      ),
    )
    expect(out.rows).toEqual([
      { sku: "ACME-K1-PLATE-B2B", code: "PL", source: "attribute", rank: 100 },
      { sku: "ACME-PLATE-B2B", code: "MP", source: "alias", rank: 100 },
      { sku: "ACME-MYSTERY", code: "MYSTERY", source: "rule", rank: 100 },
      { sku: "LOOSE", code: "LOOSE", source: "raw", rank: 100 },
    ])
    // Another org has no rules and no attributes: every SKU reads as it is, unranked.
    const other = await withRlsContext(ctx(ORG_B, USER_B), (tx) =>
      resolveProductCodes(tx, { orgId: ORG_B, skus: ["ACME-K1-PLATE-B2B"] }),
    )
    expect(other).toEqual([
      { sku: "ACME-K1-PLATE-B2B", code: "ACME-K1-PLATE-B2B", source: "raw", rank: null },
    ])
  })

  it("stores stock_exclude as a lower-cased boolean and refuses anything else", async () => {
    await withRlsContext(ctx(ORG_A, USER_A), (tx) =>
      upsertProductAttributes(tx, {
        orgId: ORG_A,
        userId: USER_A,
        items: [{ sku: "DEMO-1", key: "stock_exclude", value: " TRUE " }],
      }),
    )
    const rows = await sql<{ value: string }[]>`
      SELECT value FROM kernel.product_attributes
      WHERE org_id = ${ORG_A} AND sku = 'DEMO-1' AND key = 'stock_exclude'`
    expect(rows.map((r) => r.value)).toEqual(["true"])
    await expect(
      withRlsContext(ctx(ORG_A, USER_A), (tx) =>
        upsertProductAttributes(tx, {
          orgId: ORG_A,
          userId: USER_A,
          items: [{ sku: "DEMO-1", key: "stock_exclude", value: "yes" }],
        }),
      ),
    ).rejects.toThrow(/stock_exclude is "true" or "false"/)
  })
})
