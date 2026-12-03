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
 * `--fresh` (before `--exec`) runs it on a NEW simulator of the picked model
 * and runtime, created for this run and shut down and deleted by its UDID
 * when the command ends, on SIGINT/SIGTERM/SIGHUP too: a run that shares no
 * simulator with another session's build (a landing's iOS check, which may run
 * beside a dev build: machine-slots.ts iosOverflowEligible). Fresh simulators
 * are named `liaison-fresh-<pid>`; one whose process is gone (a run killed
 * outright) is deleted by the next `--fresh` run. It never touches another one.
 * `--exec` holds the machine's device lock while its command runs (machine-slots.ts: one running
 * simulator or emulator at a time; inherited from a parent that holds it, the picked simulator counts
 * as this run's own). Not on CI: a hosted runner is a machine of its own.
 * Node builtins only: CI runs it without an install.
 */

import { acquireDeviceLock } from "./machine-slots"

export interface SimulatorChoice {
  udid: string
  name: string
  /** The runtime's version, `26.3`. */
  runtime: string
  /** simctl's runtime identifier, `com.apple.CoreSimulator.SimRuntime.iOS-26-3`. */
  runtimeId: string
  /** simctl's device type identifier, when simctl lists it. */
  deviceType?: string
}

interface SimctlDevice {
  udid: string
  name: string
  isAvailable?: boolean
  deviceTypeIdentifier?: string
  state?: string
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
      return v && compare(v.slice(0, 2), limit) <= 0 ? [{ v, key, devices }] : []
    })
    .sort((a, b) => compare(b.v, a.v))
  for (const { v, key, devices } of runtimes) {
    const iphone = devices
      .filter((d) => d.isAvailable !== false && d.name.startsWith("iPhone"))
      .sort((a, b) => a.name.localeCompare(b.name))[0]
    if (iphone)
      return {
        udid: iphone.udid,
        name: iphone.name,
        runtime: v.join("."),
        runtimeId: key,
        ...(iphone.deviceTypeIdentifier ? { deviceType: iphone.deviceTypeIdentifier } : {}),
      }
  }
  return null
}

/** The prefix of a `--fresh` simulator's name; the owner's pid follows it. */
export const FRESH_PREFIX = "liaison-fresh-"

/**
 * The fresh simulators a dead run left behind (its pid no longer alive), from simctl's JSON: a run
 * killed outright (SIGKILL) could not delete its own. Never another live run's, never a dev one.
 */
export function staleFreshSimulators(
  simctlJson: string,
  isAlive: (pid: number) => boolean,
): string[] {
  const parsed = JSON.parse(simctlJson) as { devices?: Record<string, SimctlDevice[]> }
  return Object.values(parsed.devices ?? {})
    .flat()
    .flatMap((d) => {
      const m = new RegExp(`^${FRESH_PREFIX}(\\d+)$`).exec(d.name)
      return m && !isAlive(Number(m[1])) ? [d.udid] : []
    })
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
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

/** Shuts down and deletes one simulator by UDID; never fails the run (it may never have booted). */
export function deleteSimulator(udid: string): void {
  Bun.spawnSync(["xcrun", "simctl", "shutdown", udid], { stdout: "ignore", stderr: "ignore" })
  const r = Bun.spawnSync(["xcrun", "simctl", "delete", udid], { stdout: "ignore", stderr: "pipe" })
  if (r.exitCode !== 0)
    console.error(`ios-simulator: could not delete ${udid}: ${r.stderr.toString().trim()}`)
}

/**
 * Creates this run's own simulator (`liaison-fresh-<pid>`) of the picked model and runtime, after
 * deleting the fresh simulators dead runs left. Returns its UDID.
 */
export function createFreshSimulator(pid: number = process.pid): string {
  const json = run(["xcrun", "simctl", "list", "devices", "--json"])
  for (const udid of staleFreshSimulators(json, pidAlive)) {
    console.error(`ios-simulator: deleting ${udid}, a fresh simulator a dead run left`)
    deleteSimulator(udid)
  }
  const xcode = xcodeVersion(run(["xcodebuild", "-version"]))
  if (!xcode)
    throw new Error("ios-simulator: cannot read the Xcode version from xcodebuild -version")
  const choice = pickIosSimulator(
    run(["xcrun", "simctl", "list", "devices", "available", "--json"]),
    xcode,
  )
  if (!choice?.deviceType)
    throw new Error(
      `ios-simulator: no iPhone model on an iOS runtime Xcode ${xcode.join(".")} can run to create a fresh simulator from`,
    )
  const udid = run([
    "xcrun",
    "simctl",
    "create",
    `${FRESH_PREFIX}${pid}`,
    choice.deviceType,
    choice.runtimeId,
  ]).trim()
  console.error(
    `ios-simulator: fresh ${choice.name} (iOS ${choice.runtime}) ${udid}, deleted when the run ends`,
  )
  return udid
}

/** Runs `cmd` on a fresh simulator, deleted when it ends (exit or signal). Resolves to the exit code. */
async function runFresh(cmd: string[]): Promise<number> {
  const udid = createFreshSimulator()
  const child = Bun.spawn(
    cmd.map((a) => a.replaceAll("{udid}", udid)),
    { stdio: ["inherit", "inherit", "inherit"] },
  )
  const got: { signal: NodeJS.Signals | null } = { signal: null }
  const forward = (sig: NodeJS.Signals) => () => {
    got.signal = sig
    child.kill(sig)
  }
  const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((sig) => {
    const h = forward(sig)
    process.on(sig, h)
    return [sig, h] as const
  })
  try {
    const code = await child.exited
    const sig = got.signal
    return sig ? 128 + (sig === "SIGINT" ? 2 : sig === "SIGHUP" ? 1 : 15) : code
  } finally {
    for (const [sig, h] of handlers) process.off(sig, h)
    deleteSimulator(udid)
  }
}

/** Holds the device lock for this process (released on exit). `udid`: the simulator it reuses. */
async function holdDevice(cmd: string[], udid?: string): Promise<void> {
  if (process.env.CI) return
  await acquireDeviceLock({
    cmd: `ios-simulator.ts --exec ${cmd.join(" ")}`,
    ...(udid ? { reuses: [udid] } : {}),
  })
}

/** The command after `--exec`, with every `{udid}` replaced. */
export function withUdid(argv: string[], udid: string): string[] {
  const at = argv.indexOf("--exec")
  return at === -1 ? [] : argv.slice(at + 1).map((a) => a.replaceAll("{udid}", udid))
}

if (import.meta.main && process.argv.slice(2, process.argv.indexOf("--exec")).includes("--fresh")) {
  const cmd = withUdid(process.argv.slice(2), "{udid}")
  if (cmd.length === 0) {
    console.error("ios-simulator: --fresh needs --exec <cmd…>")
    process.exit(2)
  }
  try {
    await holdDevice(cmd)
    process.exit(await runFresh(cmd))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
} else if (import.meta.main) {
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
    try {
      await holdDevice(cmd, udid)
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err))
      process.exit(1)
    }
    const child = Bun.spawnSync(cmd, { stdio: ["inherit", "inherit", "inherit"] })
    process.exit(child.exitCode ?? 1)
  }
}
