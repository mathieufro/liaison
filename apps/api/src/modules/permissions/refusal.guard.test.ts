// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * GUARD: every refusal says what blocks it and the way forward, through ONE helper (refusal.ts).
 * Owner rule D348, 2026-12-01: no tool-call refusal for a reason the person cannot understand.
 * It fails when:
 *  - a refusal leaving the server stops passing through `explainRefusal` (the tool exit in
 *    `executeTool`, the REST exit in `errorHandler`, the agent's rewrite in `tool-bridge`);
 *  - a taint, room or ownership refusal in the source is phrased without the helper;
 *  - `explainRefusal` lets any refusal out without a way forward.
 */
import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { taintRefusalDetails, toScopeTaintBlockedError } from "~/modules/agent/scopes/scope-taint"
import { missingAccessError, REQUEST_ACCESS_TOOL } from "~/modules/permissions/missing-access"
import {
  DEFAULT_WAY_FORWARD,
  explainedRefusal,
  explainRefusal,
  ownerOnlyText,
  WAY_FORWARD,
} from "~/modules/permissions/refusal"

const API_SRC = path.resolve(import.meta.dir, "../..")
const REPO = path.resolve(API_SRC, "../../..")
const HELPERS = new Set([
  path.join(API_SRC, "modules/permissions/refusal.ts"),
  path.join(API_SRC, "modules/permissions/missing-access.ts"),
])

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name))
      out.push(full)
  }
  return out
}

const files = [
  ...sourceFiles(API_SRC),
  ...readdirSync(path.join(REPO, "bundled-apps"))
    .map((app) => path.join(REPO, "bundled-apps", app, "src"))
    .filter((dir) => {
      try {
        return statSync(dir).isDirectory()
      } catch {
        return false
      }
    })
    .flatMap((dir) => sourceFiles(dir)),
]

describe("every refusal: what blocks it and the way forward", () => {
  it("a refusal with no words of its own leaves with the default way forward", () => {
    const out = explainRefusal({ message: "forbidden", status: 403 })
    expect(out.message).toBe(`forbidden ${WAY_FORWARD} ${DEFAULT_WAY_FORWARD}`)
    expect(out.details?.refusal).toEqual({ kind: "other", wayForward: DEFAULT_WAY_FORWARD })
  })

  it("missing access keeps its route and says it is access to ask for", () => {
    const out = explainRefusal(missingAccessError({ scopes: ["kernel:users:admin"] }))
    expect(out.message.split(REQUEST_ACCESS_TOOL)).toHaveLength(2)
    expect(out.message).not.toContain(WAY_FORWARD)
    expect(out.details?.missingScopes).toEqual(["kernel:users:admin"])
    expect(out.details?.refusal).toMatchObject({ kind: "access" })
  })

  it("a refusal that explains itself is kept as written and gains its details", () => {
    const owner = {
      message: ownerOnlyText({ refused: "deleting this table", owner: "its owner" }),
      status: 403,
    }
    const out = explainRefusal(owner)
    expect(out.message).toBe(owner.message)
    expect(out.message).toContain("Only its owner can do this: deleting this table.")
    expect(out.details?.refusal).toEqual({ kind: "other", wayForward: "ask its owner to do it." })
    const room = explainedRefusal({
      kind: "room",
      code: "E_ROOM_WITHHELD_RESOURCE",
      reason: "NOT READ: not everyone in this conversation may read it.",
      wayForward: "ask in a direct message",
    })
    expect(explainRefusal(room)).toEqual(room)
  })

  it("a REST answer keeps its words and carries the way forward in its details", () => {
    const out = explainRefusal({ message: "TURN_NONCE_MISMATCH", status: 403 }, { say: false })
    expect(out.message).toBe("TURN_NONCE_MISMATCH")
    expect(out.details?.refusal).toEqual({ kind: "other", wayForward: DEFAULT_WAY_FORWARD })
  })

  it("is said once, and leaves alone what is no refusal", () => {
    const twice = explainRefusal(explainRefusal({ message: "no", status: 403 }))
    expect(twice.message.split(WAY_FORWARD)).toHaveLength(2)
    const invalid = { message: "bad input", status: 422, code: "invalid" }
    expect(explainRefusal(invalid)).toEqual(invalid)
    const thrown = { message: "boom" }
    expect(explainRefusal(thrown)).toEqual(thrown)
  })

  it("a taint refusal the person asking cannot share names their missing access and its route", () => {
    const refused = toScopeTaintBlockedError("kernel.messages", ["finance:ledger:read"], "poster", {
      missingScopes: ["finance:ledger:read"],
      lacking: 1,
    })
    expect(refused.message).toContain(REQUEST_ACCESS_TOOL)
    expect(refused.message).toContain(WAY_FORWARD)
    expect(refused.details?.missingScopes).toEqual(["finance:ledger:read"])
    // One the person holds, that another member lacks: no access to request, they act themselves.
    const member = taintRefusalDetails(["finance:ledger:read"], "member", {
      missingScopes: ["finance:ledger:read"],
      lacking: 1,
    })
    expect(member.missingScopes).toBeUndefined()
    expect((member.refusal as { wayForward: string }).wayForward).toContain(
      "holds this access, so they can perform the action themselves",
    )
  })

  it("leaves the server through explainRefusal at every exit", () => {
    const read = (rel: string) => readFileSync(path.join(API_SRC, rel), "utf8")
    const executeTool = read("modules/apps/execute-tool.ts")
    const exit = executeTool.slice(executeTool.indexOf("export async function executeTool<"))
    expect(exit).toContain("envelope.error = explainRefusal(envelope.error)")
    expect(read("middleware/error-handler.ts").match(/explainRefusal\(/g)?.length).toBe(2)
    expect(read("modules/agent/tools/tool-bridge.ts")).toContain("explainRefusal(")
  })

  it("no taint, room or ownership refusal is phrased without the helper", () => {
    const rules: Array<[string, RegExp]> = [
      // A taint refusal object carries its details (taintRefusalDetails) or a helper's message.
      [
        "taint refusal in its own words",
        /code: "E_SCOPE_TAINT_BLOCKED",\n(?![\s\S]{0,300}(?:details|_MESSAGE\(|refusalText\(|taintRefusal))/,
      ],
      ["room refusal outside explainedRefusal", /code: "E_ROOM_WITHHELD_RESOURCE",\n\s+message:/],
      [
        "ownership refusal in its own words",
        /["'`](?:this [a-z ]+ is not yours(?: to \w+)?|only its owner \w+|Only the owner can|Not the owner of)[^"'`]*["'`]/,
      ],
    ]
    const offenders: string[] = []
    for (const file of files) {
      if (HELPERS.has(file)) continue
      const text = readFileSync(file, "utf8")
      for (const [why, re] of rules) {
        if (re.test(text)) offenders.push(`${path.relative(REPO, file)}: ${why}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
