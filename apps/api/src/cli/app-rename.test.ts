// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import {
  type AppRenameCliDeps,
  parseAppRenameArgs,
  ROLLBACK_NOTE,
  runAppRenameCli,
} from "~/cli/app-rename"
import type { RenameOutcome, RenameRunOptions } from "~/modules/apps/app-rename"
import type { DiscoveryReport, Hit } from "~/modules/apps/app-rename-discover"

const RENAMES = [
  { from: "rename-alpha", to: "rename-beta", webhookAlias: false, toolAliasDays: 30 },
]

function report(hits: Hit[]): DiscoveryReport {
  return {
    hits,
    unclassified: hits.filter((h) => h.class === null),
    collisions: [],
    durationMs: 12,
  }
}
const CLEAN = report([
  {
    location: "kernel.skills.required_scopes",
    class: { kind: "array", element: "exact" },
    count: 2,
    samples: ["rename-alpha:items:read"],
  },
  {
    location: "kernel.messages.content",
    class: { kind: "keep", why: "free-text" },
    count: 3,
    samples: ["<20, abcdef12>"],
  },
  {
    location: "env:LIAISON_FRAMED_APPS",
    class: { kind: "env-list" },
    count: 1,
    samples: ["rename-alpha"],
  },
  {
    location: "store:instance/apps/rename-alpha/",
    class: { kind: "keep", why: "orphan" },
    count: 4,
    samples: [],
  },
])
const BLOCKED = report([
  { location: "kernel.tmp.extra", class: null, count: 1, samples: ["rename-alpha:x"] },
])

function harness(outcome: RenameOutcome, workers: Record<string, number> = {}) {
  const lines: string[] = []
  const calls = { lease: 0, run: [] as RenameRunOptions[], reverseSince: [] as Date[] }
  const deps: AppRenameCliDeps = {
    renames: RENAMES,
    lease: async (fn) => {
      calls.lease++
      return fn()
    },
    workerCounts: async (queues) => Object.fromEntries(queues.map((q) => [q, workers[q] ?? 0])),
    kernelQueues: () => ["kernel-default"],
    describe: async () => ({ tools: ["ping"] }),
    run: async (opts) => {
      calls.run.push(opts)
      return outcome
    },
    reverseSince: async (since) => {
      calls.reverseSince.push(since)
      return { reversed: [], failed: [] }
    },
    print: (l) => lines.push(l),
  }
  return { deps, lines, calls }
}

const dryRun = (r: DiscoveryReport): RenameOutcome => ({
  action: "dry-run",
  report: r,
  stats: {
    locations: { "kernel.skills.required_scopes": 2 },
    indexes: [],
    catalog: {},
    discoveryMs: 12,
  },
})

describe("parseAppRenameArgs", () => {
  it("parses a run and --reverse-since", () => {
    expect(parseAppRenameArgs(["--dry-run", "--no-samples", "rename-alpha"])).toEqual({
      cmd: "run",
      from: "rename-alpha",
      dryRun: true,
      reverse: false,
      offline: false,
      samples: false,
    })
    expect(parseAppRenameArgs(["--reverse-since", "2026-12-16T10:00:00Z", "--offline"])).toEqual({
      cmd: "reverse-since",
      since: new Date("2026-12-16T10:00:00Z"),
      offline: true,
    })
    expect(typeof parseAppRenameArgs(["--reverse-since", "yesterday-ish"])).toBe("string")
    expect(typeof parseAppRenameArgs([])).toBe("string")
  })
})

