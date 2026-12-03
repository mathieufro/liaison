// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A seeded desk can call every tool on its own allowlist.
//
// A role agent's tools are its allowlist cut by its scope ceiling: a tool on
// the list whose scope the ceiling lacks is refused at call time. The roster
// still advertises the desk for that work (its purpose names it), so a person's
// agent hands the question over and the desk answers that it has no access,
// although the person asking held the scope all along. The allowlist and the
// ceiling are two lists written apart; this keeps them in step, in every world,
// by reading each tool's declared scopes from its app manifest.
import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { scopesMissingFromCeiling } from "~/modules/agent/directory/ceiling-guard"
import { resolveRequiredScopes } from "~/modules/agent/scopes/required-scopes"
import { demoScopesForRole } from "~/seed/tiers/demo/role-scopes"
import { demoWorldPack, seedableDemoWorlds } from "~/seed/worlds"

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..", "..")

type ManifestTools = Record<string, { requiredScopes?: string[] }>

const manifestTools = new Map<string, ManifestTools | null>()

/** An app's tools as its manifest declares them: a core app's or a bundled app's. */
function toolsOf(app: string): ManifestTools | null {
  if (!manifestTools.has(app)) {
    const file = [
      join(REPO_ROOT, "apps", "api", "src", "apps", app, "app.manifest.json"),
      join(REPO_ROOT, "bundled-apps", app, "app.manifest.json"),
    ].find((path) => existsSync(path))
    manifestTools.set(
      app,
      file
        ? ((JSON.parse(readFileSync(file, "utf8")) as { tools?: ManifestTools }).tools ?? {})
        : null,
    )
  }
  return manifestTools.get(app) ?? null
}

/** Each allowlisted tool the desk cannot call, with what stops it. */
function unreachableTools(toolAllowlist: readonly string[], ceiling: readonly string[]): string[] {
  const out: string[] = []
  for (const entry of toolAllowlist) {
    const [app = "", tool = ""] = entry.split(":")
    const tools = toolsOf(app)
    if (!tools) {
      out.push(`${entry}: no app manifest for '${app}'`)
      continue
    }
    const def = tools[tool]
    if (!def) {
      out.push(`${entry}: '${app}' declares no such tool`)
      continue
    }
    const missing = scopesMissingFromCeiling(resolveRequiredScopes(def), ceiling)
    if (missing.length > 0) out.push(`${entry}: ceiling lacks ${missing.join(", ")}`)
  }
  return out
}

describe("seeded role agents can call every tool on their allowlist", () => {
  for (const world of seedableDemoWorlds()) {
    for (const agent of demoWorldPack(world).roleAgents) {
      it(`${world} ${agent.handle}: every allowlisted tool is inside its ${agent.scopeRole} ceiling`, () => {
        expect(agent.toolAllowlist.length).toBeGreaterThan(0)
        expect(unreachableTools(agent.toolAllowlist, demoScopesForRole(agent.scopeRole))).toEqual(
          [],
        )
      })
    }
  }

  it("names a tool the ceiling cannot reach, so a gap never passes silently", () => {
    expect(unreachableTools(["projects:capacity_get"], ["projects:projects:read"])).toEqual([
      "projects:capacity_get: ceiling lacks projects:capacity:read",
    ])
    expect(unreachableTools(["projects:no_such_tool"], ["*"])).toEqual([
      "projects:no_such_tool: 'projects' declares no such tool",
    ])
  })
})
