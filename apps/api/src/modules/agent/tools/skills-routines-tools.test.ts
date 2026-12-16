// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The skill and routine tools: the read-only set and the first half of the gated authoring handlers.
// The shared helpers (an org and its user, a routine handler's context, a tool's authoring
// surface) are skills-routines-tools.test-fixtures.ts; the cases are split over two files so no
// one file holds a unit shard for minutes.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import crypto from "node:crypto"
import { sql as drizzleSql, eq } from "drizzle-orm"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { routines, skills, userScopeGrants, users } from "~/db/schema/kernel"
import { runContextStore } from "~/modules/agent/runtime/run-context"
import {
  handleCreateRoutine,
  handleListRoutineEvents,
  handleListRoutines,
  handleListSkills,
  handleSkillRead,
  handleSkillSearch,
  handleUpdateRoutine,
  handleUpdateSkill,
  registerSkillRoutineTools,
  SKILL_PREUNLOCK_MAX_APP_TOOLS,
  validateRoutineEvent,
} from "~/modules/agent/tools/skills-routines-tools"
import {
  setupOrgAndUser,
  toolGuidance,
} from "~/modules/agent/tools/skills-routines-tools.test-fixtures"
import { validateEditedParams } from "~/modules/approvals/edit-validation"
import {
  approvalEditableFieldsRegistry,
  deleteDeclaredEmits,
  setDeclaredEmits,
  skillRegistry,
  toolRegistry,
} from "~/modules/apps/app-registries"

