// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Supply-chain guard for the public repo's CI: every third-party action is
// pinned by full commit SHA, every workflow declares a top-level
// `permissions:` block, the workflows that publish an image keep tests and
// `bun install` out of the jobs that hold write/id-token permissions, no
// workflow pipes a remote script into a shell, and every job runs on a
// GitHub-hosted runner. The local composite actions are held to the same pins.
import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "..")
const WORKFLOW_DIR = join(ROOT, ".github/workflows")
const ACTIONS_DIR = join(ROOT, ".github/actions")
const files = readdirSync(WORKFLOW_DIR).filter((f) => f.endsWith(".yml"))
const compositeActions = readdirSync(ACTIONS_DIR).map((d) => join(ACTIONS_DIR, d, "action.yml"))
/** The workflows that publish an image: each signs in one job, with nothing checked out. */
const PUBLISHING = ["release.yml", "nightly.yml"]

type Job = {
  "runs-on"?: string
  uses?: string
  permissions?: Record<string, string>
  steps?: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }>
}
type Workflow = {
  on?: Record<string, unknown>
  permissions?: Record<string, string>
  jobs: Record<string, Job>
}

const load = (f: string): Workflow =>
  Bun.YAML.parse(readFileSync(join(WORKFLOW_DIR, f), "utf8")) as Workflow

/**
 * The actions this repository's settings let a workflow use, besides GitHub's
 * own (`actions/*`, `github/*`) and local ones (`./…`). A copy of Settings >
 * Actions > General > "Allow select actions" (`gh api
 * repos/liaison-sh/liaison/actions/permissions/selected-actions`: github_owned_allowed
 * true, verified_allowed false, patterns_allowed below, read 2026-11-29). An
 * action outside it fails the whole run at startup with no job reporting, so
 * this test fails it in `static` instead. Widening it is an owner settings
 * change first, then this list.
 */
const ALLOWED_ACTION_PATTERNS = [
  "oven-sh/setup-bun@*",
  "docker/setup-buildx-action@*",
  "docker/login-action@*",
  "docker/build-push-action@*",
  "softprops/action-gh-release@*",
  "sigstore/cosign-installer@*",
  "contributor-assistant/github-action@*",
]

