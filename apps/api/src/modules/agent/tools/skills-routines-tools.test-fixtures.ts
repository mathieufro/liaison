// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Helpers shared by skills-routines-tools.test.ts and skills-routines-tools-authoring.test.ts.

import crypto from "node:crypto"
import { z } from "zod"
import { withSystemDb } from "~/db/privileged"
import { withRlsContext } from "~/db/rls"
import { users } from "~/db/schema/kernel"
import { buildAppInstructionBlock, coveringGuideKeys } from "~/modules/agent/context/context"
import { registerKernelAgentTools } from "~/modules/agent/tools/kernel-tools"
import { agentInstructionsRegistry, toolRegistry } from "~/modules/apps/app-registries"
import { type AppContext, createAppContext } from "~/modules/apps/context"
import { createTestOrg } from "~/tests/helpers/org"

/**
 * The authoring surface the model reads once a kernel tool is loaded: its description, every
 * argument-level `.describe()` in its JSON schema, and the kernel guide that names the tool (the
 * create_routine and update_routine rules live in `prompts/kernel/routines.md`, delivered with the
 * first of them a conversation loads). The rule pins below assert against this whole surface, so
 * a rule that leaves an argument still has to reach the model through the guide.
 */
export async function toolGuidance(orgId: string, name: string): Promise<string> {
  await registerKernelAgentTools(orgId)
  const tool = toolRegistry.get([orgId, "kernel", name])
  if (!tool) return ""
  let schemaDescriptions = ""
  try {
    const schema = z.toJSONSchema(tool.params as z.ZodType, { io: "input" }) as {
      properties?: Record<string, { description?: string }>
    }
    schemaDescriptions = Object.values(schema.properties ?? {})
      .map((prop) => prop.description ?? "")
      .join("\n")
  } catch {
    schemaDescriptions = ""
  }
  const guides = coveringGuideKeys(orgId, [`kernel__${name}`]).map((key) => {
    const guide = agentInstructionsRegistry.get([orgId, key])
    return guide === undefined ? "" : buildAppInstructionBlock(key, guide)
  })
  return [tool.description ?? "", schemaDescriptions, ...guides].join("\n")
}

export async function setupOrgAndUser(): Promise<{ orgId: string; userId: string }> {
  const org = await createTestOrg()
  const userId = await withSystemDb("srt-test-user", async (db) => {
    const [u] = await db
      .insert(users)
      .values({
        orgId: org.id,
        email: `srt-${crypto.randomUUID()}@t.co`,
        passwordHash: "x",
        name: "Skill Tester",
        status: "active",
      })
      .returning({ id: users.id })
    return u.id
  })
  return { orgId: org.id, userId }
}

// BL-209 handler tests: build a type-valid api AppContext. handleCreateRoutine/
// handleUpdateRoutine open their OWN withPrivilegedDb and never read ctx.db, so the
// (already-closed) RlsClient from a throwaway withRlsContext supplies the unused db field.
export async function routineCtx(
  orgId: string,
  userId: string,
  scopes: string[],
): Promise<AppContext & { scopes: string[] }> {
  return withRlsContext(
    { actorType: "user", userId, orgId, scopes, dimensionGrants: {} },
    async (tx) => ({
      ...createAppContext("kernel", userId, orgId, tx, "user", userId),
      scopes,
    }),
  )
}