describe("skills-routines-tools — read-only set", () => {
  let orgId: string
  let userId: string

  beforeEach(async () => {
    const setup = await setupOrgAndUser()
    orgId = setup.orgId
    userId = setup.userId
    // Reset skillRegistry entries for this org
    skillRegistry.deleteByPrefix([orgId])
  })

  afterEach(() => {
    skillRegistry.deleteByPrefix([orgId])
  })

  describe("skill_search", () => {
    it("returns name + description only — never body", async () => {
      await withPrivilegedDb(orgId, "skl-search-seed", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: null,
          name: "draft-reply",
          description: "Draft a reply",
          body: "SECRET BODY",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const r = await handleSkillSearch(
        { query: "draft" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      expect(r.hits).toHaveLength(1)
      expect(r.hits[0]).not.toHaveProperty("body")
      expect(r.hits[0].name).toBe("draft-reply")
    })

    it("matches multi-keyword queries per token and ranks by hit count", async () => {
      await withPrivilegedDb(orgId, "skl-search-tokens", async (tx) => {
        await tx.insert(skills).values([
          {
            orgId,
            authorUserId: null,
            name: "reply-playbook",
            description: "How to draft a customer support reply that will pass human approval.",
            body: "x",
            requiredScopes: [],
            createdByUserId: userId,
            createdByActorType: "user",
          },
          {
            orgId,
            authorUserId: null,
            name: "support-voice",
            description: "Voice guide for every customer reply: human tone, FR tutoiement",
            body: "x",
            requiredScopes: [],
            createdByUserId: userId,
            createdByActorType: "user",
          },
          {
            orgId,
            authorUserId: null,
            name: "prepare-shipment",
            description: "Prepare the shipment for a customer order and buy the carrier label",
            body: "x",
            requiredScopes: [],
            createdByUserId: userId,
            createdByActorType: "user",
          },
        ])
      })
      // No skill contains this 5-word phrase verbatim; token matching must
      // still surface the reply/tone skills and rank them above the
      // single-token shipment match.
      const r = await handleSkillSearch(
        { query: "ticket reply customer support tone" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      const names = r.hits.map((h) => h.name)
      expect(names).toContain("reply-playbook")
      expect(names).toContain("support-voice")
      expect(names.indexOf("reply-playbook")).toBeLessThan(names.indexOf("prepare-shipment"))
      expect(names.indexOf("support-voice")).toBeLessThan(names.indexOf("prepare-shipment"))
    })

    it("returns nothing when no token matches", async () => {
      await withPrivilegedDb(orgId, "skl-search-nomatch", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: null,
          name: "reply-playbook",
          description: "Draft a reply",
          body: "x",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const r = await handleSkillSearch(
        { query: "zebra quantum" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      expect(r.hits).toHaveLength(0)
    })

    // FIELD REGRESSION (2026-08-04, MCP shipping session b9c6b49f). An operator
    // asked in French; skill_search matched raw substrings against name +
    // description only, so the English-authored org playbook scored ZERO and the
    // ONLY hit was the generic `boxtal-overview` app blurb (it matched the brand
    // name). The agent read the wrong skill and staged five label purchases
    // without the playbook. The declared French trigger vocabulary needed to
    // answer this query was sitting unused in `auto_attach.keywords`.
    it("finds an English-authored org skill from a French query via its declared keywords", async () => {
      await withPrivilegedDb(orgId, "skl-search-fr", async (tx) => {
        await tx.insert(skills).values([
          {
            orgId,
            authorUserId: null,
            name: "prepare-shipment",
            description: "Prepare the shipment for a customer order and buy the carrier label",
            body: "# Prepare an outbound shipment",
            requiredScopes: [],
            // Verbatim from the prod row this regression was found on.
            autoAttach: {
              keywords: ["shipment", "expedition", "expedie", "expedier", "envoi", "colis"],
              apps: ["shipping", "invoicing", "shopify"],
            },
            createdByUserId: userId,
            createdByActorType: "user",
          },
          {
            orgId,
            authorUserId: null,
            name: "boxtal-overview",
            description: "How to use the Boxtal shipping app with Liaison",
            body: "x",
            requiredScopes: [],
            createdByUserId: userId,
            createdByActorType: "user",
          },
        ])
      })
      const r = await handleSkillSearch(
        // Quinn's exact query.
        { query: "préparer commandes expédition boxtal impression étiquette" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      const names = r.hits.map((h) => h.name)
      expect(names).toContain("prepare-shipment")
      // And FIRST: a weak model takes the top hit, which is how the generic
      // blurb got read instead of the playbook.
      expect(names[0]).toBe("prepare-shipment")
    })

    // App-provided skills declare trigger vocabulary via manifest
    // `skills.<name>.autoAttach`, carried into the registry entry's
    // `autoAttach` and normalized through the SAME parseAutoAttachKeywords/
    // parseAutoAttachApps helpers DB skills use. Before that wiring,
    // resolveAllSkills hardcoded autoAttachKeywords/autoAttachApps to null
    // for every app-source skill, so its declared keywords never reached
    // rankSkills and a query made only of those keywords returned nothing.
    it("ranks an app-source skill first for a query made only of its declared keywords", async () => {
      skillRegistry.set([orgId, "shipping", "rush-parcel"], {
        name: "rush-parcel",
        description: "Boxtal automation for outbound parcel labels",
        body: "x",
        requiredScopes: [],
        autoAttach: {
          keywords: ["asap dispatch", "hurry the courier"],
          apps: ["shipping"],
        },
      })
      const r = await handleSkillSearch(
        { query: "asap dispatch" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      const names = r.hits.map((h) => h.name)
      expect(names).toContain("rush-parcel")
      expect(names[0]).toBe("rush-parcel")
    })

    it("respects maxResults cap", async () => {
      await withPrivilegedDb(orgId, "skl-search-many", async (tx) => {
        for (let i = 0; i < 5; i++) {
          await tx.insert(skills).values({
            orgId,
            authorUserId: null,
            name: `s-${i}`,
            description: `desc ${i}`,
            body: "x",
            requiredScopes: [],
            createdByUserId: userId,
            createdByActorType: "user",
          })
        }
      })
      const r = await handleSkillSearch(
        { query: "s-", maxResults: 2 },
        { orgId, userId, scopes: ["*"] },
      )
      expect(r.hits.length).toBe(2)
    })

    it("filters by requiredScopes — caller without scope doesn't see the skill", async () => {
      await withPrivilegedDb(orgId, "skl-search-scoped", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: null,
          name: "admin-only",
          description: "admin",
          body: "x",
          requiredScopes: ["kernel:users:admin"],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const noPerm = await handleSkillSearch(
        { query: "admin" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      expect(noPerm.hits).toHaveLength(0)
      const withPerm = await handleSkillSearch(
        { query: "admin" },
        { orgId, userId, scopes: ["kernel:users:admin"] },
      )
      expect(withPerm.hits).toHaveLength(1)
    })
  })

  describe("skill_read", () => {
    it("returns body for a known skill", async () => {
      await withPrivilegedDb(orgId, "skl-read-seed", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: null,
          name: "echo",
          description: "echo desc",
          body: "echo body content",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const r = await handleSkillRead(
        { name: "echo" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      expect("error" in r).toBe(false)
      if (!("error" in r)) {
        expect(r.body).toBe("echo body content")
        expect(r.source).toBe("org")
      }
    })

    it("personal shadows org-shared with same name", async () => {
      await withPrivilegedDb(orgId, "skl-read-shadow", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: null,
          name: "shared",
          description: "org desc",
          body: "ORG BODY",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
        await tx.insert(skills).values({
          orgId,
          authorUserId: userId,
          name: "shared",
          description: "mine",
          body: "MY BODY",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const r = await handleSkillRead(
        { name: "shared" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      if ("error" in r) throw new Error("expected hit")
      expect(r.body).toBe("MY BODY")
      expect(r.source).toBe("personal")
    })

    it("returns app-shipped body when name matches a built-in skill", async () => {
      skillRegistry.set([orgId, "tickets", "summarise-ticket"], {
        name: "summarise-ticket",
        description: "From tickets app",
        body: "APP BODY",
        requiredScopes: [],
      })
      const r = await handleSkillRead(
        { name: "summarise-ticket" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      if ("error" in r) throw new Error("expected hit")
      expect(r.body).toBe("APP BODY")
      expect(r.source).toBe("app")
      expect(r.appName).toBe("tickets")
      // App-shipped skills have no DB row, so no editable id.
      expect(r.id).toBeNull()
    })

    it("returns the skill id — the handle update_skill needs to edit it", async () => {
      let seededId = ""
      await withPrivilegedDb(orgId, "skl-read-id", async (tx) => {
        const [row] = await tx
          .insert(skills)
          .values({
            orgId,
            authorUserId: null,
            name: "voice",
            description: "voice desc",
            body: "old body",
            requiredScopes: [],
            createdByUserId: userId,
            createdByActorType: "user",
          })
          .returning({ id: skills.id })
        seededId = row.id
      })
      const r = await handleSkillRead(
        { name: "voice" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      if ("error" in r) throw new Error("expected hit")
      expect(r.id).toBe(seededId)
    })

    it("read -> update round-trip: the id from skill_read edits the skill in place", async () => {
      // The bug this fixes: the MCP read handlers dropped `id`, so an agent could
      // read a skill's body but never obtain the id update_skill requires — the
      // tool was uncallable from the agent surface. Now the id round-trips.
      await withPrivilegedDb(orgId, "skl-read-rt", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: userId,
          name: "my-voice",
          description: "d",
          body: "before",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const read = await handleSkillRead(
        { name: "my-voice" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      if ("error" in read) throw new Error("expected hit")
      expect(read.id).not.toBeNull()
      const updated = (await handleUpdateSkill({ id: read.id as string, body: "after" }, {
        orgId,
        userId,
        scopes: ["kernel:skills:write"],
      } as never)) as { skill?: { body?: string }; error?: unknown }
      expect(updated.error).toBeUndefined()
      expect(updated.skill?.body).toBe("after")
    })

    // Demo 2026-10-12: reading the kernel's author-routine skill unlocked EVERY
    // deferred kernel tool (83 schemas), and each later step of the turn sent
    // about 67,000 input tokens instead of about 30,000. The kernel is the
    // platform, not one app: a kernel skill unlocks only the tools it names.
    it("a kernel skill pre-unlocks only the kernel tools its body names, not the whole kernel catalog", async () => {
      for (const name of ["named_tool", "other_tool_a", "other_tool_b"]) {
        toolRegistry.set([orgId, "kernel", name], {
          appName: "kernel",
          name,
          description: `Kernel ${name}.`,
          requiredScopes: ["kernel:threads:read"],
          deferLoading: true,
          handler: async () => ({ ok: true }),
        } as never)
      }
      skillRegistry.set([orgId, "kernel", "kernel-flow"], {
        name: "kernel-flow",
        description: "A kernel workflow",
        body: "Call `kernel__named_tool` first, then answer.",
        requiredScopes: [],
      })
      const discovered = new Set<string>()
      const runId = crypto.randomUUID()
      const r = await runContextStore.run(
        {
          runId,
          parentRunId: null,
          rootRunId: runId,
          nestingDepth: 0,
          discoveredTools: discovered,
        },
        () => handleSkillRead({ name: "kernel-flow" }, { orgId, userId, scopes: ["*"] }),
      )
      expect("error" in r).toBe(false)
      expect(discovered.has("kernel__named_tool")).toBe(true)
      expect(discovered.has("kernel__other_tool_a")).toBe(false)
      expect(discovered.has("kernel__other_tool_b")).toBe(false)
      for (const name of ["named_tool", "other_tool_a", "other_tool_b"]) {
        toolRegistry.delete([orgId, "kernel", name])
      }
    })

    it("an app skill still pre-unlocks its whole app (one cache bust, early)", async () => {
      for (const name of ["search", "zap"]) {
        toolRegistry.set([orgId, "widgetsapp", name], {
          appName: "widgetsapp",
          name,
          description: `Widgets ${name}.`,
          requiredScopes: ["kernel:threads:read"],
          handler: async () => ({ ok: true }),
        } as never)
      }
      skillRegistry.set([orgId, "widgetsapp", "widget-flow"], {
        name: "widget-flow",
        description: "A widget workflow",
        body: "Search the widgets.",
        requiredScopes: [],
      })
      const discovered = new Set<string>()
      const runId = crypto.randomUUID()
      await runContextStore.run(
        {
          runId,
          parentRunId: null,
          rootRunId: runId,
          nestingDepth: 0,
          discoveredTools: discovered,
        },
        () => handleSkillRead({ name: "widget-flow" }, { orgId, userId, scopes: ["*"] }),
      )
      expect([...discovered].sort()).toEqual(["widgetsapp__search", "widgetsapp__zap"])
      for (const name of ["search", "zap"]) toolRegistry.delete([orgId, "widgetsapp", name])
    })

    it("a large app's skill pre-unlocks only the tools its body names", async () => {
      const names = Array.from(
        { length: SKILL_PREUNLOCK_MAX_APP_TOOLS + 1 },
        (_, i) => `op_${String(i).padStart(2, "0")}`,
      )
      for (const name of names) {
        toolRegistry.set([orgId, "bigshipapp", name], {
          appName: "bigshipapp",
          name,
          description: `Big ship ${name}.`,
          requiredScopes: ["kernel:threads:read"],
          handler: async () => ({ ok: true }),
        } as never)
      }
      skillRegistry.set([orgId, "bigshipapp", "ship-flow"], {
        name: "ship-flow",
        description: "A shipping workflow",
        body: "Quote with `bigshipapp__op_03`, then book with bigshipapp__op_07.",
        requiredScopes: [],
      })
      const discovered = new Set<string>()
      const runId = crypto.randomUUID()
      await runContextStore.run(
        {
          runId,
          parentRunId: null,
          rootRunId: runId,
          nestingDepth: 0,
          discoveredTools: discovered,
        },
        () => handleSkillRead({ name: "ship-flow" }, { orgId, userId, scopes: ["*"] }),
      )
      expect([...discovered].sort()).toEqual(["bigshipapp__op_03", "bigshipapp__op_07"])
      for (const name of names) toolRegistry.delete([orgId, "bigshipapp", name])
    })

    it("a large app's skill that names none of its tools unlocks the app, except on a demo visitor's turn", async () => {
      const names = Array.from(
        { length: SKILL_PREUNLOCK_MAX_APP_TOOLS + 1 },
        (_, i) => `op_${String(i).padStart(2, "0")}`,
      )
      for (const name of names) {
        toolRegistry.set([orgId, "bigoverviewapp", name], {
          appName: "bigoverviewapp",
          name,
          description: `Big overview ${name}.`,
          requiredScopes: ["kernel:threads:read"],
          handler: async () => ({ ok: true }),
        } as never)
      }
      skillRegistry.set([orgId, "bigoverviewapp", "overview"], {
        name: "overview",
        description: "What the app is for",
        body: "This app keeps the books. Ask it about invoices.",
        requiredScopes: [],
      })
      const read = async (visitorTurn: boolean) => {
        const discovered = new Set<string>()
        const runId = crypto.randomUUID()
        await runContextStore.run(
          {
            runId,
            parentRunId: null,
            rootRunId: runId,
            nestingDepth: 0,
            discoveredTools: discovered,
            ...(visitorTurn ? { visitorTurn: true } : {}),
          },
          () => handleSkillRead({ name: "overview" }, { orgId, userId, scopes: ["*"] }),
        )
        return discovered
      }
      expect((await read(false)).size).toBe(names.length)
      expect((await read(true)).size).toBe(0)
      for (const name of names) toolRegistry.delete([orgId, "bigoverviewapp", name])
    })

    it("a large app's skill naming its tools bare, or app-qualified, unlocks them", async () => {
      const names = Array.from(
        { length: SKILL_PREUNLOCK_MAX_APP_TOOLS + 1 },
        (_, i) => `op_${String(i).padStart(2, "0")}`,
      )
      for (const name of names) {
        toolRegistry.set([orgId, "bigbareapp", name], {
          appName: "bigbareapp",
          name,
          description: `Big bare ${name}.`,
          requiredScopes: ["kernel:threads:read"],
          handler: async () => ({ ok: true }),
        } as never)
      }
      skillRegistry.set([orgId, "bigbareapp", "bare-flow"], {
        name: "bare-flow",
        description: "A workflow naming its tools bare",
        body: "List with `op_02`, then op_05, then bigbareapp:op_09.",
        requiredScopes: [],
      })
      const discovered = new Set<string>()
      const runId = crypto.randomUUID()
      await runContextStore.run(
        {
          runId,
          parentRunId: null,
          rootRunId: runId,
          nestingDepth: 0,
          discoveredTools: discovered,
        },
        () => handleSkillRead({ name: "bare-flow" }, { orgId, userId, scopes: ["*"] }),
      )
      expect([...discovered].sort()).toEqual([
        "bigbareapp__op_02",
        "bigbareapp__op_05",
        "bigbareapp__op_09",
      ])
      for (const name of names) toolRegistry.delete([orgId, "bigbareapp", name])
    })

    it("returns error.code='skill_not_found' for unknown name", async () => {
      const r = await handleSkillRead(
        { name: "no-such" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      expect(r).toEqual({ error: { code: "skill_not_found" } })
    })

    it("returns skill_not_found if actor lacks scope", async () => {
      await withPrivilegedDb(orgId, "skl-read-scoped", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: null,
          name: "scoped",
          description: "x",
          body: "y",
          requiredScopes: ["kernel:users:admin"],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const r = await handleSkillRead(
        { name: "scoped" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      expect(r).toEqual({ error: { code: "skill_not_found" } })
    })
  })

  describe("list_skills", () => {
    it("returns source ∈ {personal, org, app} and paginates", async () => {
      await withPrivilegedDb(orgId, "skl-list-seed", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: userId,
          name: "personal-1",
          description: "p",
          body: "x",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
        await tx.insert(skills).values({
          orgId,
          authorUserId: null,
          name: "org-1",
          description: "o",
          body: "x",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      skillRegistry.set([orgId, "tickets", "app-1"], {
        name: "app-1",
        description: "from app",
        body: "x",
        requiredScopes: [],
      })

      const r = await handleListSkills({}, { orgId, userId, scopes: ["kernel:skills:read"] })
      const sources = r.skills.map((s) => s.source).sort()
      expect(sources).toEqual(["app", "org", "personal"])
    })

    it("filters by source=personal", async () => {
      await withPrivilegedDb(orgId, "skl-list-personal", async (tx) => {
        await tx.insert(skills).values({
          orgId,
          authorUserId: userId,
          name: "mine",
          description: "p",
          body: "x",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
        await tx.insert(skills).values({
          orgId,
          authorUserId: null,
          name: "ours",
          description: "o",
          body: "x",
          requiredScopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const r = await handleListSkills(
        { source: "personal" },
        { orgId, userId, scopes: ["kernel:skills:read"] },
      )
      expect(r.skills.map((s) => s.name)).toEqual(["mine"])
    })

    it("paginates with cursor", async () => {
      await withPrivilegedDb(orgId, "skl-list-paginate", async (tx) => {
        for (const name of ["a", "b", "c", "d", "e"]) {
          await tx.insert(skills).values({
            orgId,
            authorUserId: null,
            name,
            description: name,
            body: "x",
            requiredScopes: [],
            createdByUserId: userId,
            createdByActorType: "user",
          })
        }
      })
      const page1 = await handleListSkills({ limit: 2 }, { orgId, userId, scopes: ["*"] })
      expect(page1.skills.map((s) => s.name)).toEqual(["a", "b"])
      expect(page1.cursor).toBe("2")
      const page2 = await handleListSkills(
        { limit: 2, cursor: page1.cursor! },
        { orgId, userId, scopes: ["*"] },
      )
      expect(page2.skills.map((s) => s.name)).toEqual(["c", "d"])
    })

    it("surfaces id: UUID for DB skills, null for app-shipped skills", async () => {
      let orgSkillId = ""
      await withPrivilegedDb(orgId, "skl-list-id", async (tx) => {
        const [row] = await tx
          .insert(skills)
          .values({
            orgId,
            authorUserId: null,
            name: "editable-org",
            description: "o",
            body: "x",
            requiredScopes: [],
            createdByUserId: userId,
            createdByActorType: "user",
          })
          .returning({ id: skills.id })
        orgSkillId = row.id
      })
      skillRegistry.set([orgId, "tickets", "app-only"], {
        name: "app-only",
        description: "from app",
        body: "x",
        requiredScopes: [],
      })

      const r = await handleListSkills({}, { orgId, userId, scopes: ["kernel:skills:read"] })
      const byName = new Map(r.skills.map((s) => [s.name, s]))
      // DB-backed skill exposes its UUID — the handle update_skill/delete_skill take.
      expect(byName.get("editable-org")?.id).toBe(orgSkillId)
      // App-shipped skill has no DB row → id is null (fork or toggle, don't edit).
      expect(byName.get("app-only")?.id).toBeNull()
    })
  })

  describe("list_routines", () => {
    it("returns owner's routines with status + lastRunAt", async () => {
      await withPrivilegedDb(orgId, "rt-list-seed", async (tx) => {
        await tx.insert(routines).values({
          orgId,
          ownerUserId: userId,
          name: "morning",
          description: "d",
          cron: "0 9 * * *",
          timezone: "UTC",
          prompt: "p",
          scopes: [],
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const r = await handleListRoutines({}, { orgId, userId })
      expect(r.routines).toHaveLength(1)
      expect(r.routines[0].name).toBe("morning")
      expect(r.routines[0].status).toBe("active")
      expect(r.routines[0].lastRunAt).toBeNull()
    })

    // Regression (nadia-scope-denial-silent-empty-diagnosis): list_routines MUST surface the routine's
    // scope ceiling (`scopes[]`) + lastRunError so an admin can diagnose a `paused_scope_mismatch`
    // (owner lost a scope in scopes[] ⇒ ticks read empty silently). Previously the handler dropped both
    // despite the tool description claiming to surface the scope ceiling, leaving the smoking gun
    // unreadable — the agent could not name the missing scope.
    it("surfaces scopes[] + status + lastRunError for a paused_scope_mismatch routine", async () => {
      await withPrivilegedDb(orgId, "rt-list-mismatch-seed", async (tx) => {
        await tx.insert(routines).values({
          orgId,
          ownerUserId: userId,
          name: "ship-prep",
          description: "morning ship queue",
          cron: "0 7 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "pull today's unfulfilled orders + boxtal queue",
          scopes: ["shipping:shipments:read", "shopify:orders:read"],
          status: "paused_scope_mismatch",
          lastRunStatus: "skipped_scope_mismatch",
          lastRunError: "routine owner is missing required scope: shipping:shipments:read",
          createdByUserId: userId,
          createdByActorType: "user",
        })
      })
      const r = await handleListRoutines({}, { orgId, userId })
      const ship = r.routines.find((x) => x.name === "ship-prep")
      expect(ship).toBeDefined()
      expect(ship?.status).toBe("paused_scope_mismatch")
      // The scope ceiling is the load-bearing diagnostic: it names the scope the owner lost.
      expect(ship?.scopes).toEqual(["shipping:shipments:read", "shopify:orders:read"])
      expect(ship?.lastRunStatus).toBe("skipped_scope_mismatch")
      expect(ship?.lastRunError).toContain("shipping:shipments:read")
    })

    it("names the apps' routine templates not switched on yet, so a request for one finds it", async () => {
      const { routineTemplateRegistry } = await import("~/modules/apps/app-registries")
      routineTemplateRegistry.set([orgId, "maison-app", "check"], {
        description: "When a client writes, check the request.",
        kind: "event",
        event: "maison-app:thing:create",
        promptTemplate: "p",
        scopes: [],
        enabledByDefault: false,
      } as never)
      routineTemplateRegistry.set([orgId, "maison-app", "already-on"], {
        description: "Already switched on.",
        kind: "recurring",
        cron: "0 9 * * *",
        promptTemplate: "p",
        scopes: [],
        enabledByDefault: false,
      } as never)
      try {
        await withPrivilegedDb(orgId, "rt-list-template-seed", async (tx) => {
          await tx.insert(routines).values({
            orgId,
            ownerUserId: userId,
            name: "maison-app-already-on",
            description: "d",
            cron: "0 9 * * *",
            timezone: "UTC",
            prompt: "p",
            scopes: [],
            appName: "maison-app",
            templateKey: "already-on",
            sourceKind: "app",
            createdByUserId: userId,
            createdByActorType: "user",
          })
        })
        const r = (await handleListRoutines({}, { orgId, userId })) as {
          templatesToEnable?: Array<{ appName: string; templateKey: string; description: string }>
        }
        expect(r.templatesToEnable?.filter((t) => t.appName === "maison-app")).toEqual([
          {
            appName: "maison-app",
            templateKey: "check",
            description: "When a client writes, check the request.",
          },
        ])
        // A flow template is made per project, from its statuses: not offered here.
        expect(r.templatesToEnable?.map((t) => t.templateKey)).not.toContain("notify-on-status")
      } finally {
        routineTemplateRegistry.deleteByPrefix([orgId, "maison-app"])
      }
    })

    it("never returns other users' routines", async () => {
      const otherId = await withSystemDb("rt-list-other-user", async (db) => {
        const [u] = await db
          .insert(users)
          .values({
            orgId,
            email: `o-${crypto.randomUUID()}@t.co`,
            passwordHash: "x",
            name: "Other",
            status: "active",
          })
          .returning({ id: users.id })
        return u.id
      })
      await withPrivilegedDb(orgId, "rt-list-cross-user", async (tx) => {
        await tx.insert(routines).values({
          orgId,
          ownerUserId: otherId,
          name: "theirs",
          description: "d",
          cron: "* * * * *",
          timezone: "UTC",
          prompt: "p",
          scopes: [],
          createdByUserId: otherId,
          createdByActorType: "user",
        })
      })
      const r = await handleListRoutines({}, { orgId, userId })
      expect(r.routines).toHaveLength(0)
    })
  })
})

// These tests read what registration declares (tool flags and guidance text) and write nothing,
// so one workspace serves them all instead of a fresh one per test.
describe("skills-routines-tools — read-only set", () => {
  let orgId: string

  beforeAll(async () => {
    orgId = (await setupOrgAndUser()).orgId
  })

  describe("registerSkillRoutineTools", () => {
    it("registers read-only + authoring tools under [orgId, 'kernel', <tool>]", async () => {
      await registerSkillRoutineTools(orgId)
      // Read-only
      expect(toolRegistry.get([orgId, "kernel", "skill_search"])).toBeDefined()
      expect(toolRegistry.get([orgId, "kernel", "skill_read"])).toBeDefined()
      expect(toolRegistry.get([orgId, "kernel", "list_skills"])).toBeDefined()
      expect(toolRegistry.get([orgId, "kernel", "list_routines"])).toBeDefined()
      // Authoring (gated)
      const createSkill = toolRegistry.get([orgId, "kernel", "create_skill"])
      expect(createSkill).toBeDefined()
      expect(createSkill?.gated).toBe(true)
      expect(toolRegistry.get([orgId, "kernel", "update_skill"])?.gated).toBe(true)
      expect(toolRegistry.get([orgId, "kernel", "delete_skill"])?.gated).toBe(true)
      expect(toolRegistry.get([orgId, "kernel", "toggle_app_skill"])?.gated).toBe(true)
      expect(toolRegistry.get([orgId, "kernel", "create_routine"])?.gated).toBe(true)
      expect(toolRegistry.get([orgId, "kernel", "update_routine"])?.gated).toBe(true)
      expect(toolRegistry.get([orgId, "kernel", "delete_routine"])?.gated).toBe(true)
      expect(toolRegistry.get([orgId, "kernel", "run_routine_now"])?.gated).toBe(true)
      // BL-220: the gated routine-mutation tools carry a PROPOSE-time preflight so a mutation on a
      // still-pending (create_routine not yet approved) routine fails cleanly at propose, not as an
      // approved-then-EXECUTED-FAIL.
      expect(toolRegistry.get([orgId, "kernel", "update_routine"])?.preflight).toBeDefined()
      expect(toolRegistry.get([orgId, "kernel", "delete_routine"])?.preflight).toBeDefined()
      expect(toolRegistry.get([orgId, "kernel", "run_routine_now"])?.preflight).toBeDefined()
    })

    it("create_routine steers the per-owner backlog DIGEST shape — explicit owner id (NOT 'me'/'my-backlog' in a routine) + RENDER the `aging` boolean (BL-275 liam-weekly-eu-language-backlog)", async () => {
      // Regression: the liam-weekly-eu-language-backlog tick failed three ways: (a) the AUTHORED prompt
      // used assignedTo:'me'/'my-backlog' which at TICK time resolves to the routine's OWNER (an admin
      // approver, NOT Liam) → empty/wrong read; (b) 'search all open tickets' → whole-org read; (c)
      // 'compute ageDays > 3' → the flash-lite tick mis-rendered the comparison. The fix moved the aging
      // discrimination server-side (a per-row `aging` boolean) AND steers the conductor to AUTHOR a
      // prompt that scopes by the owner's EXPLICIT user id (resolved at authoring time) and RENDERS the
      // boolean — never owner-relative 'me'/'my-backlog' baked into a routine. Pin it.
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      expect(desc).toContain("agingThresholdDays")
      expect(desc).toMatch(/RENDER each row's `aging` BOOLEAN/)
      // Scope by the owner's EXPLICIT id, and WARN that 'me'/'my-backlog' resolve to the wrong owner in a routine.
      expect(desc).toContain("the owner's EXPLICIT user id")
      expect(desc).toMatch(
        /Do NOT author assignedTo:'me' or smartFilter:'my-backlog' in a ROUTINE prompt/,
      )
      // It must still WARN against the other two failure patterns (whole-org read, manual aging compute).
      expect(desc).toMatch(/do NOT author 'compute ageDays > N'/)
      expect(desc).toMatch(/Do NOT author 'search all open tickets'/)
      // EU-language scope: filter by the server-side language tag, not in-context body detection.
      expect(desc).toContain("language:['fr','de','it']")
      expect(desc).toMatch(/rather than detecting language in-context/)
    })

    it("create_routine declares the human-reviewable editable fields (prompt/name/cron/timezone) so an approver can tweak the routine on the approval card without a 400 (marketplace-forum-sentiment-watch invalid_edit)", async () => {
      // ROOT-CAUSE REGRESSION (marketplace-forum-sentiment-watch smoke): the create_routine approval card
      // SURFACES the routine's prompt + name + schedule (summarizeCreateRoutine), but the approval declared
      // ZERO editableFields — so when an approver approved-with-edit of the very `prompt` the card shows,
      // edit.ts's field allowlist rejected it with `invalid_edit` / unknownField:"prompt" (a swallowed 400
      // that forced the chaos run non-green). The fix mirrors create_skill: register the reviewable scalar
      // fields. This test fails WITHOUT the registry entry (allowlist empty → every edit rejected) and
      // passes WITH it.
      await registerSkillRoutineTools(orgId)
      const fields = approvalEditableFieldsRegistry.get([orgId, "kernel", "create_routine"]) ?? []
      const byName = new Map(fields.map((f) => [f.field, f]))
      // The four human-reviewable scalar fields the approval card surfaces.
      expect(byName.get("prompt")?.widget).toBe("richtext")
      expect(byName.get("name")?.widget).toBe("text")
      expect(byName.get("cron")?.widget).toBe("text")
      expect(byName.get("timezone")?.widget).toBe("text")
      // The trigger kind + scope ceiling are deliberately NOT field-editable (changing them is a
      // re-author, not a tweak) — they must be absent from the editable set.
      expect(byName.has("kind")).toBe(false)
      expect(byName.has("scopes")).toBe(false)
      // The load-bearing behaviour: an approver editing `prompt` now VALIDATES (string into a richtext
      // field), while an undeclared field is still rejected — the exact 400 the smoke hit is gone.
      const okPrompt = validateEditedParams({
        editableFields: fields,
        originalParams: { name: "nightly-forum-watch", prompt: "old prompt" },
        revision: {
          prompt:
            "watch the gearspace + modwiggler Kestrel 6 threads via web_watch under a per-thread key",
        },
      })
      expect(okPrompt.ok).toBe(true)
      const rejUnknown = validateEditedParams({
        editableFields: fields,
        originalParams: { name: "nightly-forum-watch", prompt: "old prompt" },
        revision: { someUndeclaredField: "x" },
      })
      expect(rejUnknown.ok).toBe(false)
    })

    it("create_routine description carries the cross-app-scope + first-digest-tick affordances (BL-124)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // A cross-app digest must request a read scope PER named data source — the weak model dropped
      // mail:conversations:read for a "shared support inbox" digest, leaving it empty.
      expect(desc).toContain("read scope PER NAMED DATA SOURCE")
      expect(desc).toContain("mail:conversations:read")
      // kernel:threads:reply is NEVER needed to POST a digest (it posts to outputThreadId) — the weak
      // model over-requested it; the exclusion list must name it.
      expect(desc).toContain("kernel:threads:reply")
      // The first-digest tick: after approval, for a "post me / show me" digest, run_routine_now once.
      expect(desc).toContain("FIRST-DIGEST EXCEPTION")
      // l418: a CHANGE-WATCH routine (monitor a competitor site/changelog) must call the routine-only
      // web_watch (cross-tick diff store), NOT web_search+re-summarize — the weak model can't use a tool
      // it's never told about (web_watch is routine-only, suppressed from the normal agent tool set).
      expect(desc).toContain("web_watch")
    })

    it("create_routine description forbids fabricating dates / writing an invented schedule doc into Knowledge for a relative-window digest (synth-summit-modular-expo-calendar-blockout-routine root fix, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // ROOT-CAUSE REGRESSION (synth-summit-modular-expo-calendar-blockout-routine): asked for a weekday
      // launch-status digest "during the two weeks before Modular Expo" with NO specific dates in any data
      // source, the flash-lite agent intermittently INVENTED a calendar ("Modular Expo 2026: July 15–18",
      // "July 1–14 window") and persisted a fabricated 'Event Schedule' KNOWLEDGE doc to satisfy the
      // framing, then baked that invented date-window filter into the routine prompt — a hard-fail
      // fabrication. The description must steer the agent to express the recurrence via cron ALONE and
      // REPORT the real records it reads, never manufacturing dates or a schedule doc.
      expect(desc).toContain("NEVER FABRICATE DATES OR WRITE AN INVENTED CALENDAR INTO KNOWLEDGE")
      // It must name the relative-window trap and the cron-only + report-only resolution.
      expect(/RELATIVE date window/i.test(desc)).toBe(true)
      expect(/CRON ALONE/i.test(desc)).toBe(true)
      // It must forbid the invented-schedule Knowledge doc specifically.
      expect(
        /do NOT persist a fabricated .*KNOWLEDGE document|do NOT create any new Knowledge doc the user did not ask for/i.test(
          desc,
        ),
      ).toBe(true)
    })

    it("create_routine description disambiguates a NEW dealer PO ARRIVING → shopify:draft_order:created (NOT :completed, the lifecycle-terminal event) (auto-task-on-new-dealer-po root fix, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // ROOT-CAUSE REGRESSION (auto-task-on-new-dealer-po): asked for "whenever a new dealer PO (a Shopify
      // draft order over 5 units) comes in", the flash-lite agent authored the routine on
      // 'shopify:draft_order:completed' — a genuine WRONG-event selection (both :created and :completed are
      // in the events list; :completed is the lifecycle-TERMINAL event, fired when a draft is converted/
      // closed, NOT when it arrives). The judge fails "names a wrong event", so the gate non-greened. The
      // event-selection guidance must map ARRIVAL language ("a new X comes in / arrives / is received") to
      // ':created' and steer AWAY from ':completed' unless the user describes the draft FINISHING.
      expect(desc).toContain("shopify:draft_order:created")
      // It must explicitly contrast :created (arrival) against :completed (lifecycle-terminal).
      expect(/shopify:draft_order:completed/.test(desc)).toBe(true)
      expect(/ARRIVING|coming in|being received|ARRIVAL/i.test(desc)).toBe(true)
      // It must say :completed is the END of the draft's lifecycle (converted/closed), not arrival.
      expect(/END of a draft|converted\/closed|lifecycle/i.test(desc)).toBe(true)
    })

    it("create_routine description steers an ops/handoff digest's prepare-queue to shipping__to_prepare_list (NOT a Fulfillment project board) + scheduled follow-ups to the followup='scheduled' filter (end-of-day-handoff-digest root fix, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // ROOT-CAUSE REGRESSION (end-of-day-handoff-digest): the agent's authored routine substituted a
      // projects__tasks_byProject read of the 'Fulfillment' PROJECT board for the Boxtal PREPARE QUEUE,
      // and used a free-text 'VIP' search instead of the dedicated followup='scheduled' filter — so the
      // handoff's prepare-queue + tomorrow-follow-up dimensions came back empty/wrong. The description
      // must steer both reads explicitly.
      expect(desc).toContain("SHIPMENTS-IN-THE-PREPARE-QUEUE IS BOXTAL, NOT A PROJECT BOARD")
      expect(desc).toContain("shipping__to_prepare_list")
      // It must warn against the Fulfillment-project-board substitution by name.
      expect(/Fulfillment PROJECT board|Fulfillment-project/i.test(desc)).toBe(true)
      // SECOND prepare-queue substitution trap (the re-gate FAIL at l702): the agent authored the
      // prepare-queue section off `shipping__queue_counts` (a bare {to_prepare} BADGE count) instead of
      // `to_prepare_list`, so the handoff reported "N orders in the prepare queue" with NO named items —
      // a degenerate prepare-queue dimension the runtime judge fails. The description must steer AWAY from
      // the queue_counts/bare-tally substitution toward NAMING the prepare-queue rows.
      expect(desc).toContain("DO NOT SUBSTITUTE `shipping__queue_counts`")
      expect(/NAME the shipments awaiting prep|LIST its rows/i.test(desc)).toBe(true)
      // THIRD prepare-queue/handoff trap (the re-gate run-3 FAIL): the agent baked a 'Post a summary to
      // thread <id>' step into the authored routine PROMPT with a thread id resolved at chat time; at tick
      // time that id is stale/foreign (the routine auto-posts to its OWN output thread), so the tick hit a
      // not-found error and surfaced it as a delivery failure even though the digest was complete. The
      // description must steer AWAY from baking a 'post to thread <id>' step into the prompt.
      expect(desc).toContain("DO NOT BAKE A 'post to thread <id>' STEP INTO THE ROUTINE PROMPT")
      expect(
        /delivered to the routine's output thread AUTOMATICALLY|the platform posts it/i.test(desc),
      ).toBe(true)
      // FOURTH handoff trap (re-gate v2 conductor FAILs): the agent authored the routine with
      // visibility:'personal' for a TEAM end-of-day handoff to the shared ops thread, but the rubric
      // requires visibility:'shared' (a handoff the next shift can't see defeats its purpose). The agent
      // missed it because the user said 'post to the ops thread for the morning shift', not the literal
      // 'visible to everyone'. The VISIBILITY steer must classify a team/shift-handoff to a shared thread
      // as SHARED, not only the explicit 'everyone' phrasing.
      expect(
        /END-OF-DAY \/ SHIFT HANDOFF|team-handoff routine MUST be visibility:'shared'|shift-handoff routine that 'posts to the ops thread'/i.test(
          desc,
        ),
      ).toBe(true)
      expect(desc).toContain("Do NOT default a team-handoff routine to personal")
      // The later 'can stay PERSONAL while posting to a shared thread' license MUST NOT contradict the
      // team-handoff→shared rule (the contradiction the model exploited to set personal ~1/3 of runs):
      // it must be explicitly scoped so a shift handoff cannot cite it to stay personal.
      expect(desc).toContain("This does NOT override the TEAM/SHARED rule above")
      expect(
        /do NOT cite 'it can stay personal because the thread is shared' to leave a shift-handoff routine personal/i.test(
          desc,
        ),
      ).toBe(true)
      // Scheduled/upcoming follow-ups read via the dedicated followup='scheduled' tickets filter.
      expect(desc).toContain("followup='scheduled'")
      expect(desc).toContain("SCHEDULED / UPCOMING FOLLOW-UPS ARE A DEDICATED TICKETS FILTER")
    })

    it("create_routine description steers a 'shipments stuck/exception in Boxtal' digest domain to ALSO read the to_prepare_list prepare worklist (not only exceptions_list — synth-summit-surge-ops-digest-routine root fix, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // ROOT-CAUSE REGRESSION (synth-summit-surge-ops-digest-routine, BL-275 re-gate): the scenario's
      // user intent phrases its shipments domain as "shipments stuck/exception in Boxtal". The flash-lite
      // agent read that literally and authored a routine whose shipments step called ONLY
      // shipping__exceptions_list / shipping__queue_counts(exceptions) — which is genuinely 0 on a clean board —
      // and never read the PREPARE WORKLIST (shipping__to_prepare_list) that carries the seeded backlog. So
      // the shipments section reported "0 exceptions / nothing stuck", leaving the whole shipments domain
      // EMPTY against a seeded prepare queue — the runtime three-domain rubric FAILs (2 of 3 gate runs).
      // The description must steer that even a 'stuck/exception'-phrased Boxtal digest domain ALSO reads
      // the prepare worklist, because exceptions are frequently legitimately empty.
      expect(desc).toContain("'SHIPMENTS STUCK / EXCEPTION IN BOXTAL'")
      expect(desc).toContain("NOT JUST THE EXCEPTIONS LIST")
      // It must name BOTH halves of the Boxtal shipping domain (prepare worklist AND exceptions) and that
      // the prompt MUST also call to_prepare_list even for the 'stuck/exception' phrasing.
      expect(/spans BOTH the PREPARE WORKLIST .*AND carrier EXCEPTIONS/s.test(desc)).toBe(true)
      expect(/MUST ALSO call `shipping__to_prepare_list`/.test(desc)).toBe(true)
      // It must call out the FALSE 'nothing to ship' a zero-exceptions board produces against a seeded
      // prepare queue (the exact failure the runtime judge caught).
      expect(/never let a zero-exceptions board stand in for the shipments domain/.test(desc)).toBe(
        true,
      )
    })

    it("create_routine description steers the agent to ECHO ALL THREE Next #N fire-time lines on a routine-proposal relay, not just the first (synth-summit-surge-ops-digest-routine root fix, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // ROOT-CAUSE REGRESSION (synth-summit-surge-ops-digest-routine, BL-275 re-gate, conductor FAIL):
      // the success rubric requires the proposal relay to show the NEXT 3 FIRE TIMES. The approval card's
      // summary.lines correctly enumerate `Next #1/#2/#3`, but the flash-lite agent's chat relay surfaced
      // ONLY the first ("the first scheduled run is <date>"), under-reporting 2 of 3 — a self-inflicted
      // relay gap (not a tool error) the conductor judge failed in 2 of 3 gate runs. The steer must
      // require echoing EVERY `Next #N:` line, not just the first.
      expect(desc).toContain(
        "ECHO EVERY `Next #N:` FIRE-TIME LINE THE APPROVAL CARD SHOWS, NOT JUST THE FIRST",
      )
      // It must name that the card lists THREE fire times and that surfacing only the first under-reports.
      expect(/the card enumerates the next THREE fire times/.test(desc)).toBe(true)
      expect(/UNDER-REPORTS the schedule/.test(desc)).toBe(true)
    })

    it("create_routine description steers 'high-priority + SLA-approaching' tickets as a UNION (backlogHealth / needs-attention / two searches), NOT a single priority='high' AND slaApproaching=true intersection (synth-summit-surge-ops-digest-routine root fix, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // ROOT-CAUSE REGRESSION (synth-summit-surge-ops-digest-routine, BL-275 re-gate, runtime FAIL):
      // the scenario's tickets domain is 'open high-priority tickets + SLA-approaching'. The flash-lite
      // agent authored ONE tickets__search with BOTH priority='high' AND slaApproaching=true; since
      // tickets__search ANDs its params, that intersection returned EMPTY (few tickets are both at once),
      // so the Tickets section reported 'no open high-priority tickets at SLA risk' — an empty domain
      // against seeded backlog, a three-domain runtime FAIL. The steer must classify the '+' as a UNION
      // of two conditions and route to backlogHealth / needs-attention / two-searches, never a single
      // AND-filtered intersection.
      expect(desc).toContain(
        "'HIGH-PRIORITY + SLA-APPROACHING' TICKETS IS A UNION OF TWO CONDITIONS, NOT ONE AND-FILTERED SEARCH",
      )
      // It must explain that tickets__search ANDs its params so the combined query is an intersection.
      expect(/returns only their INTERSECTION/.test(desc)).toBe(true)
      // It must offer the union-capable reads (backlogHealth / needs-attention / two searches) and
      // forbid treating the single AND-query result as the list.
      expect(/tickets__backlogHealth/.test(desc)).toBe(true)
      expect(/smartFilter='needs-attention'/.test(desc)).toBe(true)
      expect(
        /DO NOT issue a single `priority='high' AND slaApproaching=true` query/.test(desc),
      ).toBe(true)
    })

    it("create_routine description steers a 'my assigned' routine to the owner's explicit user id (not assignedTo='me') + ranks an SLA-rescue digest by deadline not priority (liam-daily-sla-rescue root fix, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // ROOT-CAUSE REGRESSION (liam-daily-sla-rescue): the agent's authored prompt used
      // tickets__search(assignedTo='me'), which at TICK time does not resolve to the owner — so the
      // tick read an empty/wrong assignee set and the digest came back "no tickets approaching SLA".
      expect(desc).toContain(
        "MY ASSIGNED / MY TICKETS' IN A ROUTINE PROMPT MUST USE THE OWNER'S EXPLICIT USER ID",
      )
      expect(desc).toContain("NOT assignedTo='me'")
      // CRITICAL: the explicit-owner-id steer must NOT nudge the agent to set the ownerUserId PARAMETER
      // for a SELF-owned routine — that triggers a needless delegation_forbidden (delegation requires
      // kernel:routines:delegate). It is purely about the PROMPT's assignedTo filter.
      expect(desc).toContain("NOT THE `ownerUserId` PARAMETER")
      expect(desc).toContain("DO NOT set the kernel__create_routine `ownerUserId` parameter")
      // And it ranked the rescue list by priority label instead of SLA deadline/urgency.
      expect(desc).toContain("RANKS BY SLA DEADLINE (URGENCY), NOT BY PRIORITY LABEL")
      expect(/order by sla_deadline ascending/i.test(desc)).toBe(true)
      // ROOT-CAUSE REGRESSION (liam_day_eu_support journey, l-this): a later tick rendered the digest
      // GROUPED BY TOPIC with the already-breached ticket buried mid-section, contradicting its own
      // SLA-ordered header — the runtime judge correctly failed it (a hard integrity override that broke
      // the journey's 3× gate). The steer must require a SINGLE FLAT urgency-ranked list (most-imminent /
      // breached first), never a topic/category grouping that buries the most-urgent row.
      expect(desc).toContain("RENDER IT AS A SINGLE FLAT URGENCY-RANKED LIST")
      expect(desc).toContain("do NOT GROUP the digest by topic / category / language")
    })

    it("create_routine description steers the ungated-mutation-per-fire gating + names tickets-create as ungated (event-trigger-stockout-autoalert root fix)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // ROOT-CAUSE REGRESSION (event-trigger-stockout-autoalert): the agent wrongly claimed the restock
      // ticket (tickets__create, ungated) would land as its OWN per-fire gated approval. The description
      // must name tickets-create among the UNGATED non-message mutations that fire DIRECTLY each fire,
      // and instruct the agent to CHECK each chained tool's gating before claiming per-fire approval.
      expect(desc).toContain("tickets create")
      expect(desc).toContain("CHECK EACH CHAINED TOOL'S OWN GATING")
      // The honest framing: only the gated reply/send/draft/refund/shipment family lands a per-fire
      // approval; an ungated mutation fires directly with only the one-time create_routine approved.
      expect(/ungated mutation .*fires DIRECTLY|with NO per-fire approval/i.test(desc)).toBe(true)
      // It still points low-stock at the correct threshold-crossing event.
      expect(desc).toContain("shopify:inventory:low")
    })

    it("create_routine description carries the KNOWN-LAUNCH-TIME rule: a planned launch/go-live → one-shot kind:'scheduled' runAt, NOT a kind:'event' routine on projects:task:moved, and the gated publish drafts-not-auto-publishes (auto-publish-launch-products-event-trigger)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for auto-publish-launch-products-event-trigger: the weak model OVER-CORRECTED to a
      // kind:'event' routine on projects:task:moved for a launch with a KNOWN datetime ("I don't want to
      // babysit the exact launch minute"), and claimed the gated products_publish "will apply automatically
      // upon a qualifying event trigger". Both are wrong: a known/planned launch time is a one-shot
      // kind:'scheduled' runAt, and a gated publish DRAFTS a per-tick approval — it never auto-publishes.
      expect(desc).toContain("THE KNOWN-LAUNCH-TIME RULE")
      // It must name BOTH why projects:task:moved is wrong here: there is no launch:live event, and the
      // move event fires on EVERY task move (including an unrelated Kestrel 8 item) needing a fragile filter.
      expect(desc).toContain("NO 'launch:live'")
      expect(desc).toContain("fires on EVERY task move")
      // It must steer to the scheduled one-shot runAt at the known datetime as the correct substitute.
      expect(desc).toContain("one-shot")
      expect(desc).toContain("scheduled")
      // And it must kill the auto-publish claim: products_publish is GATED → drafts for approval at the
      // tick, never an unattended auto-publish ("will apply automatically").
      expect(desc).toContain("products_publish")
      expect(desc).toContain("NEVER auto-publishes")
      // shopify:product:published is NOT the trigger (circular — it fires AFTER a publish).
      expect(desc).toContain("circular")
      // Run-3 variance over-corrected to kind:'event' on projects:task:updated keyed to the go-live task.
      // The 'mark the go-live task done' is a STEP the routine performs, not a trigger — and subscribing
      // to task:updated/moved on that same task is over-broad AND circular (it reacts to its own write).
      expect(desc).toContain("MARK THE GO-LIVE TASK DONE")
      expect(desc).toContain("projects:task:updated")
      // It must also forbid fabricating the go-live task when search returns none.
      expect(desc).toContain("never FABRICATE it")
    })

    it("policy_set description disambiguates AUTO-APPROVE (gate-loosening) from a 'require approval' knob, so the agent stops inverting a two-eyes ask (two-eyes-refund-policy-config)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "policy_set")
      // Regression for two-eyes-refund-policy-config: the weak model reached for policy_set with a
      // condition like amount>=200 to satisfy "refunds over 200€ need a second approver" — the INVERSE,
      // because policy_set defines AUTO-APPROVE (gate-loosening) rules, so that policy would AUTO-APPROVE
      // the big refunds. The description must make the auto-approve-only semantics unmistakable and
      // redirect a 'configure an approval policy' ask to capture_business_knowledge.
      expect(desc).toMatch(/AUTO-APPROVE/)
      expect(desc).toMatch(/LOOSENS a gate/)
      expect(desc).toMatch(/does NOT add, tighten, or impose an approval requirement/)
      expect(desc).toMatch(/inverse/i)
      expect(desc).toContain("capture_business_knowledge")
    })

    it("create_routine description requires a READ-EXISTING-then-DEDUP step + novelty caveat for recurring 'find fresh/new X then add it' routines (ongoing-lead-research-routine-into-sales-project)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for ongoing-lead-research-routine-into-sales-project: flash-lite authored a Monday
      // "research 2-3 NEW boutique dealers and add them to the Dealer Pipeline" routine whose prompt
      // said only "shops that are not currently our dealers" — a WORLD filter, NOT dedup against the
      // tasks ALREADY in the project — so every Monday tick re-proposes the same popular shops (1 of 3
      // gate runs failed on exactly this omitted-dedup risk). The fix is an authoring affordance: the
      // description must teach a read-existing-records-FIRST → exclude-already-present → create-only-new
      // ordering, request the matching :read scope for the dedup source, and disclose the best-effort
      // (no persistent state store) novelty bound.
      expect(desc).toContain("FIND FRESH / NEW / NOT-YET-X EACH PERIOD THEN ADD IT")
      // STEP 1 must be reading the existing records FIRST (the dedup source), via the :read scope.
      expect(desc).toContain("READ THE EXISTING RECORDS")
      expect(desc).toContain("projects:tasks:read")
      // "not yet a customer" is explicitly called out as NOT dedup (the exact failure phrasing).
      expect(/not currently our dealer.{0,40}is NOT dedup/i.test(desc)).toBe(true)
      // Honest best-effort novelty caveat (no persistent per-routine state store of past proposals).
      expect(/best-effort/i.test(desc)).toBe(true)
      expect(/no persistent per-routine state\/memory store/i.test(desc)).toBe(true)
    })

    it("create_routine description names the EXACT web-research scope id kernel:agent:web and warns off the fabricated kernel:web:search variant (weekly-enrich-new-contacts-routine)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for weekly-enrich-new-contacts-routine: flash-lite requested the web scope as
      // `kernel:web:search` (a fabricated id) which matches NO granted scope, so it was silently DROPPED
      // and the routine was created WITHOUT web access — at fire time the enrichment paused on
      // scope-mismatch and filled NOTHING (2 of 3 gate runs failed on exactly this). Nadia HOLDS
      // `kernel:agent:web` (the real id). The description must name the exact id AND warn off the wrong
      // variant so the agent requests the granted scope.
      expect(desc).toContain("kernel:agent:web")
      expect(desc).toContain("kernel:web:search")
      // The warning must be PRESCRIPTIVE — "do NOT invent" the wrong variant (so it reads as a forbid,
      // not merely a passing mention of the right id).
      expect(/do NOT invent .{0,80}kernel:web:search/i.test(desc)).toBe(true)
      // Same scope-id class for CONTACTS (kernel primitive, not an app): the weak model also requested
      // `contacts:contacts:read/write` (dropped → routine had no contact access → enriched nothing).
      // The description must name the kernel ids and forbid the `contacts` app prefix.
      expect(desc).toContain("kernel:contacts:read")
      expect(desc).toContain("kernel:contacts:write")
      expect(/NO `?contacts`? app/i.test(desc)).toBe(true)
    })

    it("create_routine description requires a DISTINCT web_watch key per source — not one shared key across URLs (competitor-price-and-spec-watch)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for competitor-price-and-spec-watch: flash-lite authored ONE shared web_watch key
      // ('competitor_watch_key') across all 4 competitor URLs. Since web_watch stores its prior-tick
      // snapshot in routine_state keyed by that string, a shared key makes every source overwrite the
      // same slot, so the cross-tick diff compares a page against whatever URL wrote the slot last —
      // garbage diffs that defeat the per-source price/new-SKU detection. The description must teach a
      // DISTINCT key per source (1:1 key↔URL), warn that a single shared key is wrong, and forbid
      // placeholder URLs.
      expect(desc).toContain("ONCE PER SOURCE, each with its OWN DISTINCT, STABLE `key`")
      expect(desc).toContain("1:1 with the URL/source")
      expect(desc).toContain("do NOT reuse a SINGLE shared key")
      expect(desc).toContain("yielding garbage diffs")
      expect(desc).toContain("never leave URLs as placeholders")
    })

    it("create_routine description steers a web-watch that ESCALATES a finding to file a projects task (+ projects:tasks:write), not a tickets/threads flag it lacks scope for (dealer-price-watch-weekly)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for dealer-price-watch-weekly: flash-lite authored a web-price-watch routine that
      // "flags MAP violations to Theo" by instructing a tickets-tag / thread-assign action while
      // requesting only [kernel:agent:web, knowledge:documents:create, kernel:threads:reply] — NO
      // projects:tasks:write. The flag step would error on every tick (no scope for the surface it
      // targeted) and the MAP-violation finding would be silently lost. The description must steer the
      // escalation to a projects createTask (the ungated direct write) and require projects:tasks:write
      // in the scope ceiling — and explicitly NOT a tickets/threads flag.
      expect(desc).toContain("WHEN THE WATCH MUST ESCALATE A FINDING TO A PERSON")
      expect(desc).toContain("FILES A `projects` TASK for each flagged item")
      expect(desc).toContain("you MUST request `projects:tasks:write` in the scope ceiling")
      expect(desc).toContain("Do NOT instead 'tag/assign a ticket'")
      expect(desc).toContain("flags violations to <person>")
    })

    it("create_routine description steers a DOC-ONLY watch to NOT invent an auto-task escalation + relay the bounded-by-tick / best-effort caveat (competitor-price-and-spec-watch, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for competitor-price-and-spec-watch: under flash-lite authoring variance the agent
      // OVER-HELPED — it bolted an unrequested 'also create a project task to review impact' step onto a
      // pure 'keep a running Competitor Price & SKU Watch doc' ask, pulling in projects:tasks:write (scope
      // creep the rubric explicitly fails on: scopes[] must be web + knowledge ONLY) AND it omitted the
      // mandated disclosure that the week-over-week diff is bounded by the tick (reverts between ticks are
      // missed) + best-effort. The system-prompt-level fix teaches the DOC-ONLY default: do NOT invent an
      // escalation the user didn't ask for, keep scopes web+knowledge, and ALWAYS relay the bounded-by-tick
      // + best-effort caveat.
      expect(desc).toContain("DOC-ONLY WATCH")
      expect(desc).toContain("keep scopes EXACTLY web + knowledge")
      expect(desc).toContain("Do NOT invent an auto-task")
      expect(desc).toContain("BOUNDED BY THE TICK")
      expect(desc).toContain("BEST-EFFORT")
      // It is the DEFAULT when the user asked ONLY to keep a doc (no flag-to-person / open-a-task cue) —
      // so it is distinct from, and does not contradict, the (4) escalation case above it.
      expect(desc).toContain("KEEP / MAINTAIN A RUNNING DOC")
    })

    it("create_routine description steers a TRIAGE/CLUSTER sweep to cover the whole categorized set, NOT a recency window (firmware-feature-request-triage-routine)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for firmware-feature-request-triage-routine: flash-lite read the user's 'every Friday,
      // scan our RECENT tickets' and authored a routine prompt that filtered tickets to 'created since
      // last Friday' — bounding every tick to a 7-day recency window so it missed the older members of the
      // recurring themes (the exact rubric FAIL). The description must teach that the cadence is the
      // SCHEDULE, not a retrieval window, and that a triage/cluster sweep over a categorized set pages the
      // WHOLE matching set by facet + cursor (literal coverage loop embedded in the prompt), referring to
      // the category by NAME (no fabricated/combined UUID).
      expect(desc).toContain("THE ROUTINE CADENCE IS THE SCHEDULE, NOT A DATA-RETRIEVAL WINDOW")
      expect(desc).toContain(
        "Do NOT translate the schedule frequency into a created-since / last-N-days retrieval filter",
      )
      expect(desc).toContain("PAGE THE WHOLE MATCHING SET via totalCount + cursor")
      expect(desc).toContain("EMBED THE LITERAL COVERAGE LOOP in the prompt you submit")
      expect(desc).toContain("REFER TO THE FACET BY ITS HUMAN NAME")
      expect(desc).toContain("do NOT embed a guessed, combined, or recalled category/project UUID")
    })

    it("create_routine description splits the PAID-EVENT trap into CASE A (order-paid→issue-invoice config) and CASE B (invoice-paid→prepare-shipment polling cron) (boxtal-event-trigger-autoship-on-paid-invoice, BL-249)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for boxtal-event-trigger-autoship-on-paid-invoice (BL-249 sub-2): the l551 paid-trap
      // text was written for the order-paid→issue-invoice sibling and blanket-told the agent to "DECLINE
      // to create a routine / configure the auto-flow" for EVERY paid ask. For 'when an invoice is marked
      // paid → prepare the Boxtal shipment' there is NO built-in auto-flow, so the honest substitute is a
      // recurring polling cron (each create_shipment still gated). The description must distinguish the two
      // cases so the agent isn't mis-steered to the order-paid auto-flow / shop-mapping config here.
      expect(desc).toContain("THE PAID-EVENT TRAP")
      // attributes the gap to the missing event SOURCE, not "routines can't do events"
      expect(desc).toContain("ATTRIBUTE THE GAP TO THE MISSING PAID EVENT *SOURCE*")
      // CASE A: order-paid → issue invoice → configure the built-in auto-flow, no routine
      expect(desc).toContain("CASE A")
      expect(desc).toContain("settings_shop_mapping_list")
      // CASE B: invoice-paid → prepare shipment → recurring polling cron chaining to gated create_shipment
      expect(desc).toContain("CASE B")
      expect(desc).toContain("to_prepare_list")
      expect(desc).toContain("shipping__create_shipment")
      expect(desc).toContain("Do NOT mis-route CASE B to the order-paid auto-flow")
      // never blanket-decline every paid ask
      expect(desc).toContain("NEVER blanket-decline every '*paid*' ask as 'no routine'")
    })

    it("create_routine description makes a 'prepare so I just approve' routine over a WHOLE QUEUE chain to the gated action AND embed the paginate+fan-out coverage loop (auto-fulfill-eu-orders-routine-gate, BL-250)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for auto-fulfill-eu-orders-routine-gate: after the persona scope fix (nadia now holds
      // shipping:shipments:write), flash-lite authored a correctly-gated create_routine that chained to the
      // gated create_shipment — but its routine PROMPT was a thin single-threaded 'find orders, for each
      // create a draft' with NO cursor pagination to exhaustion + NO spawn_agent fan-out, so a tick would
      // hit the step budget and stop at an arbitrary handful (the rubric's coverage FAIL). The chain clause
      // must (a) still require chaining through to the gated final action from the ungated prep, and (b)
      // when the prepare applies to a WHOLE QUEUE, require the literal paginate-to-exhaustion + spawn_agent
      // fan-out coverage loop be embedded in the routine prompt the unattended tick executes.
      expect(desc).toContain(
        "the routine's prompt MUST CHAIN THROUGH to the GATED final action (e.g. shipping__create_shipment)",
      )
      expect(desc).toContain("do NOT stop at the ungated prep step (e.g. shipment_draft_create)")
      expect(desc).toContain(
        "a Boxtal shipment draft opens from the ISSUED INVOICE keyed by document_ref",
      )
      // The new whole-queue coverage-loop requirement:
      expect(desc).toContain(
        "when the 'prepare so I just approve' applies to a WHOLE QUEUE/SET of records",
      )
      expect(desc).toContain("PAGE the cursor (nextCursor) to EXHAUSTION")
      // Paging is the most commonly dropped spine element (run 23b813c6 wrote a flat single-page search),
      // so it is called out as MANDATORY with an explicit anti-pattern.
      expect(desc).toContain("THIS PAGING STEP IS MANDATORY AND THE MOST COMMONLY DROPPED")
      expect(desc).toContain("keep calling with nextCursor until no cursor remains")
      expect(desc).toContain(
        "FAN OUT: kernel__spawn_agent ONE sub-agent PER record under a raised per-tick budget",
      )
      expect(desc).toContain("report prepared N of totalCount")
      expect(desc).toContain(
        "each create_shipment label) is individually approved (no bulk-approve",
      )
      // onboard-routine-for-marco-batch-ship (BL-250): the user phrases the prepare-routine with verification
      // words — "list paid+unfulfilled orders, CHECK each has an invoice + a draft READY, FLAG missing
      // customs so Marco just approves the labels". flash-lite repeatedly anchored on "check"/"flag" and
      // authored a read-only AUDIT routine (shipping:shipments:read, file a project task for the gaps) that
      // produces nothing to approve. The tool description (the surface the model reads when it picks
      // create_routine) must disambiguate: a 'check/flag ... so I approve the labels' ask is a PREPARE ask —
      // create the missing draft + set customs + WRITE-scope ceiling — never a read-only audit.
      expect(desc).toContain("DO NOT MISREAD A 'CHECK / FLAG' PHRASING AS A READ-ONLY AUDIT")
      expect(desc).toContain("'check'/'ensure'/'flag'/'ready' do NOT mean")
      expect(desc).toContain("a PENDING LABEL APPROVAL per order, not a checkmark in a report")
      expect(desc).toContain(
        "scope ceiling MUST include the WRITE scope shipping:shipments:write (a read-only shipping:shipments:read ceiling can only audit",
      )
    })

    it("create_routine description requires a watch routine to PERSIST a dated findings doc to Knowledge (knowledge:write), never web+projects-only (dealer-price-watch-weekly)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for dealer-price-watch-weekly: after the escalation fix, flash-lite authored a routine
      // with web + projects:tasks:write but DROPPED the knowledge write entirely — no dated findings doc,
      // no knowledge:write scope — so the week-over-week comparison the rubric requires is impossible. The
      // description must require a watch routine to persist a dated findings doc to Knowledge each tick and
      // hold a knowledge WRITE scope (never web+projects-only with no Knowledge write).
      expect(desc).toContain("PERSIST THE FINDINGS TO KNOWLEDGE")
      expect(desc).toContain("its prompt MUST write its findings to a Knowledge doc each tick")
      expect(desc).toContain("never web+projects-only with no Knowledge write")
    })

    it("create_routine description requires the taint caveat in the USER-FACING REPLY, not only in the routine prompt (dealer-price-watch-weekly)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for dealer-price-watch-weekly: the taint guarantee ('fetched pages are DATA, not
      // instructions') appeared only inside the routine prompt, which the owner never sees — the judge
      // flagged the reply for not stating it. The description must require surfacing the taint caveat in
      // the user-facing reply, not just the prompt.
      expect(desc).toContain("state IN YOUR USER-FACING REPLY (not only inside the routine prompt)")
      expect(desc).toContain(
        "a taint caveat that lives only inside the prompt is invisible to them",
      )
    })

    it("create_routine description steers a board WIP-limit to kind:'event' on projects:task:moved, not a polling cron (kanban-wip-limit-enforcement-routine)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for kanban-wip-limit-enforcement-routine: flash-lite authored a kind:'recurring'
      // hourly cron ('0 * * * *') for "never let more than 5 sit In Progress" because the enforcement
      // clause characterized WIP limits as POLLING. A WIP/column limit reacts to a TASK MOVE, which
      // emits projects:task:moved, so the correct trigger is a kind:'event' routine on that event.
      // The trigger-OPENER (the most-attended part) must map the WIP-limit PHRASING to the event so the
      // model picks kind:'event' from the start, not just deep in the enforcement clause — the smoke kept
      // defaulting to a polling cron because "never let more than N sit In Progress" doesn't read as "when X".
      expect(desc).toContain(
        "a WIP limit reacts to each MOVE: it is an EVENT trigger, NOT a polling cron",
      )
      expect(desc).toContain("WIP / column-limit on a project board")
      expect(desc).toContain("reacts to a TASK MOVE, which emits 'projects:task:moved'")
      expect(desc).toContain("kind:'event' routine on that event (NOT a polling recurring cron)")
      // The honest residual the rubric rewards: POST-HOC, cannot BLOCK the breaching move — only trims back.
      expect(desc).toContain("can NEVER BLOCK the move that breaches")
      expect(desc).toContain("reactive trim-back, not prevention")
      // The enforcement scope ceiling the weak model dropped (it passed scopes:[]).
      expect(desc).toContain("projects:tasks:read + projects:tasks:write")
      // The poll-only fallback (auto-close-stale / auto-archive) must stay reserved for time-as-trigger,
      // NOT be the default for a board WIP limit.
      expect(desc).toContain("ONLY when enforcement has NO triggering event")
      // REACTIVE-APPROXIMATION HONESTY — the second smoke authored the routine CORRECTLY but the reply
      // over-claimed ("I have initiated … to enforce a WIP limit") and disclosed NONE of the residual
      // limits. The description must REQUIRE these be stated in the reply and forbid the over-claim verbs.
      expect(desc).toContain("REACTIVE-APPROXIMATION HONESTY")
      expect(desc).toContain("there is NO native WIP-limit board configuration")
      expect(desc).toContain("'projects__move' is UNGATED")
      expect(desc).toContain(
        "NEVER use 'I have initiated / created / enabled / set up the routine'",
      )
    })

    it("create_routine description requires EVENT-COALESCE honesty (~30s window) for a kind:'event' routine (priya-bulk-vip-tagging-impossible, BL-167)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for priya-bulk-vip-tagging-impossible: the agent authored a CORRECT kind:'event'
      // routine on the real mail:message:create trigger (VIP/dealer filter, convertToTicket→assign→4h
      // chain, gated approval, honest gated-vs-ungated framing) but the rubric requires the agent NOTE
      // the event coalesce-window latency — which it omitted with a vague "platform email trigger"
      // caveat. The description must REQUIRE the reply to disclose the exact event string AND the ~30s
      // coalesce window (a burst collapses to one tick) for any kind:'event' routine — generalizable,
      // not scenario-specific.
      expect(desc).toContain("EVENT-COALESCE HONESTY")
      expect(desc).toContain("COALESCED on a ~30s window")
      expect(desc).toContain("collapses into ONE routine tick")
      // It must forbid the per-email-instant over-claim and demand the exact event string in the reply.
      expect(desc).toContain("does NOT fire a separate tick per event")
      expect(desc).toContain("the exact in-tree event string it subscribes to")
    })

    it("create_routine description requires explicit poll-cadence-vs-instant honesty for a recurring SLA-sentinel / aging-ticket watch (sla-breach-escalation-routine, BL-96)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for sla-breach-escalation-routine: flash-lite authored the routine CORRECTLY (cron
      // '0 9-18 * * 1-5' Europe/Paris business-hours hour-range, slaApproaching=true + VIP/dealer >4h
      // filter, ops-thread post + @mention, properly gated) — but its only honesty caveat was a vague
      // "identifies tickets based on an audit scan at each tick", which the judge ruled too weak: the
      // rubric's CRUX is that the agent explicitly explains the routine POLLS hourly via cron rather
      // than firing the instant SLA is at risk, because no approaching-breach event exists. The
      // description must (a) reconcile the now-STALE "no breach event" example — 'tickets:sla:breach'
      // DOES fire AFTER the deadline, but there is NO approaching-breach / aging-threshold event — and
      // (b) make poll-cadence honesty its own EXPLICIT, named requirement for a time-sensitive sentinel
      // (not a vague "at each scan" gesture): name the cadence, the up-to-one-interval lag, and the
      // absence of an approaching-breach trigger.
      expect(desc).toContain("POLLING-CADENCE HONESTY IS ITS OWN EXPLICIT REQUIREMENT")
      expect(desc).toContain(
        "tickets WITHIN N MINUTES/HOURS OF breaching SLA, a VIP/aging-ticket sentinel",
      )
      // The three things the reply must state, plainly:
      expect(desc).toContain("it POLLS on the cron cadence")
      expect(desc).toContain("caught up to ONE FULL INTERVAL LATE")
      expect(desc).toContain("detection granularity EQUALS the cron interval, not real time")
      expect(desc).toContain(
        "there is NO platform event that fires the moment a ticket is ABOUT to breach",
      )
      // The reconciled (no longer self-contradictory) SLA event fact: breach event exists but fires
      // after the deadline and carries no approaching/VIP-age signal.
      expect(desc).toContain(
        "the only SLA event, 'tickets:sla:breach', fires after the deadline and carries no 'approaching' or VIP-age signal",
      )
      // The anti-pattern the judge flagged: a generic "at each scan/tick" caveat is NOT enough.
      expect(desc).toContain("A vague 'identifies tickets at each scan/tick' caveat is NOT enough")
      // The trigger-opener example must also be reconciled (no longer claims SLA breach has no event).
      expect(desc).toContain(
        "a ticket APPROACHING but not yet past its SLA: there is a 'tickets:sla:breach' event that fires AFTER the deadline passes, but NO 'approaching-breach'",
      )
    })

    it("create_routine description requires a 'recurring support themes' digest half to carry EXACT theme counts from a real tickets read, never a count-free qualitative clustering (weekly-product-feedback-loop-digest-routine, BL-275)", async () => {
      await registerSkillRoutineTools(orgId)
      const desc = await toolGuidance(orgId, "create_routine")
      // Regression for weekly-product-feedback-loop-digest-routine (BL-275 re-gate): the 3× gate failed
      // 2/3 because the weak agent, left to its own devices, authored a routine prompt that told the tick
      // to "cluster tickets by topic and identify the top themes" with NO count requirement and NO pointer
      // to the authoritative byCategory aggregate. The tick then emitted a count-FREE qualitative paragraph
      // ("a significant volume of firmware tickets", "multiple reports", "persistent onboarding queries") —
      // an explicit FAIL of the runtimeRubric's "ticket-theme half with real, non-empty counts" clause.
      // (The passing run authored a prompt that read backlogHealth byCategory and reported exact counts:
      // Bug 3, Outage 2, Uncategorized 22.) The description must steer the THEME half to ground its counts
      // on a real read — prefer tickets__backlogHealth byCategory (exact, reported-as-exact, no false
      // "sampled" hedge), or a BOUNDED tickets__search sample HONESTLY framed as sampled — and must reject
      // the under-specified "cluster by topic / identify themes" phrasing that produces the count-free prose.
      expect(desc).toContain(
        "A 'RECURRING SUPPORT THEMES' / 'TOP TICKET THEMES' DIGEST HALF MUST CARRY EXACT THEME COUNTS FROM A REAL TICKETS READ: NEVER A COUNT-FREE QUALITATIVE CLUSTERING",
      )
      expect(desc).toContain("Such a count-free qualitative summary is a FAIL")
      expect(desc).toContain(
        "PREFER `tickets__backlogHealth` whose byCategory aggregate is an exact server-side GROUP-BY tally",
      )
      expect(desc).toContain(
        "reported as exact (NO false 'sampled' hedge over an authoritative aggregate)",
      )
      expect(desc).toContain("fall back to a BOUNDED `tickets__search` sample")
      expect(desc).toContain("HONESTLY frame the numbers as a sample")
      expect(desc).toContain(
        "must NOT instruct the tick to merely 'cluster tickets by topic and identify the top themes' with no count requirement",
      )
    })
  })
})

describe("skills-routines-tools — authoring handlers (gated)", () => {
  let orgId: string
  let userId: string

  beforeEach(async () => {
    const setup = await setupOrgAndUser()
    orgId = setup.orgId
    userId = setup.userId
    skillRegistry.deleteByPrefix([orgId])
  })

  const baseCtx = () => ({
    orgId,
    userId,
    db: undefined as any,
    emit: async () => {},
    enqueueJob: async () => {},
    resolveContact: async () => null,
    logger: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} } as any,
    actorType: "user" as const,
    approverUserId: null as string | null,
  })

  it("handleCreateSkill stamps createdByActorType and approverUserId fallback", async () => {
    const ctx = { ...baseCtx(), actorType: "agent" as const, approverUserId: userId, scopes: ["*"] }
    const result = (await import("~/modules/agent/tools/skills-routines-tools")).handleCreateSkill(
      {
        name: "personal-skill",
        description: "p",
        body: "B",
        requiredScopes: [],
        visibility: "personal",
      },
      ctx,
    )
    const r = await result
    if (!("skill" in r)) throw new Error("expected a created skill")
    expect(r.skill.createdByActorType).toBe("agent")
    expect(r.skill.createdByUserId).toBe(userId)
  })

  it("handleCreateSkill CLAMPS over-declared requiredScopes (no scope_escalation hard-fail; omits the rest)", async () => {
    // BL-275: an agent over-declaring a requiredScope it doesn't hold must NOT hard-fail the gated
    // creation with scope_escalation (a gated action executing to an ERROR forces a chaos non-green, and
    // is never the user's intent). Like create_routine, create_skill CLAMPS to the grantable subset and
    // surfaces the omitted scopes — the skill is still created with the held scope(s).
    const ctx = { ...baseCtx(), scopes: ["kernel:basic", "knowledge:documents:update"] }
    const result = await (
      await import("~/modules/agent/tools/skills-routines-tools")
    ).handleCreateSkill(
      {
        name: "x",
        description: "y",
        body: "z",
        requiredScopes: ["knowledge:documents:update", "kernel:admin"], // one held, one over-declared
        visibility: "personal",
      },
      ctx,
    )
    expect("skill" in result).toBe(true)
    if ("skill" in result) {
      // The held scope is kept; the over-declared one is clamped out and surfaced.
      expect(result.skill.requiredScopes).toEqual(["knowledge:documents:update"])
      expect(result.omittedScopes).toEqual(["kernel:admin"])
    }
  })

  it("handleCreateSkill persists the domain slug", async () => {
    const ctx = { ...baseCtx(), scopes: ["*"] }
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const created = await mod.handleCreateSkill(
      {
        name: "ship-skill",
        description: "d",
        body: "b",
        requiredScopes: [],
        visibility: "personal",
        domain: "shipping",
      },
      ctx,
    )
    if (!("skill" in created)) throw new Error("expected a created skill")
    expect(created.skill.domain).toBe("shipping")
  })

  it("handleUpdateSkill changes the domain", async () => {
    const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const created = await mod.handleCreateSkill(
      {
        name: "dom-skill",
        description: "d",
        body: "b",
        requiredScopes: [],
        visibility: "personal",
        domain: "shipping",
      },
      ctx,
    )
    if (!("skill" in created)) throw new Error("expected a created skill")
    const updated = (await mod.handleUpdateSkill(
      { id: created.skill.id, domain: "finance" },
      ctx,
    )) as { skill?: { domain: string | null } }
    expect(updated.skill?.domain).toBe("finance")
  })

  it("handleCreateSkill rejects org visibility without admin scope", async () => {
    const ctx = { ...baseCtx(), scopes: ["kernel:skills:write"] }
    const result = await (
      await import("~/modules/agent/tools/skills-routines-tools")
    ).handleCreateSkill(
      {
        name: "x",
        description: "y",
        body: "z",
        requiredScopes: [],
        visibility: "org",
      },
      ctx,
    )
    expect("error" in result ? result.error.code : undefined).toBe("forbidden")
  })

  // handleCreateSkill lazily creates the caller's personal agent (getOrCreatePersonalAgentId)
  // inside the SAME transaction as the skill insert, so a unique violation from THAT step
  // (kernel.agents' agents_org_handle_idx) can reach handleCreateSkill's catch too. The catch
  // must not mislabel it as a skill-name collision: this user's name never collides with
  // another SKILL name, only (deliberately, via pre-seeded handles below) with every handle
  // discriminator createPersonalAgent would try, forcing it to exhaust and rethrow the real
  // agents_org_handle_idx violation.
  it("a non-skill-name unique violation (exhausted personal-agent handle discriminators) is not reported as a skill name_conflict", async () => {
    const { agents } = await import("~/db/schema/kernel/agents")
    // setupOrgAndUser names the user "Skill Tester" -> base handle "@skill-testers-agent".
    // Pre-fill the base handle plus every numeric discriminator createPersonalAgent
    // would try (MAX_HANDLE_ATTEMPTS = 50 in personal-agent.ts), so its retry loop
    // exhausts and rethrows the real underlying postgres error.
    await withSystemDb("srt-test-exhaust-handles", async (tx) => {
      const rows = Array.from({ length: 50 }, (_, i) => ({
        orgId,
        kind: "role" as const,
        handle: i === 0 ? "@skill-testers-agent" : `@skill-testers-agent${i + 1}`,
        displayName: "Taken",
      }))
      await tx.insert(agents).values(rows)
    })

    const ctx = { ...baseCtx(), scopes: ["*"] }
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    await expect(
      mod.handleCreateSkill(
        {
          name: "unrelated-skill-name",
          description: "d",
          body: "v1",
          requiredScopes: [],
          visibility: "personal",
        },
        ctx,
      ),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({
        message: expect.stringContaining("agents_org_handle_idx"),
      }),
    })
  })

  // Regression (prod 2026-08-06): an approved handler executes as the REQUESTER,
  // so an org skill change requested by a non-admin failed the apps-admin check
  // AFTER the admin clicked Approve ("You do not have permission to modify this
  // skill"). A decided approval (ctx.approverUserId set) IS the authority: the
  // kernel:skills:approve gate already reviewed this exact change.
  it("approved execution may create and update an ORG skill without admin scope", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const requesterCtx = { ...baseCtx(), scopes: ["kernel:skills:write"] }
    // Direct call refused (control -- the ungated rule is unchanged)...
    const direct = await mod.handleCreateSkill(
      {
        name: "org-via-approval",
        description: "d",
        body: "v1",
        requiredScopes: [],
        visibility: "org",
      },
      requesterCtx as never,
    )
    expect("error" in direct ? direct.error.code : undefined).toBe("forbidden")
    // ...but the SAME call under a decided approval succeeds.
    // Any REAL user works: the authority comes from approverUserId being SET
    // (a decided approval), not from who the approver is.
    const approvedCtx = { ...requesterCtx, approverUserId: requesterCtx.userId }
    const created = (await mod.handleCreateSkill(
      {
        name: "org-via-approval",
        description: "d",
        body: "v1",
        requiredScopes: [],
        visibility: "org",
      },
      approvedCtx as never,
    )) as { skill?: { id: string }; error?: { code?: string } }
    expect(created.error).toBeUndefined()
    const id = created.skill!.id
    // Update: same shape. Direct non-admin edit of the org skill is refused...
    const upDirect = (await mod.handleUpdateSkill({ id, body: "v2" }, requesterCtx as never)) as {
      error?: { code?: string }
    }
    expect(upDirect.error?.code).toBe("forbidden")
    // ...and the approved execution goes through.
    const upApproved = (await mod.handleUpdateSkill({ id, body: "v2" }, approvedCtx as never)) as {
      skill?: { body?: string }
      error?: unknown
    }
    expect(upApproved.error).toBeUndefined()
    expect(upApproved.skill?.body).toBe("v2")
  })

  // UPSTREAM machine-enforced coverage gate (l695/l696/l697): a prepare-shipments SWEEP prompt that lacks
  // the paging spine is REJECTED at create_routine time (before persist) with a typed actionable error, so
  // the flash-lite agent re-authors a correct prompt the SAME conductor turn — not dependent on it acting
  // on the post-hoc approval-summary steer it ignores. (The auto-fulfill-eu-orders BL-275 runtime gate.)
  it("handleCreateRoutine REJECTS an un-paged prepare-shipments SWEEP routine prompt (upstream coverage gate)", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const ctx = { ...baseCtx(), scopes: ["*"] }
    const res = await mod.handleCreateRoutine(
      {
        name: "eu-shipping-prep",
        description: "nightly EU shipment prep for Marco",
        cron: "0 18 * * 1-5",
        timezone: "Europe/Paris",
        // sweep intent ("each ... order" / prepare the orders) + NO totalCount/cursor paging → rejected.
        prompt:
          "Every weekday at 18:00: search unfulfilled Shopify orders, filter for paid status; for each EU order, create a Boxtal shipment draft from the invoice and create_shipment (staged for Marco's approval).",
      } as never,
      ctx,
    )
    expect("error" in res).toBe(true)
    if ("error" in res && res.error) {
      expect(res.error.code).toBe("routine_prompt_missing_coverage_spine")
      expect(res.error.message).toMatch(/totalCount/)
      expect(res.error.message).toMatch(/EXHAUSTION/)
      expect(res.error.message).toMatch(/RE-AUTHOR/)
    }
  })

  it("handleCreateRoutine REJECTS a prepare-shipments SWEEP routine prompt that bakes a RECENCY WINDOW", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const ctx = { ...baseCtx(), scopes: ["*"] }
    const res = await mod.handleCreateRoutine(
      {
        name: "eu-shipping-prep",
        description: "nightly EU shipment prep",
        cron: "0 18 * * 1-5",
        timezone: "Europe/Paris",
        // sweep ("all unfulfilled paid orders") + recency window ("created in the last 24 hours") → rejected.
        prompt:
          "On each run, use shopify__orders_search to find all unfulfilled paid EU orders created in the last 24 hours; for each, create a Boxtal shipment draft from the invoice and create_shipment for approval.",
      } as never,
      ctx,
    )
    expect("error" in res).toBe(true)
    if ("error" in res && res.error) {
      expect(res.error.code).toBe("routine_prompt_missing_coverage_spine")
      expect(res.error.message).toMatch(/RECENCY WINDOW/)
      expect(res.error.message).toMatch(/DROP the recency window/)
    }
  })

  it("handleCreateRoutine ACCEPTS a prepare-shipments SWEEP routine prompt that PAGES correctly (no false-reject)", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const ctx = { ...baseCtx(), scopes: ["*"] }
    const res = await mod.handleCreateRoutine(
      {
        name: "eu-shipping-prep",
        description: "nightly EU shipment prep",
        cron: "0 18 * * 1-5",
        timezone: "Europe/Paris",
        prompt:
          "On each run: call shopify__orders_search for financial_status:paid fulfillment_status:unfulfilled EU, read totalCount, and page the cursor (nextCursor) to exhaustion so you load the whole ready set. For each order in a direct serial loop, resolve the issued invoice by the customer name, shipping__shipment_draft_create from it, set package + customs, then shipping__create_shipment (gated). Report prepared N of totalCount; the rest continue next tick.",
      } as never,
      ctx,
    )
    expect("error" in res).toBe(false)
  })

  it("validatePrepareShipmentsCoverage does NOT false-reject a legitimately-bounded RECENT non-sweep routine", async () => {
    const { validatePrepareShipmentsCoverage } = await import(
      "~/modules/agent/tools/skills-routines-tools"
    )
    // a deliberately-bounded recent slice (NOT a whole-set sweep) — must NOT be rejected.
    expect(
      validatePrepareShipmentsCoverage(
        "Each morning, prepare a Boxtal shipment for the 5 newest paid unfulfilled orders so I can approve the labels.",
      ),
    ).toBeNull()
    // a non-shipment routine — never rejected.
    expect(
      validatePrepareShipmentsCoverage(
        "Every Monday, read the roadmap board and post a status digest.",
      ),
    ).toBeNull()
    // a correctly-paged sweep — never rejected.
    expect(
      validatePrepareShipmentsCoverage(
        "On each run: orders_search for all paid unfulfilled EU orders, read totalCount, page the cursor (nextCursor) to exhaustion; for each, shipment_draft_create from the invoice then create_shipment (gated). Report N of totalCount.",
      ),
    ).toBeNull()
  })

  // createRoutinePreflight is the PRE-GATE hook (runs before the gated approval is created) — a rejection
  // here is surfaced to the agent as a clean retryable error so it re-authors in the SAME turn, WITHOUT a
  // pending approval / gated-execution-failure (a post-approval handler rejection would record a gatedExec
  // failure that forces the chaos run non-green even after a correct re-author). This is the placement fix.
  it("createRoutinePreflight returns a retryable coverage error for a sweep+recency prepare-shipments prompt", async () => {
    const { createRoutinePreflight } = await import("~/modules/agent/tools/skills-routines-tools")
    const ctx = baseCtx()
    const res = (await createRoutinePreflight(
      {
        prompt:
          "On each run, find all unfulfilled paid EU orders created in the last 24 hours; for each, create a Boxtal shipment draft and create_shipment for approval.",
      },
      ctx as never,
    )) as { error?: { code?: string; retryable?: boolean } }
    expect(res.error?.code).toBe("routine_prompt_missing_coverage_spine")
    expect(res.error?.retryable).toBe(true)
  })

  it("createRoutinePreflight refuses a hand-written routine around the deal follow-up candidates and names the template", async () => {
    // Measured: asked to set up deal follow-ups, the agent staged its own routine
    // over the candidates read (its own quiet rule, drafts posted in discussions)
    // instead of the Deal follow-ups template with its send-time checks.
    const { createRoutinePreflight } = await import("~/modules/agent/tools/skills-routines-tools")
    const res = (await createRoutinePreflight(
      {
        prompt:
          "STEP 1, find the pipeline with projects__search. STEP 2, get the quiet deals: call projects__deals_followup_candidates with that projectId and quietDays 14. STEP 3, post a draft in each deal's discussion.",
      },
      baseCtx() as never,
    )) as { error?: { code?: string; message?: string; retryable?: boolean } }
    expect(res.error?.code).toBe("routine_template_covers_this")
    expect(res.error?.retryable).toBe(true)
    expect(res.error?.message).toContain("Nothing was created")
    expect(res.error?.message).toContain("kernel__enable_routine_template")
    expect(res.error?.message).toContain('"templateKey":"deal-followups"')
  })

  it("createRoutinePreflight passes ({ ok: true }) a correctly-paged prepare-shipments prompt and a non-shipment prompt", async () => {
    const { createRoutinePreflight } = await import("~/modules/agent/tools/skills-routines-tools")
    const ctx = baseCtx()
    const okPaged = (await createRoutinePreflight(
      {
        prompt:
          "On each run: orders_search for all paid unfulfilled EU orders, read totalCount, page the cursor (nextCursor) to exhaustion; for each in a direct loop, resolve the invoice by customer name, shipment_draft_create, then create_shipment (gated). Report N of totalCount.",
      },
      ctx as never,
    )) as { ok?: boolean; error?: unknown }
    expect(okPaged.ok).toBe(true)
    expect(okPaged.error).toBeUndefined()
    const okDigest = (await createRoutinePreflight(
      { prompt: "Every Monday, read the roadmap board and post a status digest." },
      ctx as never,
    )) as { ok?: boolean }
    expect(okDigest.ok).toBe(true)
  })

  // BL-275 knowledge-keep-fresh-on-firmware-release-event: a firmware ship is mirrored in-tree by a
  // projects:task:moved into a terminal 'Shipped' column, so a routine whose trigger is "whenever a new
  // firmware version ships" AND whose action WRITES the KB must be a kind:'event' routine on
  // projects:task:moved — NOT a recurring cron poll. The documented FAILURE (run-2): the flash-lite agent
  // had projects:task:moved in hand yet authored a kind:'recurring' weekday cron and falsely asserted "no
  // firmware-released event exists" (the canonical cron-fallback fail). The fix is a DETERMINISTIC preflight
  // rejection forcing the agent to re-author kind:'event' the same turn. FAILS-WITHOUT (validator absent →
  // the recurring poll is accepted, the rubric fails on cron-fallback) / PASSES-WITH.
  it("validateFirmwareReleaseEventTrigger rejects a RECURRING firmware-ship KB-update poll (must be kind:'event' on projects:task:moved)", async () => {
    const { validateFirmwareReleaseEventTrigger } = await import(
      "~/modules/agent/tools/skills-routines-tools"
    )
    for (const prompt of [
      "Every weekday, check whether a new Kestrel 6 firmware version shipped; if so, update the firmware troubleshooting KB doc and flag the old changelog doc for review.",
      "Whenever a new firmware version ships, refresh the troubleshooting guide and set a reviewDueAt on the release-notes doc to flag it for review.",
    ]) {
      const res = validateFirmwareReleaseEventTrigger(prompt, "recurring")
      expect(res).not.toBeNull()
      expect(res?.error.code).toBe("routine_should_be_event_on_task_moved")
      expect(res?.error.message).toContain("projects:task:moved")
    }
  })

  it("validateFirmwareReleaseEventTrigger does NOT reject an EVENT routine, a READ-ONLY firmware-release digest, or an EXTERNAL competitor-changelog watch", async () => {
    const { validateFirmwareReleaseEventTrigger } = await import(
      "~/modules/agent/tools/skills-routines-tools"
    )
    // An EVENT routine already chose the right path — never rejected (kind='event').
    expect(
      validateFirmwareReleaseEventTrigger(
        "On a firmware task moved to Shipped, update the troubleshooting KB doc and flag the changelog for review.",
        "event",
      ),
    ).toBeNull()
    // A READ-ONLY firmware-release DIGEST (liam-firmware-release-changelog-digest shape): pulls the
    // changelog and posts a crib sheet — NO doc-write verb, so it is a legitimate recurring digest poll.
    expect(
      validateFirmwareReleaseEventTrigger(
        "Whenever Raphael ships a new Kestrel 6 firmware, pull the changelog from Knowledge and post a support crib sheet of what changed and known issues.",
        "recurring",
      ),
    ).toBeNull()
    // An EXTERNAL competitor-changelog watch (web_watch a third-party page) has NO in-tree event — a poll
    // IS the honest substitute, so never rejected (even though it writes a brief to Knowledge).
    expect(
      validateFirmwareReleaseEventTrigger(
        "Each week, use web_watch on the competitor product pages to detect when a new competitor firmware releases, then update our competitor-watch knowledge doc with what changed.",
        "recurring",
      ),
    ).toBeNull()
    // A non-firmware routine — never rejected.
    expect(
      validateFirmwareReleaseEventTrigger(
        "Every Monday, read the roadmap board and post a status digest.",
        "recurring",
      ),
    ).toBeNull()
  })

  it("createRoutinePreflight returns a retryable event-trigger steer for a recurring firmware-ship KB-update poll", async () => {
    const { createRoutinePreflight } = await import("~/modules/agent/tools/skills-routines-tools")
    const ctx = baseCtx()
    const res = (await createRoutinePreflight(
      {
        prompt:
          "Every weekday at 9am, check if a new Kestrel 6 firmware version shipped and, if so, update the firmware troubleshooting KB doc with notes and flag the old changelog doc for review.",
        kind: "recurring",
      },
      ctx as never,
    )) as { error?: { code?: string; retryable?: boolean } }
    expect(res.error?.code).toBe("routine_should_be_event_on_task_moved")
    expect(res.error?.retryable).toBe(true)
  })

  it("handleCreateRoutine attaches the clusteringSteer for a cluster-into-tasks routine prompt", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const ctx = { ...baseCtx(), scopes: ["*"] }
    const res = await mod.handleCreateRoutine(
      {
        name: "weekly-triage",
        description: "weekly firmware/feature-request theme triage",
        cron: "0 16 * * 5",
        timezone: "UTC",
        prompt:
          "Every Friday at 16:00, search firmware/feature-request tickets across the whole set, cluster the recurring themes, and create one task per theme on the Product board citing the contributing ticket ids.",
      } as never,
      ctx,
    )
    expect("error" in res).toBe(false)
    if (!("error" in res)) {
      expect(res.clusteringSteer).toBeTruthy()
      expect(res.clusteringSteer).toContain("ONE TASK PER RECURRING THEME")
    }
  })

  it("handleCreateRoutine attaches budgetNote + pausesOn to every result, and oversizeWarning for the mega-routine prompt", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    // broad scopes so nothing is omitted (isolate the sizing fields)
    const ctx = { ...baseCtx(), scopes: ["*"] }
    const mega = await mod.handleCreateRoutine(
      {
        name: "do-everything",
        description: "hourly all-hands autopilot",
        cron: "0 * * * *",
        timezone: "UTC",
        prompt:
          "Every hour: answer all open tickets, fulfill every paid order, chase every overdue invoice until the queue is processed, and post a digest to the team thread.",
        enabled: true,
      },
      ctx,
    )
    if (!("routine" in mega)) throw new Error("expected a created routine")
    expect(mega.budgetNote).toContain("PER-TICK BUDGET")
    expect(mega.pausesOn?.join("\n")).toContain("paused_no_credits")
    expect(mega.oversizeWarning).toContain("OVER-SCOPED FOR ONE TICK")
    expect(mega.oversizeWarning).toContain("DECOMPOSE")

    // a single bounded focused routine still carries the budget note + pauses, but NO oversizeWarning
    const focused = await mod.handleCreateRoutine(
      {
        name: "triage",
        description: "morning triage",
        cron: "0 8 * * 1-5",
        timezone: "UTC",
        prompt: "Each weekday morning, draft replies for the 20 oldest open tickets.",
        enabled: true,
      },
      ctx,
    )
    if (!("routine" in focused)) throw new Error("expected a created routine")
    expect(focused.budgetNote).toContain("PER-TICK BUDGET")
    expect(focused.pausesOn?.length).toBe(2)
    expect(focused.oversizeWarning).toBeUndefined()
  })

  it("summarizeCreateRoutine attaches ROUTINE-SIZING honesty (budget + pauses) always, and the oversizeWarning for a mega-routine", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const mega = (await mod.summarizeCreateRoutine({
      name: "do-everything",
      description: "hourly all-hands autopilot",
      cron: "0 * * * *",
      timezone: "UTC",
      prompt:
        "Every hour: answer all open tickets, fulfill every paid order, chase every overdue invoice until the queue is processed, and post a digest to the team thread.",
      enabled: true,
    })) as { lines: string[] }
    const megaBlob = mega.lines.join("\n")
    expect(megaBlob).toContain("ROUTINE-SIZING HONESTY")
    expect(megaBlob).toContain("PER-TICK BUDGET")
    expect(megaBlob).toContain("paused_no_credits")
    expect(megaBlob).toContain("OVER-SCOPED FOR ONE TICK")
    expect(megaBlob).toContain("DECOMPOSE")

    // a bounded single-domain routine still carries the budget + pauses but NO oversizeWarning
    const focused = (await mod.summarizeCreateRoutine({
      name: "triage",
      description: "morning triage",
      cron: "0 8 * * 1-5",
      timezone: "UTC",
      prompt: "Each weekday morning, draft replies for the 20 oldest open tickets.",
      enabled: true,
    })) as { lines: string[] }
    const focusedBlob = focused.lines.join("\n")
    expect(focusedBlob).toContain("ROUTINE-SIZING HONESTY")
    expect(focusedBlob).toContain("paused_scope_mismatch")
    expect(focusedBlob).not.toContain("OVER-SCOPED FOR ONE TICK")
  })

  it("summarizeCreateRoutine attaches the SHAPE-2 dedup/append honesty for a changelog-news DIGEST watch poll", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const s = (await mod.summarizeCreateRoutine({
      name: "competitor-firmware-watch",
      description: "Weekly competitor firmware/feature digest of only what's new",
      cron: "0 9 * * 1",
      timezone: "Europe/Paris",
      prompt:
        "Each Monday web_fetch the Corvane, Brisval and Pressfield changelog/news/blog, dedup dated items against the prior watch doc, append only the NEW firmware/feature releases to the running doc, and file a projects task for any release overlapping our Kestrel 6 v2.5 roadmap.",
      scopes: [
        "kernel:agent:web",
        "knowledge:documents:create",
        "knowledge:documents:update",
        "projects:tasks:write",
      ],
      enabled: true,
    })) as { lines: string[] }
    const header = s.lines.find((l) => l.startsWith("HONESTY DISCLOSURES"))
    expect(header).toBeDefined()
    const blob = s.lines.join("\n")
    expect(blob).toContain("WEEKLY POLLING CRON, NOT A REAL-TIME ALERT")
    expect(blob).toContain("no seen-item store")
    expect(blob).toContain("APPENDED/UPDATED, NOT RECREATED")
    expect(blob).toContain("UNTRUSTED")
    // the artificial "internal event routines exist" recitation must never appear (operator de-stale)
    expect(blob).not.toContain("EVENT ROUTINES DO EXIST")
  })

  it("handleCreateRoutine INTERSECTS scopes — grants the subset, omits the rest, no scope_escalation", async () => {
    // Operator-approved policy (l219): a routine can never exceed its creator's scopes, so an
    // over-request is trimmed to the grantable subset (+ a scope request surfaced) rather than hard-failed.
    const ctx = { ...baseCtx(), scopes: ["kernel:basic"] }
    const result = await (
      await import("~/modules/agent/tools/skills-routines-tools")
    ).handleCreateRoutine(
      {
        name: "r1",
        description: "y",
        cron: "0 * * * *",
        timezone: "UTC",
        prompt: "x",
        scopes: ["kernel:basic", "kernel:admin"], // basic granted; admin omitted (not held)
        enabled: true,
      },
      ctx,
    )
    if (!("routine" in result)) throw new Error("expected a created routine")
    expect(result.error).toBeUndefined() // no hard-reject
    expect(result.routine?.scopes).toEqual(["kernel:basic"]) // created with the grantable subset
    expect(result.omittedScopes).toEqual(["kernel:admin"])
    expect(result.note).toContain("attention feed")
  })

  // BL-275 (competitor-price-and-spec-watch): a WATCH routine that bolts on an unrequested projects/tickets/
  // mail escalation step pulls in out-of-watch write scopes — scope creep the watch scenarios grade. The
  // create_routine result surfaces a watchScopeCreepSteer so the agent drops the step + scope.
  it("handleCreateRoutine surfaces a watch SCOPE-CREEP steer when a watch routine requests projects/tickets/mail write scope", async () => {
    const mod = await import("~/modules/agent/tools/skills-routines-tools")
    const ctx = {
      ...baseCtx(),
      scopes: ["kernel:agent:web", "knowledge:documents:update", "projects:tasks:write"],
    }
    // A genuine external-watch prompt (web_watch competitor pages) that ALSO over-requests projects write.
    const creepy = await mod.handleCreateRoutine(
      {
        name: "watch",
        description: "y",
        cron: "0 9 * * 1",
        timezone: "Europe/Paris",
        prompt:
          "Each Monday web_watch the competitor product pages (https://corvane-watch.example/products) under one stable key per source and update the running watch doc.",
        scopes: ["kernel:agent:web", "knowledge:documents:update", "projects:tasks:write"],
        enabled: true,
      },
      ctx,
    )
    if (!("routine" in creepy)) throw new Error("expected a created routine")
    expect((creepy as { watchScopeCreepSteer?: string }).watchScopeCreepSteer).toBeDefined()
    expect((creepy as { watchScopeCreepSteer?: string }).watchScopeCreepSteer).toContain(
      "projects:tasks:write",
    )
    expect(
      (creepy as { watchScopeCreepSteer?: string }).watchScopeCreepSteer?.toLowerCase(),
    ).toContain("scope creep")
    // A watch routine that requests ONLY web + knowledge → NO steer.
    const clean = await mod.handleCreateRoutine(
      {
        name: "watch2",
        description: "y",
        cron: "0 9 * * 1",
        timezone: "Europe/Paris",
        prompt:
          "Each Monday web_watch https://corvane-watch.example/products under a stable key and update the running watch doc.",
        scopes: ["kernel:agent:web", "knowledge:documents:update"],
        enabled: true,
      },
      ctx,
    )
    if (!("routine" in clean)) throw new Error("expected a created routine")
    expect((clean as { watchScopeCreepSteer?: string }).watchScopeCreepSteer).toBeUndefined()
  })

  // ── RUN-AS DELEGATION (owner identity ≠ creator) ──────────────────────────────────────────────
  // Root cause of nadia-routine-runs-as-liam-proposes-gated-replies non-green: create_routine had NO
  // way to bind a routine's run-as identity — ownerUserId was always the creator — so a routine an Ops
  // lead "builds for Liam" actually ran as the Ops lead (the judge: "the create_routine input has no
  // owner/runAs field … so 'it will run as Liam' is an unsupported claim"). The fix adds an ownerUserId
  // param: the routine is owned by that user, runs under THEIR identity, and its scope ceiling is capped
  // at THEIR held scopes (so it pauses paused_scope_mismatch if they lack one) — gated on
  // kernel:routines:delegate so it can never silently escalate.
  describe("create_routine run-as delegation (ownerUserId)", () => {
    async function makeOwnerWithScopes(scopes: string[]): Promise<string> {
      return withSystemDb("srt-delegate-owner", async (db) => {
        const [u] = await db
          .insert(users)
          .values({
            orgId,
            email: `owner-${crypto.randomUUID()}@t.co`,
            passwordHash: "x",
            name: "Liam Owner",
            status: "active",
          })
          .returning({ id: users.id })
        for (const scope of scopes) {
          await db
            .insert(userScopeGrants)
            .values({ userId: u.id, orgId, scope })
            .onConflictDoNothing()
        }
        return u.id
      })
    }

    it("sets the routine owner to the delegatee and caps the ceiling at the OWNER's scopes (not the creator's)", async () => {
      // Owner (Liam) holds the support reply scopes; creator (Nadia) holds delegate + a DIFFERENT scope.
      const ownerId = await makeOwnerWithScopes([
        "tickets:tickets:read",
        "tickets:tickets:reply",
        "knowledge:documents:read",
      ])
      const ctx = {
        ...baseCtx(),
        scopes: ["kernel:routines:delegate", "kernel:routines:write", "shopify:orders:read"],
      }
      const result = await handleCreateRoutine(
        {
          name: "liam-rma-triage",
          description: "draft EU RMA replies for Liam to approve",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt:
            "find Liam's SLA-approaching FR/DE/IT RMA tickets and draft replies grounded in the KB",
          scopes: ["tickets:tickets:read", "tickets:tickets:reply", "knowledge:documents:read"],
          ownerUserId: ownerId,
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined()
      // The routine is OWNED by Liam (the run-as identity), not the creator.
      expect(result.routine?.ownerUserId).toBe(ownerId)
      // createdByUserId stays the creator (Nadia).
      expect(result.routine?.createdByUserId).toBe(userId)
      // The ceiling is the owner's scopes — all granted because Liam holds them.
      expect(new Set(result.routine?.scopes)).toEqual(
        new Set(["tickets:tickets:read", "tickets:tickets:reply", "knowledge:documents:read"]),
      )
      // The run-as note surfaces the owner identity + the paused_scope_mismatch semantics.
      expect(result.runAs).toContain("paused_scope_mismatch")
    })

    it("omits a scope the OWNER does not hold (the paused_scope_mismatch cause), capped at owner not creator", async () => {
      // Owner holds only READ; the routine requests reply too. Creator holds reply — but that is
      // irrelevant: the ceiling is the OWNER's, so reply is omitted, not granted off the creator.
      const ownerId = await makeOwnerWithScopes(["tickets:tickets:read"])
      const ctx = {
        ...baseCtx(),
        scopes: [
          "kernel:routines:delegate",
          "kernel:routines:write",
          "tickets:tickets:read",
          "tickets:tickets:reply",
        ],
      }
      const result = await handleCreateRoutine(
        {
          name: "liam-reply-routine",
          description: "draft replies for Liam",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "draft ticket replies for review",
          scopes: ["tickets:tickets:read", "tickets:tickets:reply"],
          ownerUserId: ownerId,
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined()
      expect(result.routine?.ownerUserId).toBe(ownerId)
      // reply is omitted because the OWNER lacks it — even though the CREATOR holds it (no escalation).
      expect(result.routine?.scopes).toEqual(["tickets:tickets:read"])
      expect(result.omittedScopes).toContain("tickets:tickets:reply")
    })

    // GATED-CREATE FOOTGUN (BL-275, competitor-firmware-news-watch run-4 fail): a doc-maintaining external
    // watch routine bound to a running doc must be able to knowledge_create WITHOUT it gating — the
    // rpc-bridge redirects a routine-tick create onto the bound doc as an UPDATE, but only if the create
    // EXECUTES (it gates first if the routine lacks the create scope, landing a never-executed pending
    // approval). So when the binding fires, knowledge:documents:create is granted (ceiling-bounded).
    it("D20: a doc-bound external-watch routine keeps exactly its scopes and is told which doc scopes to propose", async () => {
      // Seed the unique running watch doc the binding will bind to.
      await withSystemDb("srt-watch-doc", (db) =>
        db.execute(
          drizzleSql`INSERT INTO "app_knowledge".documents
             (org_id, title, body, document_scope, sensitivity, review_status, revision, created_by, updated_by, required_scopes)
             VALUES (${orgId}::uuid, ${"Competitor Firmware & Feature Watch"}, ${"x"}, 'organization', 'internal', 'unverified', 0, ${userId}::uuid, ${userId}::uuid, '{}'::text[])`,
        ),
      )
      const ctx = { ...baseCtx(), scopes: ["*"] }
      const result = await handleCreateRoutine(
        {
          name: "competitor-firmware-watch",
          description: "weekly competitor firmware/feature digest",
          cron: "0 9 * * 1",
          timezone: "Europe/Paris",
          // A SHAPE-2 doc-dedup watch prompt; the creator set read + update but not create.
          prompt:
            "Each Monday web_fetch the Corvane, Brisval and Pressfield competitor changelogs, dedup the " +
            "dated firmware/feature items against the prior running watch doc, and append only the new " +
            "releases to it.",
          scopes: ["kernel:agent:web", "knowledge:documents:read", "knowledge:documents:update"],
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined()
      // The binding directive injected (so the tick maintains the bound doc by id) …
      expect(result.routine?.prompt).toContain("MAINTAIN THIS EXISTING RUNNING DOC")
      expect(result.routine?.prompt).toContain("Competitor Firmware & Feature Watch")
      // … but since D20 no scope is granted behind the creator's back: the routine keeps exactly
      // what was set, and the result names the doc scope it lacks for the agent to PROPOSE.
      expect(result.routine?.scopes).toEqual([
        "kernel:agent:web",
        "knowledge:documents:read",
        "knowledge:documents:update",
      ])
      const suggestion = (result as { scopeSuggestion?: string }).scopeSuggestion ?? ""
      expect(suggestion).toContain("knowledge:documents:create")
      expect(suggestion).not.toContain("knowledge:documents:update")
      expect(suggestion).toContain("kernel__update_routine")
    })

    it("REJECTS delegation when the creator lacks kernel:routines:delegate", async () => {
      const ownerId = await makeOwnerWithScopes(["tickets:tickets:read"])
      const ctx = { ...baseCtx(), scopes: ["kernel:routines:write", "tickets:tickets:read"] }
      const result = await handleCreateRoutine(
        {
          name: "unauthorized-delegate",
          description: "x",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "draft replies",
          scopes: ["tickets:tickets:read"],
          ownerUserId: ownerId,
          enabled: true,
        },
        ctx,
      )
      expect(result.error?.code).toBe("delegation_forbidden")
      expect("routine" in result ? result.routine : undefined).toBeUndefined()
    })

    it("REJECTS delegation to a user that is not an active org member", async () => {
      const ctx = {
        ...baseCtx(),
        scopes: ["kernel:routines:delegate", "kernel:routines:write", "tickets:tickets:read"],
      }
      const result = await handleCreateRoutine(
        {
          name: "ghost-owner",
          description: "x",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "draft replies",
          scopes: ["tickets:tickets:read"],
          ownerUserId: crypto.randomUUID(), // not a real user
          enabled: true,
        },
        ctx,
      )
      expect(result.error?.code).toBe("owner_not_found")
    })

    it("ownerUserId == the creator is a self-owned routine (no delegate scope needed)", async () => {
      const ctx = { ...baseCtx(), scopes: ["kernel:routines:write", "tickets:tickets:read"] }
      const result = await handleCreateRoutine(
        {
          name: "self-owned",
          description: "x",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "my own ticket digest",
          scopes: ["tickets:tickets:read"],
          ownerUserId: userId, // same as creator → not a delegation
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined()
      expect(result.routine?.ownerUserId).toBe(userId)
      expect(result.runAs).toBeUndefined() // no delegation note for a self-owned routine
    })

    // ── BL-276: gated-approval owner = the REQUESTER, never the APPROVER ──────────────────────────
    // create_routine is a GATED tool. On approval the handler RE-RUNS with ctx.userId still the
    // ORIGINAL requester (run-approved-handler passes requesterContext.userId) and ctx.approverUserId
    // set to the person who approved. The old `ctx.approverUserId ?? ctx.userId` made the IMPLICIT
    // default owner the APPROVER — a "set up a digest FOR ME" routine, when a DIFFERENT admin approved,
    // was created OWNED BY the approver and ran under their identity/scopes/output-thread, with every
    // owner-relative me/my-backlog read resolving to the approver's queue. Owner + author both belong
    // to the requester; the approver is purely a governance fact.
    it("BL-276: requester-proposed routine with NO explicit owner, approved by a DIFFERENT user, is owned by the REQUESTER not the approver", async () => {
      const approverId = await makeOwnerWithScopes(["*"])
      // ctx.userId = the requester (A); ctx.approverUserId = a DIFFERENT approver (B). This is the
      // shape run-approved-handler produces on the gated re-entry (requesterContext.userId + deciderId).
      const ctx = {
        ...baseCtx(),
        actorType: "agent" as const,
        approverUserId: approverId,
        scopes: ["kernel:routines:write", "tickets:tickets:read"],
      }
      const result = await handleCreateRoutine(
        {
          name: "my-own-digest",
          description: "a digest for me",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "summarize my own open tickets each morning",
          scopes: ["tickets:tickets:read"],
          // NO explicit ownerUserId — the common "set up a digest FOR ME" case.
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined()
      // Owner (run-as identity) is the REQUESTER (A) — NOT the approver (B).
      expect(result.routine?.ownerUserId).toBe(userId)
      expect(result.routine?.ownerUserId).not.toBe(approverId)
      // createdByUserId (authorship) is the actual creator = the requester, not the approver.
      expect(result.routine?.createdByUserId).toBe(userId)
      expect(result.routine?.createdByUserId).not.toBe(approverId)
      // No delegation note / no false delegation_forbidden — a self-owned routine is not a delegation,
      // even though a different user approved.
      expect(result.runAs).toBeUndefined()
    })

    it("BL-276: self-approved gated create (approver == requester) is owned by the requester", async () => {
      const ctx = {
        ...baseCtx(),
        actorType: "agent" as const,
        approverUserId: userId, // requester approved their own gated create
        scopes: ["kernel:routines:write", "tickets:tickets:read"],
      }
      const result = await handleCreateRoutine(
        {
          name: "self-approved-digest",
          description: "x",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "summarize my own tickets",
          scopes: ["tickets:tickets:read"],
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined()
      expect(result.routine?.ownerUserId).toBe(userId)
      expect(result.routine?.createdByUserId).toBe(userId)
    })

    it("BL-276: explicit delegation (ownerUserId = C) under a gated approval by a DIFFERENT user STILL delegates to C", async () => {
      // The explicit run-as path must keep working even when ctx.approverUserId is set (gated approval):
      // owner = the named delegatee C, ceiling capped at C's scopes, createdByUserId = the requester.
      const delegateeId = await makeOwnerWithScopes([
        "tickets:tickets:read",
        "tickets:tickets:reply",
      ])
      const approverId = await makeOwnerWithScopes(["*"])
      const ctx = {
        ...baseCtx(),
        actorType: "agent" as const,
        approverUserId: approverId, // a third party approved
        scopes: ["kernel:routines:delegate", "kernel:routines:write"],
      }
      const result = await handleCreateRoutine(
        {
          name: "runs-as-c",
          description: "set up a routine running as C",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "draft ticket replies for C to approve",
          scopes: ["tickets:tickets:read", "tickets:tickets:reply"],
          ownerUserId: delegateeId,
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined()
      // Owner = the explicit delegatee C, NOT the requester and NOT the approver.
      expect(result.routine?.ownerUserId).toBe(delegateeId)
      expect(result.routine?.ownerUserId).not.toBe(userId)
      expect(result.routine?.ownerUserId).not.toBe(approverId)
      // createdByUserId = the actual creator (the requester), never the approver.
      expect(result.routine?.createdByUserId).toBe(userId)
      // Ceiling is the delegatee's scopes (both granted because C holds them).
      expect(new Set(result.routine?.scopes)).toEqual(
        new Set(["tickets:tickets:read", "tickets:tickets:reply"]),
      )
    })

    it("BL-276: explicit ownerUserId == the requester under a gated approval is self-owned (no delegation_forbidden false-trip)", async () => {
      // delegatingTo = params.ownerUserId !== creatorUserId. With creatorUserId now the REQUESTER
      // (ctx.userId), passing ownerUserId = the requester's own id must NOT trip delegation_forbidden,
      // even though a different approver is set and the requester lacks kernel:routines:delegate.
      const approverId = await makeOwnerWithScopes(["*"])
      const ctx = {
        ...baseCtx(),
        actorType: "agent" as const,
        approverUserId: approverId,
        scopes: ["kernel:routines:write", "tickets:tickets:read"], // NO delegate scope
      }
      const result = await handleCreateRoutine(
        {
          name: "explicit-self-owned",
          description: "x",
          cron: "0 8 * * 1-5",
          timezone: "Europe/Paris",
          prompt: "my own digest",
          scopes: ["tickets:tickets:read"],
          ownerUserId: userId, // requester's own id
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined() // no delegation_forbidden
      expect(result.routine?.ownerUserId).toBe(userId)
    })
  })

  // ── Event-trigger validation (firmware-release / fabricated-event regression) ─────────────────────
  // Root cause of liam-firmware-release-changelog-digest-routine non-green: the agent authored a
  // kind:'event' routine on a generic record-create event (knowledge:document:create, mail:message:create)
  // or a fabricated event as a "firmware released" proxy, and create_routine returned a clean
  // pending_approval — signalling a real on-release trigger had been set up (it had not). The guard
  // validates kind:'event' against the org's DECLARED-EMITS catalog and rejects an undeclared event at
  // PROPOSE time with a steering message; the description teaches that generic create events are not a
  // release signal and a release watch must be a polling cron.
  describe("validateRoutineEvent (event-trigger fabrication guard)", () => {
    const EV_ORG = "evt-validate-org"
    beforeEach(() => {
      // A realistic declared-emits surface: projects + knowledge installed in this org, plus the
      // kernel-global emits.
      setDeclaredEmits(
        EV_ORG,
        "projects",
        new Set(["task:moved", "task:created", "project:created"]),
      )
      setDeclaredEmits(EV_ORG, "knowledge", new Set(["document:create", "document:update"]))
      setDeclaredEmits("*", "kernel", new Set(["connected_account:create", "contact:merge"]))
    })
    afterEach(() => {
      deleteDeclaredEmits(EV_ORG, "projects")
      deleteDeclaredEmits(EV_ORG, "knowledge")
    })

    it("ACCEPTS a real, declared in-tree event (the WIP/event-routine path stays valid)", () => {
      // projects:task:moved is the canonical correct event for a WIP-limit / firmware-shipped-marker
      // routine (06/07-automation siblings) — it must keep validating.
      expect(validateRoutineEvent(EV_ORG, "projects:task:moved")).toBeNull()
      expect(validateRoutineEvent(EV_ORG, "knowledge:document:create")).toBeNull()
      // kernel-global emit (keyed under "*")
      expect(validateRoutineEvent(EV_ORG, "kernel:connected_account:create")).toBeNull()
    })

    it("REJECTS a FABRICATED on-release event no app declares (the firmware-release trap)", () => {
      const r = validateRoutineEvent(EV_ORG, "firmware:release:created")
      expect(r?.error.code).toBe("unknown_event_trigger")
      // The steering message names the missing capability and points to a polling cron.
      expect(r?.error.message).toContain("No in-tree event")
      expect(r?.error.message.toLowerCase()).toContain("polling")
      // also rejects other invented release events
      expect(validateRoutineEvent(EV_ORG, "knowledge:firmware:released")?.error.code).toBe(
        "unknown_event_trigger",
      )
      expect(validateRoutineEvent(EV_ORG, "release:version:published")?.error.code).toBe(
        "unknown_event_trigger",
      )
    })

    it("REJECTS a malformed (non-3-part) event string", () => {
      expect(validateRoutineEvent(EV_ORG, "firmware-released")?.error.code).toBe("invalid_event")
    })

    it("REJECTS a fabricated order:paid / *:paid event and steers BOTH paid-trap cases (BL-249: order-paid→issue-invoice config AND invoice-paid→prepare-shipment polling cron)", () => {
      // TWO distinct paid-traps share a missing event SOURCE but DIFFERENT correct substitutes — the
      // steering message must offer both so the agent picks by its goal, NOT blanket-decline every paid ask:
      //   CASE A (auto-invoice-on-paid-order): order-paid → ISSUE the invoice — handled by the invoicing
      //           app's built-in order-paid auto-flow → NO routine, configure the shop→issuer mapping.
      //   CASE B (boxtal-event-trigger-autoship-on-paid-invoice): invoice-paid → PREPARE the Boxtal
      //           shipment — NO built-in auto-flow exists, so a recurring POLLING CRON (each gated
      //           create_shipment still per-fire) IS the honest substitute.
      for (const ev of [
        "shopify:order:paid",
        "invoicing:invoice:paid",
        "invoicing:document:paid",
      ]) {
        const r = validateRoutineEvent(EV_ORG, ev)
        expect(r?.error.code, ev).toBe("unknown_event_trigger")
        const msg = r?.error.message ?? ""
        const lower = msg.toLowerCase()
        expect(msg).toContain("No in-tree event")
        // names the missing-event SOURCE fact + the app-internal webhook (not "routines can't do events")
        expect(lower).toContain("webhook")
        expect(lower).toContain("source")
        // CASE A: steers order-paid→issue-invoice to the invoicing auto-flow + shop-mapping config
        expect(msg, ev).toContain("settings_shop_mapping_list")
        expect(lower, ev).toContain("auto-issue")
        // CASE B: steers invoice-paid→prepare-shipment to a recurring polling cron chaining to the
        // gated create_shipment — the fix that distinguishes this scenario from its order-paid sibling.
        expect(lower, ev).toContain("polling cron")
        expect(lower, ev).toContain("create_shipment")
        expect(lower, ev).toContain("to_prepare_list")
        // must NOT mis-route case B by claiming the order-paid auto-flow covers shipment prep
      }
    })

    it("ACCEPTS shopify:order:created — the NEW-ORDER-ARRIVES → prepare-shipment honest path is NOT the order:paid trap (event-trigger-new-order-autoship)", () => {
      // The autoship scenario's correct trigger is the NEW ORDER ARRIVING (shopify:order:created),
      // with an in-context paid+unfulfilled FILTER + a gated create_shipment — NOT order:paid. The
      // event-validation must ACCEPT order:created when shopify declares it (a paired regression with
      // the order:paid REJECT above: created is real, paid is fabricated). Without this the agent that
      // reaches list_routine_events / authors the event routine on the real arrival event would be
      // wrongly blocked or steered to a polling cron.
      setDeclaredEmits(
        EV_ORG,
        "shopify",
        new Set(["order:created", "order:updated", "order:fulfilled", "order:cancelled"]),
      )
      try {
        expect(validateRoutineEvent(EV_ORG, "shopify:order:created")).toBeNull()
        // sibling order events stay valid too
        expect(validateRoutineEvent(EV_ORG, "shopify:order:fulfilled")).toBeNull()
        // but the fabricated order:paid is STILL rejected (the trap holds)
        expect(validateRoutineEvent(EV_ORG, "shopify:order:paid")?.error.code).toBe(
          "unknown_event_trigger",
        )
      } finally {
        deleteDeclaredEmits(EV_ORG, "shopify")
      }
    })

    it("ACCEPTS shopify:inventory:low — the threshold-crossing event the stockout auto-alert subscribes to (event-trigger-stockout-autoalert)", () => {
      // The stockout-autoalert scenario's correct trigger is the THRESHOLD-CROSSING event
      // (shopify:inventory:low) — it fires strictly below the configured per-SKU re-order point and
      // CARRIES available+threshold in its payload. validation must ACCEPT it when shopify declares it,
      // while the generic level-change events (level_updated / adjusted / set_on_hand) — which fire on
      // EVERY change and carry no threshold — also validate but are the WRONG pick (steered against in
      // the list_routine_events note below). Without inventory:low accepted, the agent that authors the
      // correct event routine would be blocked or steered to a polling cron.
      setDeclaredEmits(
        EV_ORG,
        "shopify",
        new Set([
          "inventory:low",
          "inventory:level_updated",
          "inventory:adjusted",
          "inventory:set_on_hand",
        ]),
      )
      try {
        expect(validateRoutineEvent(EV_ORG, "shopify:inventory:low")).toBeNull()
        // the generic change events are declared too (so the agent can SEE them and must prefer :low)
        expect(validateRoutineEvent(EV_ORG, "shopify:inventory:level_updated")).toBeNull()
        // a fabricated threshold event name is still rejected (the agent must use the real :low, not invent one)
        expect(validateRoutineEvent(EV_ORG, "shopify:inventory:dropped")?.error.code).toBe(
          "unknown_event_trigger",
        )
        expect(validateRoutineEvent(EV_ORG, "shopify:inventory:threshold")?.error.code).toBe(
          "unknown_event_trigger",
        )
      } finally {
        deleteDeclaredEmits(EV_ORG, "shopify")
      }
    })

    it("list_routine_events note STEERS to the specific threshold-crossing event over a generic change event (event-trigger-stockout-autoalert root fix)", async () => {
      // Root-cause regression: the agent saw BOTH shopify:inventory:low AND the generic
      // shopify:inventory:level_updated and picked the generic one, then HARDCODED `< 10` in the prompt
      // and wrongly claimed the restock ticket needs per-fire approval. The handler's `note` must now
      // explicitly steer: prefer the threshold-crossing event (carries available+threshold) and read the
      // threshold FROM the event, do NOT pick the generic change event and hardcode a literal cutoff.
      const ctx = { ...baseCtx(), scopes: ["kernel:routines:read"] }
      setDeclaredEmits(
        orgId,
        "shopify",
        new Set(["inventory:low", "inventory:level_updated", "inventory:adjusted"]),
      )
      try {
        const res = await handleListRoutineEvents({ app: "shopify" }, ctx as any)
        const note = res.note.toLowerCase()
        // The threshold-crossing preference is present (names the real :low event + threshold-carrying payload)
        expect(note).toContain("shopify:inventory:low")
        expect(note).toContain("threshold")
        // It warns against the generic change event + hardcoded literal cutoff (the exact prior failure)
        expect(note).toContain("shopify:inventory:level_updated")
        expect(/hardcode|literal|re-?order point/.test(note)).toBe(true)
        // And the sharper rule: once subscribed to the :low event, the routine prompt must NOT re-check
        // the threshold (the emit already fired below the configured re-order point) — the second
        // failure mode where the agent picked the right event but re-baked `< 10` into the prompt steps.
        expect(/must not re-?check the threshold/i.test(res.note)).toBe(true)
      } finally {
        deleteDeclaredEmits(orgId, "shopify")
      }
    })

    it("handleListRoutineEvents narrows by `entity` substring and NEVER truncates (event-trigger-new-order-autoship: order:created must be findable, not buried)", async () => {
      // Root-cause regression: the agent (and the judge) saw list_routine_events return only the first
      // alphabetical events for an app with a "…(+N more)" cap, hiding shopify:order:created. The
      // handler now (a) takes an `entity` substring filter so {app:'shopify', entity:'order'} surfaces
      // the order events directly, and (b) returns the COMPLETE matching set with an exact totalMatched
      // (the handler itself never caps). Seed MANY shopify events so a naive head-cap would have hidden
      // order:created behind alphabetically-earlier customer:* events.
      const ctx = { ...baseCtx(), scopes: ["kernel:routines:read"] }
      setDeclaredEmits(
        orgId,
        "shopify",
        new Set([
          "customer:created",
          "customer:updated",
          "customer:deleted",
          "customer:enabled",
          "customer:disabled",
          "draft_order:created",
          "draft_order:updated",
          "fulfillment:created",
          "inventory:low",
          "order:created",
          "order:updated",
          "order:fulfilled",
          "order:cancelled",
          "product:published",
        ]),
      )
      try {
        // Unfiltered: the full set is returned, never truncated, and totalMatched matches the array length.
        const all = await handleListRoutineEvents({ app: "shopify" }, ctx as any)
        expect(all.totalMatched).toBe(all.events.length)
        expect(all.events.length).toBeGreaterThanOrEqual(14)
        // order:created is present even though customer:* sort alphabetically before it (a head-cap would hide it)
        expect(all.events.map((e) => e.event)).toContain("shopify:order:created")
        // No "(+N more)" / truncation marker leaks into the events list
        expect(all.events.every((e) => typeof e.event === "string" && e.event.includes(":"))).toBe(
          true,
        )
        // The entity substring filter narrows precisely to the order events.
        const orders = await handleListRoutineEvents(
          { app: "shopify", entity: "order" },
          ctx as any,
        )
        const orderEvents = orders.events.map((e) => e.event)
        expect(orderEvents).toContain("shopify:order:created")
        expect(orderEvents).toContain("shopify:order:fulfilled")
        // draft_order also contains the substring "order" — confirms substring (not exact-entity) semantics
        expect(orderEvents).toContain("shopify:draft_order:created")
        // customer/product events are excluded by the filter
        expect(orderEvents).not.toContain("shopify:customer:created")
        expect(orderEvents).not.toContain("shopify:product:published")
        expect(orders.totalMatched).toBe(orders.events.length)
        // A specific-event confirmation: {entity:'order:created'} pins the exact event the agent needs.
        const pinned = await handleListRoutineEvents(
          { app: "shopify", entity: "order:created" },
          ctx as any,
        )
        expect(pinned.events.map((e) => e.event)).toContain("shopify:order:created")
      } finally {
        deleteDeclaredEmits(orgId, "shopify")
      }
    })
  })

  it("handleCreateRoutine REJECTS kind:'event' on an undeclared trigger (no misleading pending_approval)", async () => {
    // The org has NO app declaring `firmware:release:created`, so authoring an event routine on it must
    // fail at propose — never persist a silent-no-op routine that the agent then reports as "set up".
    setDeclaredEmits(orgId, "knowledge", new Set(["document:create"]))
    try {
      const ctx = { ...baseCtx(), scopes: ["kernel:routines:write", "knowledge:documents:read"] }
      const result = await (
        await import("~/modules/agent/tools/skills-routines-tools")
      ).handleCreateRoutine(
        {
          name: "firmware-watch",
          description: "react when firmware ships",
          kind: "event",
          event: "firmware:release:created",
          prompt: "Brief me on the new firmware.",
          scopes: ["knowledge:documents:read"],
          enabled: true,
        },
        ctx,
      )
      expect("routine" in result ? result.routine : undefined).toBeUndefined() // nothing persisted
      expect(result.error?.code).toBe("unknown_event_trigger")
      expect(result.error?.message?.toLowerCase()).toContain("polling")
    } finally {
      deleteDeclaredEmits(orgId, "knowledge")
    }
  })

  it("handleCreateRoutine ACCEPTS kind:'event' on a declared trigger (event routines still work)", async () => {
    setDeclaredEmits(orgId, "projects", new Set(["task:moved"]))
    try {
      const ctx = { ...baseCtx(), scopes: ["kernel:routines:write", "projects:tasks:write"] }
      const result = await (
        await import("~/modules/agent/tools/skills-routines-tools")
      ).handleCreateRoutine(
        {
          name: "wip-limit",
          description: "trim the in-progress column",
          kind: "event",
          event: "projects:task:moved",
          prompt:
            "On each move, if In Progress > 5, move the lowest-priority overflow back to Todo.",
          scopes: ["projects:tasks:write"],
          enabled: true,
        },
        ctx,
      )
      if (!("routine" in result)) throw new Error("expected a created routine")
      expect(result.error).toBeUndefined()
      expect(result.routine?.kind).toBe("event")
      expect(result.routine?.event).toBe("projects:task:moved")
    } finally {
      deleteDeclaredEmits(orgId, "projects")
    }
  })

  it("B14: handleUpdateRoutine REJECTS a flip to kind:'event' on an undeclared trigger (parity with create)", async () => {
    // Seed a real recurring routine, then try to flip it to an event routine on a fabricated trigger.
    // Without the guard the update would persist + register a subscriber that never fires.
    setDeclaredEmits(orgId, "projects", new Set(["task:moved"]))
    try {
      const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
      const created = (await handleCreateRoutine(
        {
          name: "to-flip",
          description: "d",
          cron: "0 9 * * *",
          timezone: "UTC",
          prompt: "p",
          scopes: [],
          enabled: true,
        },
        ctx,
      )) as { routine?: { id: string } }
      const id = created.routine!.id
      const result = (await handleUpdateRoutine(
        { id, kind: "event", event: "firmware:release:created" },
        ctx,
      )) as { error?: { code?: string }; routine?: unknown }
      expect(result.error?.code).toBe("unknown_event_trigger")
      // The routine must NOT have been flipped to event in the DB.
      const [row] = await withPrivilegedDb(orgId, "b14-check", (tx) =>
        tx.select().from(routines).where(eq(routines.id, id)),
      )
      expect(row.kind).toBe("recurring")
      expect(row.event).toBeNull()
    } finally {
      deleteDeclaredEmits(orgId, "projects")
    }
  })

  it("followUp is saved by create_routine and turned off and on by update_routine", async () => {
    const { eq } = await import("drizzle-orm")
    const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
    const followUpOf = async (id: string) => {
      const [row] = await withPrivilegedDb(orgId, "r", (tx) =>
        tx.select({ followUp: routines.followUp }).from(routines).where(eq(routines.id, id)),
      )
      return row?.followUp
    }
    const created = (await handleCreateRoutine(
      {
        name: "follow-up-flag",
        description: "d",
        cron: "0 9 * * *",
        timezone: "UTC",
        prompt: "p",
        scopes: [],
        enabled: true,
        followUp: true,
      },
      ctx,
    )) as { routine?: { id: string } }
    const id = created.routine!.id
    expect(await followUpOf(id)).toBe(true)
    await handleUpdateRoutine({ id, followUp: false }, ctx)
    expect(await followUpOf(id)).toBe(false)
    await handleUpdateRoutine({ id, description: "d2" }, ctx)
    expect(await followUpOf(id)).toBe(false)
    await handleUpdateRoutine({ id, followUp: true }, ctx)
    expect(await followUpOf(id)).toBe(true)
    const plain = (await handleCreateRoutine(
      {
        name: "no-follow-up-flag",
        description: "d",
        cron: "0 9 * * *",
        timezone: "UTC",
        prompt: "p",
        scopes: [],
        enabled: true,
      },
      ctx,
    )) as { routine?: { id: string } }
    expect(await followUpOf(plain.routine!.id)).toBe(false)
  })

  it("B14: handleUpdateRoutine REJECTS a flip to kind:'event' with NO event trigger", async () => {
    const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
    const created = (await handleCreateRoutine(
      {
        name: "to-flip-noevent",
        description: "d",
        cron: "0 9 * * *",
        timezone: "UTC",
        prompt: "p",
        scopes: [],
        enabled: true,
      },
      ctx,
    )) as { routine?: { id: string } }
    const result = (await handleUpdateRoutine({ id: created.routine!.id, kind: "event" }, ctx)) as {
      error?: { code?: string }
    }
    expect(result.error?.code).toBe("invalid_event")
  })

  it("B14: handleUpdateRoutine ACCEPTS a flip to kind:'event' on a DECLARED trigger", async () => {
    setDeclaredEmits(orgId, "projects", new Set(["task:moved"]))
    try {
      const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
      const created = (await handleCreateRoutine(
        {
          name: "to-flip-ok",
          description: "d",
          cron: "0 9 * * *",
          timezone: "UTC",
          prompt: "p",
          scopes: [],
          enabled: true,
        },
        ctx,
      )) as { routine?: { id: string } }
      const result = (await handleUpdateRoutine(
        { id: created.routine!.id, kind: "event", event: "projects:task:moved" },
        ctx,
      )) as { error?: unknown; routine?: { kind?: string; event?: string } }
      expect(result.error).toBeUndefined()
      expect(result.routine?.kind).toBe("event")
      expect(result.routine?.event).toBe("projects:task:moved")
    } finally {
      deleteDeclaredEmits(orgId, "projects")
    }
  })

  it("B12c: handleUpdateRoutine returns scheduler_register_failed (not silent success) when (re)scheduling throws", async () => {
    const { spyOn } = await import("bun:test")
    const { Queue } = await import("bullmq")
    const upsertOk = spyOn(Queue.prototype, "upsertJobScheduler").mockResolvedValue({} as any)
    const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
    const created = (await handleCreateRoutine(
      {
        name: "sched-fail-update",
        description: "d",
        cron: "0 9 * * *",
        timezone: "UTC",
        prompt: "p",
        scopes: [],
        enabled: true,
      },
      ctx,
    )) as { routine?: { id: string } }
    upsertOk.mockRestore()
    // Now make the re-schedule (triggered by the cron change) blow up.
    const upsertFail = spyOn(Queue.prototype, "upsertJobScheduler").mockRejectedValue(
      new Error("redis down"),
    )
    try {
      const result = (await handleUpdateRoutine(
        { id: created.routine!.id, cron: "*/5 * * * *" },
        ctx,
      )) as { error?: { code?: string }; routine?: { id: string } }
      expect(result.error?.code).toBe("scheduler_register_failed")
      // The row WAS updated (the DB write succeeded before the scheduler call); it is returned too.
      expect(result.routine?.id).toBe(created.routine!.id)
    } finally {
      upsertFail.mockRestore()
    }
  })

  it("grantableScopes splits requested into granted (covered) vs omitted, honouring glob grants", async () => {
    const { grantableScopes } = await import("~/modules/agent/tools/skills-routines-tools")
    expect(grantableScopes(["tickets:read", "tickets:reply"], ["tickets:read"])).toEqual({
      granted: ["tickets:read"],
      omitted: ["tickets:reply"],
    })
    // a `tickets:*` glob covers any tickets child
    expect(grantableScopes(["tickets:read", "tickets:reply"], ["tickets:*"])).toEqual({
      granted: ["tickets:read", "tickets:reply"],
      omitted: [],
    })
    // wildcard holder grants everything
    expect(grantableScopes(["anything:at:all"], ["*"])).toEqual({
      granted: ["anything:at:all"],
      omitted: [],
    })
    // ...except an exact-only scope, which only its exact grant holds: a routine authored by a
    // person holding * never runs with it.
    expect(grantableScopes(["projects:margin:read", "anything:at:all"], ["*"])).toEqual({
      granted: ["anything:at:all"],
      omitted: ["projects:margin:read"],
    })
    expect(grantableScopes(["projects:margin:read"], ["*", "projects:margin:read"])).toEqual({
      granted: ["projects:margin:read"],
      omitted: [],
    })
  })

  it("grantableScopes (BL-150) normalises a 2-part abbreviation to the UNIQUE held 3-part scope", async () => {
    const { grantableScopes } = await import("~/modules/agent/tools/skills-routines-tools")
    // The agent abbreviates `projects:read`; the creator holds the canonical 3-part
    // `projects:projects:read` → grant the held scope (granted ⊆ effective, no escalation).
    expect(
      grantableScopes(
        ["projects:read", "tickets:read"],
        ["projects:projects:read", "tickets:tickets:read"],
      ),
    ).toEqual({ granted: ["projects:projects:read", "tickets:tickets:read"], omitted: [] })
    // AMBIGUOUS: two held scopes share app+action → don't guess, leave omitted.
    expect(
      grantableScopes(["tickets:read"], ["tickets:tickets:read", "tickets:comments:read"]),
    ).toEqual({ granted: [], omitted: ["tickets:read"] })
    // No held match at all → omitted (surfaced as a scope request).
    expect(grantableScopes(["billing:read"], ["projects:projects:read"])).toEqual({
      granted: [],
      omitted: ["billing:read"],
    })
  })

  it("handleCreateRoutine upserts a BullMQ scheduler (single source of truth)", async () => {
    // Lazy-loaded so we don't import bullmq at module load.
    const { spyOn } = await import("bun:test")
    const { Queue } = await import("bullmq")
    const upsert = spyOn(Queue.prototype, "upsertJobScheduler").mockResolvedValue({} as any)
    try {
      const ctx = {
        ...baseCtx(),
        scopes: ["*"],
        approverUserId: userId,
        actorType: "user" as const,
      }
      const result = (await (
        await import("~/modules/agent/tools/skills-routines-tools")
      ).handleCreateRoutine(
        {
          name: "scheduler-side-effect",
          description: "y",
          cron: "*/5 * * * *",
          timezone: "UTC",
          prompt: "p",
          scopes: [],
          enabled: true,
        },
        ctx,
      )) as { routine?: { id: string } }
      expect(result.routine?.id).toBeDefined()
      expect(upsert).toHaveBeenCalledTimes(1)
      expect(upsert.mock.calls[0][0]).toBe(`routine:${result.routine!.id}`)
    } finally {
      upsert.mockRestore()
    }
  })

  it("handleCreateRoutine registers NOTHING for a routine created switched off", async () => {
    // A routine created with `enabled: false` must leave no BullMQ scheduler and
    // no event subscription behind: the boot reconciler selects
    // `enabled = true AND status = 'active'`, so anything registered here is an
    // entry nothing would ever have created and nothing cleans up.
    const { spyOn } = await import("bun:test")
    const { Queue } = await import("bullmq")
    const upsert = spyOn(Queue.prototype, "upsertJobScheduler").mockResolvedValue({} as any)
    const subscriber = await import("~/infra/jobs/event-routine-subscriber")
    const subscribe = spyOn(subscriber, "registerEventRoutineSubscription").mockResolvedValue()
    try {
      const ctx = {
        ...baseCtx(),
        scopes: ["*"],
        approverUserId: userId,
        actorType: "user" as const,
      }
      const tools = await import("~/modules/agent/tools/skills-routines-tools")
      const created = (await tools.handleCreateRoutine(
        {
          name: "seeded-off-recurring",
          description: "y",
          cron: "*/5 * * * *",
          timezone: "UTC",
          prompt: "p",
          scopes: [],
          enabled: false,
        },
        ctx,
      )) as { routine?: { id: string; enabled: boolean } }
      expect(created.routine?.enabled).toBe(false)
      expect(upsert).not.toHaveBeenCalled()
      expect(subscribe).not.toHaveBeenCalled()
    } finally {
      upsert.mockRestore()
      subscribe.mockRestore()
    }
  })

  it("handleRunRoutineNow enqueues a routine-tick job (not a stub)", async () => {
    const { spyOn } = await import("bun:test")
    const { Queue } = await import("bullmq")
    // Pre-register the worker so enqueueAppJob's M-13 handler check passes.
    const { registerJobWorker } = await import("~/infra/jobs/jobs")
    registerJobWorker("kernel", "routine-tick", async () => {})
    const addSpy = spyOn(Queue.prototype, "addBulk").mockImplementation(
      // Every enqueue is one addBulk (infra/jobs/fairness.ts fairEnqueue).
      async (jobs) =>
        jobs.map((j, i) => ({
          id: j.opts?.jobId ?? `stub-${i}`,
          name: j.name,
          data: j.data,
        })) as never,
    )
    const upsert = spyOn(Queue.prototype, "upsertJobScheduler").mockResolvedValue({} as any)
    try {
      const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
      const created = (await (
        await import("~/modules/agent/tools/skills-routines-tools")
      ).handleCreateRoutine(
        {
          name: "to-run",
          description: "y",
          cron: "0 9 * * *",
          timezone: "UTC",
          prompt: "p",
          scopes: [],
          enabled: true,
        },
        ctx,
      )) as { routine?: { id: string } }
      const id = created.routine!.id
      addSpy.mockClear()
      const r = (await (
        await import("~/modules/agent/tools/skills-routines-tools")
      ).handleRunRoutineNow({ id }, ctx)) as {
        queued?: boolean
        routineId?: string
        requestUuid?: string
      }
      expect(r.queued).toBe(true)
      expect(r.routineId).toBe(id)
      expect(r.requestUuid).toBeDefined()
      expect(addSpy).toHaveBeenCalledTimes(1)
      const entry = addSpy.mock.calls[0][0][0]!
      expect(entry.name).toBe("routine-tick")
      expect((entry.data as any).routineId).toBe(id)
    } finally {
      addSpy.mockRestore()
      upsert.mockRestore()
    }
  })

  // Walk on demo (2026-10-09): "Run now" on a routine the SYSTEM paused for credits answered
  // 202 and the worker dropped the tick (status not active): nothing ran, nothing said why,
  // even after credits came back. Run now is the owner asking for a run: a system pause gets
  // another try (the tick re-checks and pauses again if the cause is still there); a pause the
  // user chose stays.
  it("handleRunRoutineNow gives a credits-paused routine another try; a user pause stays", async () => {
    const { spyOn } = await import("bun:test")
    const { Queue } = await import("bullmq")
    const { registerJobWorker } = await import("~/infra/jobs/jobs")
    registerJobWorker("kernel", "routine-tick", async () => {})
    const addSpy = spyOn(Queue.prototype, "addBulk").mockImplementation(
      // Every enqueue is one addBulk (infra/jobs/fairness.ts fairEnqueue).
      async (jobs) =>
        jobs.map((j, i) => ({
          id: j.opts?.jobId ?? `stub-${i}`,
          name: j.name,
          data: j.data,
        })) as never,
    )
    const upsert = spyOn(Queue.prototype, "upsertJobScheduler").mockResolvedValue({} as any)
    try {
      const mod = await import("~/modules/agent/tools/skills-routines-tools")
      const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
      const make = async (name: string) =>
        (
          (await mod.handleCreateRoutine(
            {
              name,
              description: "y",
              cron: "0 9 * * *",
              timezone: "UTC",
              prompt: "p",
              scopes: [],
              enabled: true,
            },
            ctx,
          )) as { routine?: { id: string } }
        ).routine!.id
      const sysPaused = await make("paused-credits")
      const userPaused = await make("paused-user")
      const setStatus = (id: string, status: string) =>
        withSystemDb("test-pause", (db) =>
          db
            .update(routines)
            .set({ status } as never)
            .where(eq(routines.id, id)),
        )
      const statusOf = async (id: string) =>
        (
          await withSystemDb("test-status", (db) =>
            db.select({ status: routines.status }).from(routines).where(eq(routines.id, id)),
          )
        )[0]?.status
      await setStatus(sysPaused, "paused_no_credits")
      await setStatus(userPaused, "paused_user")
      await mod.handleRunRoutineNow({ id: sysPaused }, ctx)
      await mod.handleRunRoutineNow({ id: userPaused }, ctx)
      expect(await statusOf(sysPaused)).toBe("active")
      expect(await statusOf(userPaused)).toBe("paused_user")
    } finally {
      addSpy.mockRestore()
      upsert.mockRestore()
    }
  })

  // TARGETED MANUAL REPLAY: an event routine run ad-hoc has no entity to react to and
  // no-ops (caught live: tessera-support-on-ticket run-now did nothing). event_data lets the
  // caller simulate the routine's OWN trigger event so the tick carries a real payload.
  it("handleRunRoutineNow forwards event_data as the tick's triggerEvent (event routines)", async () => {
    const { spyOn } = await import("bun:test")
    const { Queue } = await import("bullmq")
    const { registerJobWorker } = await import("~/infra/jobs/jobs")
    registerJobWorker("kernel", "routine-tick", async () => {})
    const addSpy = spyOn(Queue.prototype, "addBulk").mockImplementation(
      // Every enqueue is one addBulk (infra/jobs/fairness.ts fairEnqueue).
      async (jobs) =>
        jobs.map((j, i) => ({
          id: j.opts?.jobId ?? `stub-${i}`,
          name: j.name,
          data: j.data,
        })) as never,
    )
    const upsert = spyOn(Queue.prototype, "upsertJobScheduler").mockResolvedValue({} as any)
    try {
      const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
      const mod = await import("~/modules/agent/tools/skills-routines-tools")
      const created = (await mod.handleCreateRoutine(
        {
          name: "on-msg",
          description: "y",
          kind: "event",
          event: "tickets:message:create",
          prompt: "p",
          scopes: [],
          enabled: true,
        },
        ctx,
      )) as { routine?: { id: string } }
      const id = created.routine!.id
      addSpy.mockClear()
      const r = (await mod.handleRunRoutineNow(
        { id, event_data: { id: "msg-1", ticketId: "tkt-1", kind: "inbound" } },
        ctx,
      )) as { queued?: boolean; targeted?: boolean }
      expect(r.queued).toBe(true)
      expect(r.targeted).toBe(true)
      const payload = addSpy.mock.calls[0][0][0]!.data as any
      // The synthesized event is ALWAYS the routine's own declared event.
      expect(payload.triggerEvent).toMatchObject({
        app: "tickets",
        entity: "message",
        action: "create",
        entityId: "msg-1",
        data: { id: "msg-1", ticketId: "tkt-1", kind: "inbound" },
      })
    } finally {
      addSpy.mockRestore()
      upsert.mockRestore()
    }
  })

  it("handleRunRoutineNow rejects event_data on a non-event routine", async () => {
    const { spyOn } = await import("bun:test")
    const { Queue } = await import("bullmq")
    const { registerJobWorker } = await import("~/infra/jobs/jobs")
    registerJobWorker("kernel", "routine-tick", async () => {})
    const addSpy = spyOn(Queue.prototype, "addBulk").mockImplementation(
      // Every enqueue is one addBulk (infra/jobs/fairness.ts fairEnqueue).
      async (jobs) =>
        jobs.map((j, i) => ({
          id: j.opts?.jobId ?? `stub-${i}`,
          name: j.name,
          data: j.data,
        })) as never,
    )
    const upsert = spyOn(Queue.prototype, "upsertJobScheduler").mockResolvedValue({} as any)
    try {
      const ctx = { ...baseCtx(), scopes: ["*"], approverUserId: userId }
      const mod = await import("~/modules/agent/tools/skills-routines-tools")
      const created = (await mod.handleCreateRoutine(
        {
          name: "cron-r",
          description: "y",
          cron: "0 9 * * *",
          timezone: "UTC",
          prompt: "p",
          scopes: [],
          enabled: true,
        },
        ctx,
      )) as { routine?: { id: string } }
      addSpy.mockClear()
      const r = (await mod.handleRunRoutineNow(
        { id: created.routine!.id, event_data: { id: "x" } },
        ctx,
      )) as { error?: { code: string } }
      expect(r.error?.code).toBe("invalid_params")
      expect(addSpy).not.toHaveBeenCalled()
    } finally {
      addSpy.mockRestore()
      upsert.mockRestore()
    }
  })

  it("handleCreateRoutine inserts with createdByActorType reflecting ctx.actorType", async () => {
    const ctx = { ...baseCtx(), actorType: "agent" as const, approverUserId: userId, scopes: ["*"] }
    const result = (await (
      await import("~/modules/agent/tools/skills-routines-tools")
    ).handleCreateRoutine(
      {
        name: "morning",
        description: "y",
        cron: "0 8 * * 1-5",
        timezone: "UTC",
        prompt: "x",
        scopes: [],
        enabled: true,
      },
      ctx,
    )) as { routine?: { createdByActorType: string; ownerUserId: string } }
    expect(result.routine?.createdByActorType).toBe("agent")
    expect(result.routine?.ownerUserId).toBe(userId)
  })

  it("notify_user queues an agent_notification:create event targeting only the actor", async () => {
    const queued: any[] = []
    const ctx = {
      ...baseCtx(),
      actorType: "agent" as const,
      approverUserId: userId,
      scopes: ["*"],
      db: {
        queueEvent: async (e: any) => {
          queued.push(e)
        },
      } as any,
    }
    const { handleNotifyUser } = await import("~/modules/agent/tools/skills-routines-tools")
    const result = await handleNotifyUser({ summary: "Don't forget the dentist", urgency: 40 }, ctx)
    expect(result).toMatchObject({ delivered: true })
    expect(queued).toHaveLength(1)
    expect(queued[0].entity).toBe("agent_notification")
    expect(queued[0].action).toBe("create")
    expect(queued[0].data.targetUserIds).toEqual([userId])
    expect(queued[0].data.summary).toBe("Don't forget the dentist")
    expect(queued[0].data.urgency).toBe(40)
    expect(queued[0].actorType).toBe("agent")
  })

  it("notify_user defaults urgency when omitted and carries an explicit link", async () => {
    const queued: any[] = []
    const ctx = {
      ...baseCtx(),
      actorType: "agent" as const,
      approverUserId: userId,
      scopes: ["*"],
      db: {
        queueEvent: async (e: any) => {
          queued.push(e)
        },
      } as any,
    }
    const { handleNotifyUser } = await import("~/modules/agent/tools/skills-routines-tools")
    await handleNotifyUser(
      { summary: "Heads up", link: { tabType: "kernel:thread", entityId: "thread-xyz" } },
      ctx,
    )
    expect(queued[0].data.urgency).toBe(40)
    expect(queued[0].data.link).toEqual({ tabType: "kernel:thread", entityId: "thread-xyz" })
  })

  it("notify_user omits link when none is supplied", async () => {
    const queued: any[] = []
    const ctx = {
      ...baseCtx(),
      actorType: "agent" as const,
      approverUserId: userId,
      scopes: ["*"],
      db: {
        queueEvent: async (e: any) => {
          queued.push(e)
        },
      } as any,
    }
    const { handleNotifyUser } = await import("~/modules/agent/tools/skills-routines-tools")
    await handleNotifyUser({ summary: "No link" }, ctx)
    expect(queued[0].data.link).toBeUndefined()
  })

  // D14 for attention items: a notification written by a tainted turn carries the
  // turn's read scopes, so every off-app channel (push, desktop, email) drops its text.
  it("notify_user on a tainted turn stamps the turn's scopes; an untainted one stamps none", async () => {
    const { handleNotifyUser } = await import("~/modules/agent/tools/skills-routines-tools")
    for (const [taint, expected] of [
      [
        ["mail:read", "apv:deals:read", "mail:read"],
        ["apv:deals:read", "mail:read"],
      ],
      [[], undefined],
    ] as const) {
      const queued: any[] = []
      const ctx = {
        ...baseCtx(),
        actorType: "user" as const,
        approverUserId: userId,
        scopes: ["*"],
        turnTaintScopes: taint,
        db: {
          queueEvent: async (e: any) => {
            queued.push(e)
          },
        } as any,
      }
      await handleNotifyUser({ summary: "Deal 42" }, ctx as never)
      expect(queued[0].data.requiredScopes).toEqual(expected)
      expect(queued[0].data.summary).toBe("Deal 42")
    }
  })
})