/** Whether the repository's action policy lets a workflow use `uses`. */
function actionAllowed(uses: string): boolean {
  if (uses.startsWith("./")) return true
  if (/^(actions|github)\//.test(uses)) return true
  return ALLOWED_ACTION_PATTERNS.some((p) => {
    const [name, ref] = p.split("@") as [string, string]
    const [usedName, usedRef = ""] = uses.split("@")
    return usedName === name && (ref === "*" || ref === usedRef)
  })
}

describe("workflow hardening", () => {
  it("finds the workflows", () => {
    expect(files).toContain("release.yml")
    expect(files).toContain("nightly.yml")
    expect(compositeActions.map((p) => p.split("/").at(-2))).toContain("build-image")
  })

  for (const path of compositeActions) {
    const name = path.split("/").at(-2)
    const raw = readFileSync(path, "utf8")
    const action = Bun.YAML.parse(raw) as {
      runs: { steps: Array<{ uses?: string; run?: string }> }
    }

    it(`${name}: every action is pinned by full commit SHA, with the tag as a comment`, () => {
      const uses = action.runs.steps.flatMap((s) => (s.uses ? [s.uses] : []))
      expect(uses.filter((u) => !/@[0-9a-f]{40}$/.test(u))).toEqual([])
      for (const line of raw.split("\n")) {
        if (/^\s*(-\s+)?uses:\s*\S+@[0-9a-f]{40}/.test(line)) expect(line).toMatch(/#\s*v?\S+/)
      }
    })

    it(`${name}: uses only actions the repository's action policy allows`, () => {
      const uses = action.runs.steps.flatMap((s) => (s.uses ? [s.uses] : []))
      expect(uses.filter((u) => !actionAllowed(u))).toEqual([])
    })

    it(`${name}: runs no tests and no bun install`, () => {
      const runs = action.runs.steps.flatMap((s) => (s.run ? [s.run] : []))
      expect(
        runs.filter((r) => /bun (install|run test|run check|run typecheck)|bun test/.test(r)),
      ).toEqual([])
    })
  }

  for (const f of files) {
    const raw = readFileSync(join(WORKFLOW_DIR, f), "utf8")
    const wf = load(f)

    it(`${f}: every action is pinned by full commit SHA`, () => {
      const unpinned: string[] = []
      for (const job of Object.values(wf.jobs)) {
        for (const step of job.steps ?? []) {
          if (!step.uses || step.uses.startsWith("./")) continue
          if (!/@[0-9a-f]{40}$/.test(step.uses)) unpinned.push(step.uses)
        }
      }
      expect(unpinned).toEqual([])
    })

    it(`${f}: uses only actions the repository's action policy allows`, () => {
      const uses = Object.values(wf.jobs).flatMap((job) => [
        ...(job.uses ? [job.uses] : []),
        ...(job.steps ?? []).flatMap((s) => (s.uses ? [s.uses] : [])),
      ])
      expect(uses.filter((u) => !actionAllowed(u))).toEqual([])
    })

    it(`${f}: pinned actions carry the tag as a comment`, () => {
      for (const line of raw.split("\n")) {
        if (/^\s*(-\s+)?uses:\s*\S+@[0-9a-f]{40}/.test(line)) expect(line).toMatch(/#\s*v?\S+/)
      }
    })

    it(`${f}: declares a top-level permissions block`, () => {
      expect(wf.permissions).toBeDefined()
    })

    it(`${f}: never pipes a remote script into a shell`, () => {
      expect(raw).not.toMatch(/curl[^\n|]*\|\s*(sudo\s+)?(ba)?sh/)
      expect(raw).not.toMatch(/wget[^\n|]*\|\s*(sudo\s+)?(ba)?sh/)
    })

    it(`${f}: every job runs on a GitHub-hosted runner`, () => {
      for (const [name, job] of Object.entries(wf.jobs)) {
        if (job.uses) continue
        // Hosted Linux, or a hosted macOS image (the native iOS job): never self-hosted.
        expect(`${name}: ${job["runs-on"]}`).toMatch(/: (ubuntu|macos)-[\w.-]+$/)
      }
    })
  }

  for (const f of PUBLISHING) {
    it(`${f} defaults to read-only permissions`, () => {
      expect(load(f).permissions).toEqual({ contents: "read" })
    })

    it(`${f}: no job with write or id-token runs tests or bun install`, () => {
      const wf = load(f)
      const offenders: string[] = []
      for (const [name, job] of Object.entries(wf.jobs)) {
        const perms = job.permissions ?? {}
        const privileged =
          perms["id-token"] === "write" ||
          perms.contents === "write" ||
          perms.packages === "write" ||
          perms["pull-requests"] === "write"
        if (!privileged) continue
        for (const step of job.steps ?? []) {
          if (
            step.run &&
            /bun (install|run test|run check|run typecheck)|bun test/.test(step.run)
          ) {
            offenders.push(`${name}: ${step.run.split("\n")[0]}`)
          }
        }
      }
      expect(offenders).toEqual([])
    })

    it(`${f}: only the publish job holds id-token, and it checks out and installs nothing`, () => {
      const wf = load(f)
      const holders = Object.entries(wf.jobs)
        .filter(([, j]) => j.permissions?.["id-token"] === "write")
        .map(([n]) => n)
      expect(holders).toEqual(["publish"])
      const uses = (wf.jobs.publish?.steps ?? []).flatMap((s) => (s.uses ? [s.uses] : []))
      expect(uses.filter((u) => u.startsWith("./") || u.startsWith("actions/checkout@"))).toEqual(
        [],
      )
      expect(uses.filter((u) => u.startsWith("oven-sh/setup-bun@"))).toEqual([])
    })

    it(`${f}: builds natively through the shared action, on amd64 and arm64 runners`, () => {
      const wf = load(f)
      for (const [job, runner] of [
        ["build-amd64", "ubuntu-latest"],
        ["build-arm64", "ubuntu-24.04-arm"],
      ] as const) {
        expect(wf.jobs[job]?.["runs-on"]).toBe(runner)
        const uses = (wf.jobs[job]?.steps ?? []).flatMap((s) => (s.uses ? [s.uses] : []))
        expect(uses).toContain("./.github/actions/build-image")
      }
    })
  }

  describe("nightly.yml", () => {
    const raw = readFileSync(join(WORKFLOW_DIR, "nightly.yml"), "utf8")
    const wf = load("nightly.yml")
    const allRuns = Object.values(wf.jobs)
      .flatMap((j) => j.steps ?? [])
      .flatMap((s) => (s.run ? [s.run] : []))
      .join("\n")

    it("runs on a daily schedule and by hand", () => {
      expect(Object.keys(wf.on ?? {}).sort()).toEqual(["schedule", "workflow_dispatch"])
      expect(raw).toMatch(/cron: "\d+ \d+ \* \* \*"/)
    })

    it("publishes only from main of this repository", () => {
      expect(raw).toContain(
        "if: github.repository == 'liaison-sh/liaison' && github.ref == 'refs/heads/main'",
      )
    })

    it("builds only a commit whose ci run on main is green", () => {
      expect(allRuns).toContain(
        "actions/workflows/ci.yml/runs?branch=main&event=push&status=success",
      )
    })

    it("never touches the release tags, and never marks a release as latest", () => {
      expect(raw).not.toMatch(/\$\{IMAGE\}:(latest|stable)|\$IMAGE:(latest|stable)/)
      expect(raw).not.toMatch(/liaison:(latest|stable)/)
      expect(allRuns).toContain("--prerelease")
      expect(allRuns).toContain("--latest=false")
    })

    it("signs before the rolling tag moves, and publishes the pre-release last", () => {
      const steps = (wf.jobs.publish?.steps ?? []).flatMap((s) => (s.run ? [s.run] : []))
      const at = (needle: string) => steps.findIndex((r) => r.includes(needle))
      expect(at("cosign sign --yes")).toBeGreaterThan(-1)
      expect(at(`"\${IMAGE}:nightly"`)).toBeGreaterThan(at("cosign sign --yes"))
      expect(at("gh release create")).toBeGreaterThan(at(`"\${IMAGE}:nightly"`))
    })

    it("keeps 14 nightlies, and prunes with a job that cannot sign or push", () => {
      expect((wf.jobs.prune as unknown as { env: Record<string, string> }).env.KEEP).toBe("14")
      expect(wf.jobs.prune?.permissions).toEqual({ contents: "write" })
    })

    it("the image reports nightly-YYYYMMDD-<shortsha>", () => {
      expect(allRuns).toContain('tag="nightly-$day"')
      expect(allRuns).toContain(`version="$tag-\${sha:0:7}"`)
      expect(raw).toContain(`version: \${{ needs.resolve.outputs.version }}`)
    })
  })

  it("the compose pin both publishing workflows rewrite is in the compose file", () => {
    const compose = readFileSync(join(ROOT, "deploy/docker-compose.yml"), "utf8")
    expect(compose).toContain(`\${LIAISON_IMAGE:-ghcr.io/liaison-sh/liaison:v0.1.0}`)
    expect(compose).toContain(`\${LIAISON_RELEASE_CHANNEL:-release}`)
    for (const f of PUBLISHING) {
      expect(readFileSync(join(WORKFLOW_DIR, f), "utf8")).toContain("s#liaison:v0.1.0}#liaison:")
    }
    expect(readFileSync(join(WORKFLOW_DIR, "nightly.yml"), "utf8")).toContain(
      "s#LIAISON_RELEASE_CHANNEL:-release}#LIAISON_RELEASE_CHANNEL:-nightly}#",
    )
  })

  it("the compose default image is the registry path both publishing workflows push to", () => {
    // The publishing workflows rewrite only the tag of this default, so its registry path must be
    // the one they push to, or a published compose points at an image that does not exist.
    const compose = readFileSync(join(ROOT, "deploy/docker-compose.yml"), "utf8")
    const fallback = compose.match(/\$\{LIAISON_IMAGE:-([^:}]+):v0\.1\.0\}/)?.[1]
    expect(fallback).toBeDefined()
    for (const f of PUBLISHING) {
      const image = readFileSync(join(WORKFLOW_DIR, f), "utf8").match(/^\s+IMAGE: (\S+)$/m)?.[1]
      expect(image).toBe(fallback)
    }
  })

  it("both publishing workflows ship .env.example, which upload-artifact would drop as hidden", () => {
    for (const f of PUBLISHING) {
      const raw = readFileSync(join(WORKFLOW_DIR, f), "utf8")
      expect(raw).toContain("include-hidden-files: true")
      expect(raw).toContain("deploy/.env.example")
    }
  })

  it("operator-drills.yml: installs act from a pinned, checksum-verified release", () => {
    const raw = readFileSync(join(WORKFLOW_DIR, "operator-drills.yml"), "utf8")
    expect(raw).toContain("sha256sum -c")
    expect(raw).toMatch(/ACT_SHA256="[0-9a-f]{64}"/)
    expect(raw).not.toContain("install.sh")
  })
})

describe("ignore files", () => {
  const read = (p: string) => readFileSync(join(ROOT, p), "utf8").split("\n")

  it(".gitignore ignores .chaos directories at any depth", () => {
    const lines = read(".gitignore")
    expect(lines).toContain(".chaos/")
    expect(lines).toContain("**/.chaos/")
  })

  it(".dockerignore excludes nested env files but keeps .env.example", () => {
    const lines = read(".dockerignore")
    expect(lines).toContain("**/.env")
    expect(lines).toContain("**/.env.*")
    expect(lines).toContain("!**/.env.example")
    expect(lines).toContain("**/.chaos")
    expect(lines).toContain("dump.rdb")
  })
})

// The merge queue merges only when every required check reports on the merge
// group: `checks` (ci.yml), `codeql` and `gitleaks` (codeql.yml). A required
// check missing from a merge_group run stalls the whole queue.
describe("merge queue", () => {
  type QueueJob = Job & { needs?: string[]; if?: string; name?: string }
  const ci = load("ci.yml") as Workflow & { jobs: Record<string, QueueJob> }
  const codeql = load("codeql.yml") as Workflow & { jobs: Record<string, QueueJob> }

  it("ci.yml and codeql.yml run on merge groups", () => {
    for (const wf of [ci, codeql]) {
      expect(wf.on?.merge_group).toEqual({ types: ["checks_requested"] })
    }
  })

  it("the required jobs keep their names and no job-level skip on a merge group", () => {
    expect(ci.jobs.checks?.name).toBeUndefined()
    expect(codeql.jobs.gitleaks?.name).toBeUndefined()
    expect(codeql.jobs.gitleaks?.if).toBeUndefined()
    expect(codeql.jobs.codeql?.if).toBe(
      "github.event.repository.private == false && github.event_name != 'pull_request'",
    )
  })

  // The merge queue is the one gate: a pull request runs `checks` and the secret
  // scan only; every other job is skipped there, never on a merge group.
  it("a pull request skips every ci.yml job but `checks`; a merge group skips none of them by event", () => {
    for (const job of ["scope", "static"]) {
      expect(ci.jobs[job]?.if, job).toBe("github.event_name != 'pull_request'")
    }
    for (const [name, job] of Object.entries(ci.jobs)) {
      expect(job.if ?? "", name).not.toContain("merge_group")
      if (name !== "checks" && name !== "scope" && name !== "static")
        expect(job.needs ?? [], name).toContain("scope")
    }
  })

  it("ci.yml's `checks` waits for every other job and runs whatever they did", () => {
    const others = Object.keys(ci.jobs).filter((j) => j !== "checks")
    expect([...(ci.jobs.checks?.needs ?? [])].sort()).toEqual(others.sort())
    expect(ci.jobs.checks?.if).toBe("always()")
  })

  // Fail fast: each test job has a `stop-<job>` that cancels the run when it
  // fails, holds `actions: write` and runs no repository code (no checkout, no
  // bun), and `checks` still runs after the cancel and reports the failure.
  it("every test job's failure cancels the rest of its run", () => {
    const watched = ["static", "unit", "web-unit", "integration", "native-jvm", "native-ios"]
    for (const name of watched) {
      const stop = ci.jobs[`stop-${name}`]
      expect(stop?.needs, name).toEqual(["scope", name])
      expect(stop?.if, name).toBe("failure()")
      expect(stop?.permissions, name).toEqual({ actions: "write" })
      expect(
        stop?.steps?.map((s) => s.run),
        name,
      ).toEqual(['gh run cancel "$RUN_ID" -R "$REPO"'])
      expect(
        stop?.steps?.some((s) => s.uses),
        name,
      ).toBe(false)
    }
    const stops = Object.keys(ci.jobs).filter((j) => j.startsWith("stop-"))
    expect(stops.sort()).toEqual(watched.map((w) => `stop-${w}`).sort())
    for (const name of ["unit", "web-unit"]) {
      const job = ci.jobs[name] as QueueJob & { strategy?: { "fail-fast"?: boolean } }
      expect(job.strategy?.["fail-fast"], name).toBe(true)
    }
    // Only the stop jobs may cancel: no other job holds actions: write.
    for (const [name, job] of Object.entries(ci.jobs))
      if (!name.startsWith("stop-")) expect(job.permissions?.actions, name).toBeUndefined()
  })

  it("concurrency cancels only superseded pull request runs, never a merge group", () => {
    for (const f of ["ci.yml", "codeql.yml"]) {
      const c = (load(f) as Workflow & { concurrency?: Record<string, string> }).concurrency
      // Per ref: each merge group has its own, so groups never cancel each other.
      expect(c?.group).toContain("github.ref }}")
      expect(c?.["cancel-in-progress"]).toContain("github.event_name == 'pull_request' }}")
    }
  })
})

// Builder A of the signed web shells (scripts/shell-signing/): it builds with no
// secret and no write permission, and the one job that may write to a release
// builds and installs nothing.
describe("shell-build.yml", () => {
  const raw = readFileSync(join(WORKFLOW_DIR, "shell-build.yml"), "utf8")
  const wf = load("shell-build.yml")

  it("reads no secret", () => {
    expect(raw).not.toMatch(/secrets\./)
  })

  it("the build job reads only, and the write job runs no bun", () => {
    expect(wf.jobs.build?.permissions).toEqual({ contents: "read" })
    expect(wf.jobs.resolve?.permissions).toEqual({ contents: "read" })
    expect(wf.jobs.attach?.permissions).toEqual({ contents: "write" })
    for (const step of wf.jobs.attach?.steps ?? []) {
      expect(step.run ?? "").not.toMatch(/\bbun\b/)
      if (step.uses) expect(step.uses).toMatch(/^actions\/download-artifact@/)
    }
  })

  it("builds both modes from a source archive with the image's own build script", () => {
    const run = (wf.jobs.build?.steps ?? []).map((s) => s.run ?? "").join("\n")
    expect(run).toContain("git -C checkout archive")
    expect(run).toContain("bun install --frozen-lockfile --ignore-scripts")
    expect(run).toContain("bash scripts/shell-signing/build-web.sh")
    expect(run).not.toMatch(/bun run build/)
    expect(run).toContain("scripts/shell-signing/build-manifest.ts")
  })

  // A signed shell is served only when the server's own build has the signed
  // build id, so the image and the builders must build the same bytes: one
  // script, one bun.
  it("builds on the image's bun, through the image's script", () => {
    const pinned = readFileSync(join(ROOT, ".bun-version"), "utf8").trim()
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/)
    const dockerfile = readFileSync(join(ROOT, "apps/api/Dockerfile"), "utf8")
    const bases = [...dockerfile.matchAll(/^FROM oven\/bun:([^@\s]+)/gm)].map((m) => m[1])
    expect(bases.length).toBeGreaterThan(0)
    for (const tag of bases) expect(tag).toBe(pinned)
    expect(dockerfile).toMatch(/^RUN bash scripts\/shell-signing\/build-web\.sh$/m)
    expect(dockerfile).not.toMatch(/bun run build/)
    const setup = (wf.jobs.build?.steps ?? []).find((s) => s.uses?.startsWith("oven-sh/setup-bun@"))
    expect(setup?.with).toEqual({ "bun-version-file": "checkout/.bun-version" })
    const web = JSON.parse(readFileSync(join(ROOT, "apps/web/package.json"), "utf8")) as {
      scripts: Record<string, string>
    }
    for (const name of ["build", "build:native"]) {
      expect(web.scripts[name]).toMatch(/^bun --bun vite build\b/)
    }
    // Tailwind's automatic source detection reads .gitignore, which the Docker
    // context leaves out: the web CSS names its sources instead.
    const theme = readFileSync(join(ROOT, "apps/web/src/styles/theme.css"), "utf8")
    expect(theme).toContain('@import "tailwindcss" source(none);')
  })
})

describe("the repository's action policy", () => {
  it("allows GitHub's own, local and listed actions, and nothing else", () => {
    expect(actionAllowed("actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830")).toBe(true)
    expect(actionAllowed("github/codeql-action/init@abc")).toBe(true)
    expect(actionAllowed("./.github/actions/apt-install")).toBe(true)
    expect(actionAllowed("oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6")).toBe(true)
    // The one that broke PR #583 at startup.
    expect(
      actionAllowed("gradle/actions/setup-gradle@0723195856401067f7a2779048b490ace7a47d7c"),
    ).toBe(false)
    expect(actionAllowed("oven-sh/setup-node@abc")).toBe(false)
  })
})

describe("ci.yml native jobs", () => {
  const ci = load("ci.yml")
  const steps = (job: string) => ci.jobs[job]?.steps ?? []

  for (const job of ["native-jvm", "native-ios"]) {
    it(`${job}: verifies the Gradle wrapper jar before any Gradle run, against the pinned sha256`, () => {
      const all = steps(job)
      const verify = all.findIndex((s) => s.run?.includes("gradle-wrapper.jar.sha256"))
      const firstGradle = all.findIndex((s) => /gradlew|xcodebuild test/.test(s.run ?? ""))
      expect(verify).toBeGreaterThan(-1)
      expect(firstGradle).toBeGreaterThan(verify)
      expect(all[verify]?.run).toContain("shasum -a 256 -c")
    })
  }

  it("the pinned wrapper sha256 is the committed jar's", () => {
    const [pinned, file] = readFileSync(
      join(ROOT, "apps/native/gradle/wrapper/gradle-wrapper.jar.sha256"),
      "utf8",
    )
      .trim()
      .split(/\s+/)
    expect(file).toBe("apps/native/gradle/wrapper/gradle-wrapper.jar")
    const jar = readFileSync(join(ROOT, "apps/native/gradle/wrapper/gradle-wrapper.jar"))
    expect(new Bun.CryptoHasher("sha256").update(jar).digest("hex")).toBe(pinned as string)
  })

  it("native-ios selects exactly the catalog's Xcode, never the newest on the image", () => {
    const select = steps("native-ios").find((s) => s.run?.includes("xcode-select"))
    expect(select?.run).toContain("libs.versions.toml")
    // The shell variable, not a JS placeholder.
    expect(select?.run).toContain(`/Applications/Xcode_${"$"}{pin}.app`)
    expect(select?.run).not.toMatch(/sort -V|tail -n 1/)
  })

  it("native-ios picks its simulator with the shared picker and boots it before the tests", () => {
    const all = steps("native-ios")
    const pick = all.findIndex((s) => s.run?.includes("scripts/lib/ios-simulator.ts"))
    const boot = all.findIndex((s) => s.run?.includes("simctl bootstatus"))
    const test = all.findIndex((s) => s.run?.includes("xcodebuild test"))
    expect(pick).toBeGreaterThan(-1)
    expect(boot).toBeGreaterThan(pick)
    expect(test).toBeGreaterThan(boot)
  })
})