describe("runAppRenameCli", () => {
  it("dry run: exit 0 without an unclassified place, with counts, free text, env and store lines", async () => {
    const h = harness(dryRun(CLEAN))
    const code = await runAppRenameCli(
      {
        cmd: "run",
        from: "rename-alpha",
        dryRun: true,
        reverse: false,
        offline: false,
        samples: true,
      },
      h.deps,
    )
    expect(code).toBe(0)
    expect(h.calls.run[0]?.dryRun).toBe(true)
    expect(h.calls.run[0]?.tools).toEqual(["ping"])
    expect(h.lines).toContain("would rewrite: kernel.skills.required_scopes\t2")
    expect(h.lines).toContain("free text naming 'rename-alpha' (not rewritten): 3 in 1 place(s)")
    expect(h.lines.some((l) => l.startsWith("env LIAISON_FRAMED_APPS names the old id"))).toBe(true)
    expect(
      h.lines.some((l) => l.startsWith("stored packages left under instance/apps/rename-alpha/")),
    ).toBe(true)
    expect(h.lines.some((l) => l.startsWith("workers (advisory"))).toBe(true)
    expect(h.lines.some((l) => l.includes("rename-alpha:items:read"))).toBe(true)
  })

  it("dry run: exit 2 with an unclassified place", async () => {
    const h = harness(dryRun(BLOCKED))
    const code = await runAppRenameCli(
      {
        cmd: "run",
        from: "rename-alpha",
        dryRun: true,
        reverse: false,
        offline: false,
        samples: true,
      },
      h.deps,
    )
    expect(code).toBe(2)
    expect(h.lines.some((l) => l.includes("UNCLASSIFIED"))).toBe(true)
  })

  it("--no-samples prints no sample column", async () => {
    const h = harness(dryRun(CLEAN))
    await runAppRenameCli(
      {
        cmd: "run",
        from: "rename-alpha",
        dryRun: true,
        reverse: false,
        offline: false,
        samples: false,
      },
      h.deps,
    )
    const row = h.lines.find((l) => l.includes("kernel.skills.required_scopes\t"))
    expect(row?.split("\t").length).toBe(3)
    expect(h.lines.some((l) => l.includes("rename-alpha:items:read"))).toBe(false)
  })

  it("reverse without --offline refuses and runs nothing", async () => {
    const h = harness({ action: "renamed" })
    const code = await runAppRenameCli(
      {
        cmd: "run",
        from: "rename-alpha",
        dryRun: false,
        reverse: true,
        offline: false,
        samples: true,
      },
      h.deps,
    )
    expect(code).toBe(1)
    expect(h.calls.run).toEqual([])
  })

  it("--offline with a running worker refuses", async () => {
    const h = harness({ action: "renamed" }, { "app-rename-beta": 1 })
    const code = await runAppRenameCli(
      {
        cmd: "run",
        from: "rename-alpha",
        dryRun: false,
        reverse: true,
        offline: true,
        samples: true,
      },
      h.deps,
    )
    expect(code).toBe(1)
    expect(h.calls.run).toEqual([])
  })

  it("reverse --offline runs under the lease and prints the rollback note", async () => {
    const h = harness({ action: "renamed" })
    const code = await runAppRenameCli(
      {
        cmd: "run",
        from: "rename-alpha",
        dryRun: false,
        reverse: true,
        offline: true,
        samples: true,
      },
      h.deps,
    )
    expect(code).toBe(0)
    expect(h.calls.lease).toBe(1)
    expect(h.calls.run[0]?.direction).toBe("reverse")
    expect(h.lines).toContain(ROLLBACK_NOTE)
  })

  it("--reverse-since: needs --offline; nothing matched is exit 0", async () => {
    const h = harness({ action: "nothing" })
    const since = new Date("2026-12-16T10:00:00Z")
    expect(await runAppRenameCli({ cmd: "reverse-since", since, offline: false }, h.deps)).toBe(1)
    expect(h.calls.reverseSince).toEqual([])
    expect(await runAppRenameCli({ cmd: "reverse-since", since, offline: true }, h.deps)).toBe(0)
    expect(h.calls.lease).toBe(1)
    expect(h.calls.reverseSince).toEqual([since])
    expect(h.lines).toContain("reverse-since: nothing to reverse")
  })

  it("--reverse-since: exit 1 when a reverse failed", async () => {
    const h = harness({ action: "nothing" })
    h.deps.reverseSince = async () => ({
      reversed: [],
      failed: [{ pair: "rename-alpha -> rename-beta", reason: "refused: both_schemas" }],
    })
    const code = await runAppRenameCli(
      { cmd: "reverse-since", since: new Date(), offline: true },
      h.deps,
    )
    expect(code).toBe(1)
  })

  it("an id the registry does not rename is an error", async () => {
    const h = harness({ action: "nothing" })
    const code = await runAppRenameCli(
      {
        cmd: "run",
        from: "rename-gamma",
        dryRun: true,
        reverse: false,
        offline: false,
        samples: true,
      },
      h.deps,
    )
    expect(code).toBe(1)
  })
})
