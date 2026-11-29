#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Picks the iPhone simulator the native iOS tests run on, the same way on a
 * laptop (`scripts/test-run.ts native-ios`) and in CI (ci.yml `native-ios`):
 * an available iPhone on the newest iOS runtime the selected Xcode can run
 * (a runtime newer than Xcode is listed by simctl but refused by xcodebuild),
 * read from simctl's JSON rather than a device name that changes with each
 * Xcode. `LIAISON_IOS_SIM_UDID` overrides the choice.
 *
 * CLI: `bun scripts/lib/ios-simulator.ts` prints the UDID, or fails with the
 * list of simulators it saw; `bun scripts/lib/ios-simulator.ts --exec <cmd…>`
 * runs the command with `{udid}` replaced (scripts/test-run.ts native-ios).
 * Node builtins only: CI runs it without an install.
 */

export interface SimulatorChoice {
  udid: string
  name: string
  /** The runtime's version, `26.3`. */
  runtime: string
}

interface SimctlDevice {
  udid: string
  name: string
  isAvailable?: boolean
}

/** `[26, 3]` from `com.apple.CoreSimulator.SimRuntime.iOS-26-3`, null for another OS. */
function runtimeVersion(key: string): number[] | null {
  const m = /SimRuntime\.iOS-([0-9-]+)$/.exec(key)
  return m ? (m[1] as string).split("-").map(Number) : null
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** `[26, 3]` from `xcodebuild -version` output (`Xcode 26.3\nBuild version …`). */
export function xcodeVersion(output: string): number[] | null {
  const m = /Xcode\s+(\d+(?:\.\d+)*)/.exec(output)
  return m ? (m[1] as string).split(".").map(Number) : null
}

/**
 * The simulator to test on, from `xcrun simctl list devices available --json`:
 * an available iPhone on the newest iOS runtime whose major.minor is not newer
 * than Xcode's. Null when there is none.
 */
export function pickIosSimulator(simctlJson: string, xcode: number[]): SimulatorChoice | null {
  const parsed = JSON.parse(simctlJson) as { devices?: Record<string, SimctlDevice[]> }
  const limit = xcode.slice(0, 2)
  const runtimes = Object.entries(parsed.devices ?? {})
    .flatMap(([key, devices]) => {
      const v = runtimeVersion(key)
      return v && compare(v.slice(0, 2), limit) <= 0 ? [{ v, devices }] : []
    })
    .sort((a, b) => compare(b.v, a.v))
  for (const { v, devices } of runtimes) {
    const iphone = devices
      .filter((d) => d.isAvailable !== false && d.name.startsWith("iPhone"))
      .sort((a, b) => a.name.localeCompare(b.name))[0]
    if (iphone) return { udid: iphone.udid, name: iphone.name, runtime: v.join(".") }
  }
  return null
}

function run(cmd: string[]): string {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} failed: ${r.stderr.toString().trim()}`)
  }
  return r.stdout.toString()
}

/** The UDID to test on: `LIAISON_IOS_SIM_UDID`, else the pick from simctl. Throws when none. */
export function resolveIosSimulatorUdid(
  env: Record<string, string | undefined> = process.env,
): string {
  const override = env.LIAISON_IOS_SIM_UDID?.trim()
  if (override) return override
  const xcode = xcodeVersion(run(["xcodebuild", "-version"]))
  if (!xcode)
    throw new Error("ios-simulator: cannot read the Xcode version from xcodebuild -version")
  const json = run(["xcrun", "simctl", "list", "devices", "available", "--json"])
  const choice = pickIosSimulator(json, xcode)
  if (!choice) {
    throw new Error(
      `ios-simulator: no available iPhone simulator on an iOS runtime Xcode ${xcode.join(".")} can run:\n${run(["xcrun", "simctl", "list", "devices", "available"])}`,
    )
  }
  console.error(`ios-simulator: ${choice.name} (iOS ${choice.runtime}) ${choice.udid}`)
  return choice.udid
}

/** The command after `--exec`, with every `{udid}` replaced. */
export function withUdid(argv: string[], udid: string): string[] {
  const at = argv.indexOf("--exec")
  return at === -1 ? [] : argv.slice(at + 1).map((a) => a.replaceAll("{udid}", udid))
}

if (import.meta.main) {
  let udid: string
  try {
    udid = resolveIosSimulatorUdid()
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  const cmd = withUdid(process.argv.slice(2), udid)
  if (cmd.length === 0) console.log(udid)
  else {
    const child = Bun.spawnSync(cmd, { stdio: ["inherit", "inherit", "inherit"] })
    process.exit(child.exitCode ?? 1)
  }
}
