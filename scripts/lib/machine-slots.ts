// SPDX-License-Identifier: FSL-1.1-ALv2
// The machine-wide heavy-job semaphore: LIAISON_TEST_SLOTS slots (default 2)
// shared by every test run, typecheck, docs check, Playwright run and app build
// on one machine, whichever checkout, session or CI runner starts it.
//
// History: test runs alone took a slot. Typechecks, builds and CI jobs ran
// beside them unrationed, and several sessions plus a CI runner on one machine
// drove its load far past its core count until it had to be restarted. So:
//
//   - one semaphore for every heavy job, not only test runs;
//   - FIFO: waiters are served in arrival order (a ticket file each), so a run
//     that started waiting first is not overtaken by one polling at a luckier
//     moment;
//   - a load gate at ACQUIRE only: a new job waits while the 1-minute load
//     average is at or above LIAISON_SLOT_MAX_LOAD (default 1.5x the cores on
//     macOS). A job that holds its slot is never paused or revoked, whatever
//     the load does after;
//   - anti-starvation: the load on a shared machine is mostly NOT this
//     semaphore's jobs (other projects' compilers, a VM, indexing), so a gate
//     at the core count kept free slots idle while eight waiters aged past
//     20 minutes. A waiter at the head of the queue that has waited
//     LIAISON_SLOT_STARVE_SEC (default 600) takes a FREE slot over the load
//     gate. Memory still holds it: the load cannot kill a run, memory can;
//   - two lanes: the heavy lane (LIAISON_TEST_SLOTS, default 2: suites, full
//     typechecks, builds, Playwright) and a light lane (LIAISON_LIGHT_SLOTS,
//     default 2: tsgo, Biome and other jobs of a minute or less), each with its
//     own slots and its own FIFO queue, so a 40-second tsgo check never waits
//     behind two hour-long suites. The light lane has the memory gate but no
//     load gate;
//   - a memory gate, also at ACQUIRE only: a new job waits while available
//     memory is below LIAISON_SLOT_MIN_FREE_MB or swap in use is above
//     LIAISON_SLOT_MAX_SWAP_MB. The load average does not see memory: a CI
//     step was SIGKILLed (exit 137) under memory pressure on a 16 GB Mac
//     whose load was fine;
//   - each record carries its pid AND that process's start time, so a pid the
//     system reused after the holder died (or after a reboot) reads as free;
//   - a slot leased to an ANCESTOR process covers its descendants: a CI job
//     whose runner leased a slot for the whole job runs its steps inside it;
//   - two named exclusive locks for native builds: "native" (iOS: xcodebuild, a simulator) and
//     "native-jvm" (Gradle, an emulator; see Lane), previously one lock for (xcodebuild, Gradle,
//     an iOS simulator, an Android emulator): one at a time machine-wide, since
//     two of them exhaust a 16 GB machine's memory on their own. A native lock IS its job's
//     capacity: a heavy or light slot asked for by its holder (or a process below it) is covered
//     by the lock and takes no slot, so two native builds never leave the test queue without a
//     slot (2026-12-02: an iOS test run and a Gradle run held both heavy slots and every landing
//     starved). Native locks keep the load and memory gates the slot used to give them, and
//     LIAISON_MACHINE_JOBS (the machine's total job budget, sized by the caller) is shared: the
//     heavy lane gets LIAISON_MACHINE_JOBS minus the native lanes in use (held, or waited for),
//     never less than one slot, and a native job starts only while heavy holders plus the other
//     native lock stay under LIAISON_MACHINE_JOBS. Same FIFO tickets, same stale-holder recovery;
//   - landing priority: a waiter whose environment says LIAISON_SLOT_PRIORITY=land (the landing
//     tool's checks) is served ahead of the other waiters of its lane, FIFO among themselves,
//     and takes a free slot over the load gate (a check of minutes; memory still holds it: the
//     load on this machine is mostly other sessions' builds, and a landing stopped by its
//     watchdog after waiting on it was the defect).
//     A landing's JVM check (Gradle, no device) also takes the JVM build lock as an OVERFLOW holder
//     beside ONE running non-land holder, with LIAISON_NATIVE_JVM_MIN_FREE_MB available (read, never
//     assumed): priority only reorders waiters, and a dev Gradle run or emulator gate holding the one
//     JVM lock for half an hour stopped a 5-minute landing check at its watchdog (2026-12-02). Gradle
//     runs --no-daemon in separate project trees and its user-home caches are lock-safe, so two can
//     share the lane; an emulator cannot, and two landing checks never overflow together.
//     A landing's iOS check overflows the iOS build lock the same way (one beside ONE non-land
//     holder, with LIAISON_NATIVE_IOS_MIN_FREE_MB available), but only an ISOLATED one: xcodebuild
//     with its own -derivedDataPath on a simulator it creates and deletes (ios-simulator.ts --fresh),
//     or `swift test` with its own --scratch-path (iosOverflowEligible). A dev iOS build shares the
//     default DerivedData and the booted simulators, so it never overflows, and a landing's iOS
//     check waited 8-10 min behind one (2026-12-02, #773, #788).
//     The machine reservation below still comes first. Nobody running is ever touched.
//   - the DEVICE rule: at most one running device (an iOS simulator or an Android emulator) on the
//     machine, whoever holds it. A booted simulator's tree measured 4-7.6 GB and an emulator 3-4 GB,
//     and both grow after admission, which the memory gate only sees at the start: on 2026-12-03 a
//     simulator (iOS lock) and an emulator (JVM lock, admitted beside iOS with enough free memory)
//     ran together with other sessions' work and the 16 GB Mac froze and rebooted. Decided: one
//     device, no budget for two (no conservative measurement proves two fit beside builds and
//     sessions on 16 GB). A device job holds the "device" lock beside its native lock, taken AFTER
//     the native lock (one lock order: native, then device, never the reverse; acquireSlot refuses
//     the reverse). A job declares it (acquireNativeLock {device: true}, acquireDeviceLock,
//     `ops/slot.ts --device`), and a command that is one anyway is classified as one
//     (deviceJobOf: xcodebuild test, ios-simulator.ts --exec, simctl boot, the emulator, adb,
//     connected Android tests, a parity gate's device step); ios-simulator.ts --exec takes it by
//     itself. An UNDECLARED device counts too: the device lock admits only while no simulator
//     (launchd_sim) or emulator (qemu-system) runs, except the ones the job names as its own
//     (reuses: a UDID in the command or LIAISON_IOS_SIM_UDID, an emulator's -avd), so a forgotten
//     flag, a walk on a booted simulator or a simulator left booted holds every other device job.
//     The device lock has the memory gate, no load gate, no reservation hold, no overflow: a
//     landing's iOS or JVM overflow that is a device job waits for the device like anyone.
//
// This file uses node builtins only: scripts/slots.ts and this file can be
// copied out of a checkout (a CI runner's job hook does) and still run.
//
//   - a machine reservation (reserveMachine, the scheduled window): one run that must have the machine
//     to itself (a nightly full suite) reserves it. While a reservation is active, no NEW heavy or
//     native job is admitted except the reserving run's own (its descendants, or a job carrying its id
//     in LIAISON_RESERVATION), and those take free slots ahead of the FIFO. Running jobs are never
//     touched; the light lane is not held; the time a job waits on a reservation does not count
//     toward TEST_LOCK_WAIT_SEC. A scheduled window (reservation-schedule.json: a daily start time, a
//     cap, the date it was last released) holds the machine before the run starts, so the jobs
//     running at the start drain before it.
//
// Files, all in slotDir() (TEST_SLOT_DIR, default <tmpdir>/liaison-test-slots):
//   reservation.json          the live machine reservation (its holder pid), see reserveMachine
//   reservation-schedule.json the daily reservation window, see machineReservation
//   slot-<i>.lock             a held heavy slot, i in [0, slots)
//   ticket-<ms>-<pid>.wait    a heavy waiter, in arrival order
//   light-<i>.lock            a held light slot
//   light-ticket-<ms>-<pid>.wait  a light waiter
//   native-0.lock             the held native build lock
//   native-ticket-<ms>-<pid>.wait  a native lock waiter
//   native-jvm-<i>.lock / native-jvm-ticket-<ms>-<pid>.wait  the JVM build lock, its waiters
//   device-0.lock             the held device lock (one running simulator or emulator)
//   device-ticket-<ms>-<pid>.wait  a device lock waiter
// The old exclusive lock (<tmpdir>/liaison-test.lock) is read, never written:
// a live holder there counts as one occupied slot.

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export interface LockRecord {
  pid: number
  startedAt: string
  cmd: string
  ns?: string
  /** The holder process's start time, as ProcessProbe.startTime reported it. */
  procStart?: string
  cwd?: string
  /** A waiter the active machine reservation lets through (its id): see reserveMachine. */
  reservation?: string
  /** "land": a landing's check, served ahead of the other waiters (LIAISON_SLOT_PRIORITY). */
  priority?: "land"
}

/** How the semaphore sees processes. Injected in tests. */
export interface ProcessProbe {
  isAlive(pid: number): boolean
  /** An opaque start-time stamp for a running pid, or null when unknown. */
  startTime(pid: number): string | null
  /** The pids above this process, parent first. */
  ancestors(): number[]
}

export interface AcquireOptions {
  /** Identifies the holder in the lock file, the status and the waiting log lines. */
  cmd: string
  /** Which lane to queue in; "heavy" when omitted. */
  lane?: Lane
  /** The run namespace, recorded so a waiter can say who holds it. */
  ns?: string
  env?: NodeJS.ProcessEnv
  pollMs?: number
  logEveryMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  log?: (message: string) => void
  /** Liveness only. Kept for callers that predate `probe`; `probe` wins. */
  isAlive?: (pid: number) => boolean
  probe?: Partial<ProcessProbe>
  /** The 1-minute load average. */
  loadAvg?: () => number
  /** CPU idle share (0..100) since the previous call; undefined until a first interval exists. */
  cpuIdle?: () => number | undefined
  /** Available memory and swap in use, or null when unreadable. Called once per poll. */
  memory?: () => MemorySample | null
  platform?: NodeJS.Platform
  /** The pid the slot is held for (a lease names another process). */
  pid?: number
  /** false: no exit/signal handlers (tests, and leases held for another pid). */
  installExitHandlers?: boolean
  /** The device lock: the simulators and emulators running, or null when unreadable (readDevices). */
  devices?: () => DeviceProcess[] | null
  /** The device lock: running devices this job reuses (simulator UDIDs, emulator AVD names). */
  reuses?: readonly string[]
}

export interface TestLock {
  /** Absolute path of the slot file, or null when bypassed or inherited. */
  path: string | null
  /** The slot index held, or -1 when bypassed. */
  slot: number
  slots: number
  /** True when TEST_LOCK_SKIP made this a no-op handle. */
  bypassed: boolean
  /** True when an ancestor process holds the slot this process runs in. */
  inherited: boolean
  release(): void
}

export const DEFAULT_POLL_MS = 2_000
export const DEFAULT_LOG_EVERY_MS = 60_000
export const DEFAULT_WAIT_SEC = 3600
export const DEFAULT_SLOTS = 2
export const DEFAULT_LIGHT_SLOTS = 2
/** Memory one light job is budgeted: a whole-project tsgo typecheck peaks near 7.5 GB. */
export const LIGHT_JOB_MB = 8192
/** The macOS load gate, per core. */
export const DARWIN_LOAD_PER_CORE = 1.5
/** A head-of-queue waiter older than this takes a free slot over the load gate. */
export const DEFAULT_STARVE_SEC = 600

/**
 * heavy: test suites and files, full typechecks, builds, Playwright.
 * light: tsgo, Biome and other jobs of about a minute that need no database.
 * native: the exclusive native build lock (one holder), taken beside a slot.
 */
/**
 * "native": the iOS build lock (xcodebuild, simulators); "native-jvm": the Android/JVM build lock (Gradle,
 * emulators). They share no build output, so one of each may run at once; a JVM build starts beside a
 * running iOS one only with NATIVE_JVM_MIN_FREE_MB free (two native builds alone can fill 16 GB).
 */
export type Lane = "heavy" | "light" | "native" | "native-jvm" | "device"
const isNativeLane = (lane: Lane): boolean => lane === "native" || lane === "native-jvm"
/** An exclusive lock (not a slot): the native build locks and the device lock. */
const isLockLane = (lane: Lane): boolean => isNativeLane(lane) || lane === "device"
/** Free memory a JVM native build needs to start (LIAISON_NATIVE_JVM_MIN_FREE_MB, default 6144). */
export function nativeJvmMinFreeMb(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.LIAISON_NATIVE_JVM_MIN_FREE_MB)
  return Number.isFinite(n) && n >= 0 ? n : 6144
}
/**
 * Free memory a landing's iOS check needs to start beside a running iOS build
 * (LIAISON_NATIVE_IOS_MIN_FREE_MB, default 6144). Measured 2026-12-02 on a 16 GB Mac, summing the
 * physical footprint of an iOS build-and-test tree (xcodebuild, its build service and compilers, the
 * Gradle Kotlin-core phase, one booted simulator's ~270 processes): 4-6 GB sustained, 7.6 GB for
 * moments (the Kotlin compile); the sum overcounts the simulator's shared memory. The kernel pressure
 * gate still applies. Read, never assumed: unreadable memory holds the overflow.
 */
export function nativeIosMinFreeMb(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.LIAISON_NATIVE_IOS_MIN_FREE_MB)
  return env.LIAISON_NATIVE_IOS_MIN_FREE_MB && Number.isFinite(n) && n >= 0 ? n : 6144
}
/**
 * The machine's total job budget shared by the heavy lane and the native locks
 * (LIAISON_MACHINE_JOBS, set by the caller from the cores and RAM); null when unset: then the
 * heavy lane has its LIAISON_TEST_SLOTS and the native locks no count rule.
 */
export function machineJobs(env: NodeJS.ProcessEnv = process.env): number | null {
  const n = Number(env.LIAISON_MACHINE_JOBS)
  return env.LIAISON_MACHINE_JOBS && Number.isInteger(n) && n >= 1 ? n : null
}

/**
 * A JVM build that may run as a landing's overflow holder beside another JVM build: Gradle with no
 * device. An emulator, adb or a connected (device) test needs the device to itself.
 */
export function jvmOverflowEligible(cmd: string | undefined): boolean {
  const c = ` ${cmd ?? ""} `
  return !/(^|[\s/])(emulator|adb)(\s|$)|connected\w*(AndroidTest|Check)/.test(c)
}

/**
 * An iOS job that may run as a landing's overflow holder beside another iOS build: one that shares
 * none of its state. xcodebuild with its own -derivedDataPath, on a simulator it creates and deletes
 * (`ios-simulator.ts --fresh`), or `swift test` / `swift build` with its own --scratch-path. A command
 * on the default DerivedData or a shared (booted) simulator would clobber the dev build beside it.
 */
export function iosOverflowEligible(cmd: string | undefined): boolean {
  const c = ` ${cmd ?? ""} `
  if (/\sswift (test|build)\s/.test(c))
    return /\s--scratch-path[\s=]\S/.test(c) && !/simctl|xcodebuild/.test(c)
  if (!/xcodebuild/.test(c)) return false
  return /\s-derivedDataPath\s\S/.test(c) && /ios-simulator(\.ts)?\s+--fresh\s/.test(c)
}

/**
 * A command that runs a device (a simulator or an emulator), so it needs the device lock beside its
 * native lock: an XCTest run (`xcodebuild test`, `test-without-building`), `ios-simulator.ts --exec`,
 * `simctl boot`, the Android emulator or adb, connected Android tests, a parity gate's device step,
 * `test-run.ts native-ios`. A declared device job needs no match; this catches the ones that forgot.
 */
export function deviceJobOf(cmd: string | undefined): boolean {
  const c = ` ${cmd ?? ""} `
  return (
    /[\s/]xcodebuild\s(?:[\s\S]*\s)?(test|test-without-building)\s/.test(c) ||
    /ios-simulator(\.ts)?\s(?:[\s\S]*\s)?--exec\s/.test(c) ||
    /\ssimctl\s+boot\s/.test(c) ||
    /(^|[\s/])(emulator|adb)(\s|$)/.test(c) ||
    /connected\w*(AndroidTest|Check)/.test(c) ||
    /\s--device-step\s/.test(c) ||
    /test-run(\.ts)?\s+native-ios\s/.test(c)
  )
}

/** A running device: a booted iOS simulator (its launchd_sim) or an Android emulator (its qemu). */
export interface DeviceProcess {
  kind: "simulator" | "emulator"
  pid: number
  /** The simulator's UDID or the emulator's AVD name; `pid <n>` when the command line names neither. */
  id: string
}

const UDID_RE = /[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/gi

/**
 * The devices in `ps -Ao pid=,args=` output: one launchd_sim per booted simulator (its UDID is in the
 * bootstrap path it is given), one qemu-system-* per emulator (and its `emulator` launcher, the same
 * device when it names the same -avd).
 */
export function parseDevices(psOut: string): DeviceProcess[] {
  const sims: DeviceProcess[] = []
  const emus: DeviceProcess[] = []
  for (const raw of psOut.split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)(.*)$/.exec(raw)
    if (!m) continue
    const pid = Number(m[1])
    const exe = path.basename(m[2] as string)
    const args = ` ${m[3] ?? ""} `
    if (exe === "launchd_sim") {
      const u = /\/Devices\/([0-9A-Fa-f-]{36})\//.exec(args)
      sims.push({ kind: "simulator", pid, id: u ? (u[1] as string).toUpperCase() : `pid ${pid}` })
    } else if (/^qemu-system-/.test(exe) || (exe === "emulator" && /\s-avd\s/.test(args))) {
      const avd = /\s-avd\s+(\S+)/.exec(args)?.[1]
      const id = avd ?? `pid ${pid}`
      if (!emus.some((e) => e.id === id)) emus.push({ kind: "emulator", pid, id })
    }
  }
  // A qemu whose command line names no AVD, beside a launcher that does, is that launcher's device.
  const named = emus.filter((e) => !e.id.startsWith("pid "))
  return [...sims, ...(named.length > 0 ? named : emus)]
}

/** The simulators and emulators running on this machine, or null when ps is unreadable. */
export function readDevices(platform: NodeJS.Platform = process.platform): DeviceProcess[] | null {
  if (platform !== "darwin" && platform !== "linux") return []
  try {
    return parseDevices(
      execFileSync("ps", ["-Ao", "pid=,args="], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5_000,
        maxBuffer: 32 * 1024 * 1024,
      }),
    )
  } catch {
    return null
  }
}

export function deviceText(d: DeviceProcess): string {
  const proc = d.kind === "simulator" ? "launchd_sim" : "emulator"
  return d.id.startsWith("pid ")
    ? `${d.kind} (${proc} pid ${d.pid})`
    : `${d.kind} ${d.id} (${proc} pid ${d.pid})`
}

/** The running devices a command reuses: the UDIDs it names, LIAISON_IOS_SIM_UDID, an emulator's -avd. */
export function deviceReuses(
  cmd: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const c = ` ${cmd ?? ""} `
  const out = [...c.matchAll(UDID_RE)].map((m) => m[0].toUpperCase())
  if (env.LIAISON_IOS_SIM_UDID) out.push(env.LIAISON_IOS_SIM_UDID.toUpperCase())
  const avd = /\s-avd\s+(\S+)/.exec(c)?.[1]
  if (avd) out.push(avd)
  return [...new Set(out)]
}

/**
 * Why the device lock holds a job whose turn has come, or null: a device running that the job does
 * not name as its own (an undeclared device job, a walk on a booted simulator, a simulator left
 * booted) is the machine's one device. Unreadable devices hold it too.
 */
export function deviceHold(
  running: readonly DeviceProcess[] | null,
  reuses: readonly string[] = [],
): string | null {
  if (running === null)
    return "the running simulators and emulators are unreadable (ps failed): the device lock holds this job"
  const own = new Set(reuses.map((r) => r.toUpperCase()))
  const foreign = running.filter((d) => !own.has(d.id.toUpperCase()))
  if (foreign.length === 0) return null
  return `an undeclared device is running (${foreign.map(deviceText).join("; ")}): one simulator or emulator at a time on this machine, declared or not. Its owner shuts it down when done (xcrun simctl shutdown <udid>; adb -s emulator-<port> emu kill); a job that reuses it names it (its UDID in the command or LIAISON_IOS_SIM_UDID, the emulator's -avd)`
}

/** This job's queue priority: "land" when LIAISON_SLOT_PRIORITY=land (the landing tool sets it). */
export function slotPriority(env: NodeJS.ProcessEnv = process.env): "land" | undefined {
  return env.LIAISON_SLOT_PRIORITY === "land" ? "land" : undefined
}

/** A lane's waiters in the order they are served: landing checks first, each group FIFO. */
export function serveOrder<W extends { record: LockRecord }>(waiters: readonly W[]): W[] {
  return [
    ...waiters.filter((w) => w.record.priority === "land"),
    ...waiters.filter((w) => w.record.priority !== "land"),
  ]
}

/** The slot lanes: a job holds a slot in one of them. The native lock is not one. */
export const LANES: readonly Lane[] = ["heavy", "light"]

/** The file name prefixes of a lane's slots and tickets. */
export function laneFiles(lane: Lane): { slot: string; ticket: string } {
  if (lane === "light") return { slot: "light-", ticket: "light-ticket-" }
  if (lane === "native") return { slot: "native-", ticket: "native-ticket-" }
  if (lane === "native-jvm") return { slot: "native-jvm-", ticket: "native-jvm-ticket-" }
  if (lane === "device") return { slot: "device-", ticket: "device-ticket-" }
  return { slot: "slot-", ticket: "ticket-" }
}

/** How a lane's held capacity reads in waiting and timeout messages. */
function laneHeldText(lane: Lane, free: number, slots: number): string {
  if (lane === "native") return free === 0 ? "iOS build lock held" : "iOS build lock free"
  if (lane === "native-jvm") return free === 0 ? "JVM build lock held" : "JVM build lock free"
  if (lane === "device") return free === 0 ? "device lock held" : "device lock free"
  const kind = lane === "light" ? "light slots" : "slots"
  return free === 0 ? `all ${slots} ${kind} held` : `${free} of ${slots} ${kind} free`
}
/** How a lane's held unit reads in the "acquired" log line. */
function laneLabel(lane: Lane, slot: number): string {
  if (lane === "native") return "the iOS build lock"
  if (lane === "native-jvm") return "the JVM build lock"
  if (lane === "device") return "the device lock"
  return `${lane === "light" ? "light slot" : "slot"} ${slot}`
}
/** A load at or above this idle share is I/O wait (indexing, disk), not CPU work: it does not hold a job back. */
export const DEFAULT_MIN_IDLE_PCT = 25

export function slotDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TEST_SLOT_DIR || path.join(os.tmpdir(), "liaison-test-slots")
}

/** The old machine-wide exclusive lock. Read only: a live holder occupies one slot. */
export function legacyLockPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.TEST_LOCK_PATH || path.join(os.tmpdir(), "liaison-test.lock")
}

export function slotCount(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.LIAISON_TEST_SLOTS)
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_SLOTS
}

/**
 * The light lane's slots: LIAISON_LIGHT_SLOTS, else DEFAULT_LIGHT_SLOTS capped by RAM (one per
 * LIGHT_JOB_MB after 4 GB for the system, at least one). Light jobs are light on CPU, not memory:
 * several whole-project tsgo runs at once can exhaust a 16 GB machine.
 */
export function lightSlotCount(
  env: NodeJS.ProcessEnv = process.env,
  totalMb: number = os.totalmem() / 1048576,
): number {
  const n = Number(env.LIAISON_LIGHT_SLOTS)
  if (Number.isInteger(n) && n >= 1) return n
  return Math.min(DEFAULT_LIGHT_SLOTS, Math.max(1, Math.floor((totalMb - 4096) / LIGHT_JOB_MB)))
}

export function laneSlotCount(lane: Lane, env: NodeJS.ProcessEnv = process.env): number {
  if (isLockLane(lane)) return 1
  return lane === "light" ? lightSlotCount(env) : slotCount(env)
}

/**
 * How long (ms) a head-of-queue waiter waits on the load gate before it takes a
 * free slot anyway; 0 means never. LIAISON_SLOT_STARVE_SEC ("off" or 0: never).
 */
export function starveMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LIAISON_SLOT_STARVE_SEC
  if (raw === "off") return 0
  const n = Number(raw)
  return (
    (raw !== undefined && raw !== "" && Number.isFinite(n) && n >= 0 ? n : DEFAULT_STARVE_SEC) *
    1000
  )
}

/**
 * Classifies a command for --slot-only: tsgo and Biome runs are light, anything
 * else (tsc, builds, tests) is heavy. A caller can always ask for the light lane
 * explicitly.
 */
export function isLightCommand(cmd: readonly string[]): boolean {
  return (
    cmd.some((token) => {
      const base = path.basename(token)
      return (
        base === "tsgo" || base === "biome" || token === "@biomejs/biome" || token === "--tool=tsgo"
      )
    }) || cmd.some((token, i) => token === "--tool" && cmd[i + 1] === "tsgo")
  )
}

/**
 * The load average at or above which a new job waits; 0 means no gate.
 *
 * Set: LIAISON_SLOT_MAX_LOAD (0 or "off" disables it). Unset: 1.5x the core count on macOS,
 * off elsewhere. The load is the whole machine's, and on a shared Mac most of it is other
 * work (another project's compiler, a VM, indexing) that a waiting job neither caused nor can
 * wait out: at 1x the cores, free slots sat idle for hours. Memory, not load, is what kills a
 * run, and the memory gate guards that on its own. A developer Mac is where sessions, CI runners and the owner's own
 * work share one machine. On Linux the usual hosts are CI and containers, where
 * the load average is the whole host's (a container sees its neighbours' load)
 * and counts tasks blocked on I/O: a fixed threshold there would stall a run on
 * load it neither caused nor can wait out. A Linux workstation opts in by
 * setting the variable.
 */
export function maxLoad(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  cores: number = os.cpus().length,
): number {
  const raw = env.LIAISON_SLOT_MAX_LOAD
  if (raw !== undefined && raw !== "") {
    if (raw === "off") return 0
    const n = Number(raw)
    if (Number.isFinite(n) && n >= 0) return n
  }
  return platform === "darwin" ? Math.max(1, Math.round(cores * DARWIN_LOAD_PER_CORE)) : 0
}

/**
 * The CPU idle share at or above which a load over the gate does not hold a job back:
 * macOS counts tasks waiting on the disk in the load average, so an indexing burst can
 * push it past the core count while the CPUs sit idle. LIAISON_SLOT_MIN_IDLE (percent);
 * "off" means the load alone decides.
 */
export function minIdlePct(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.LIAISON_SLOT_MIN_IDLE
  if (raw === "off") return null
  const n = Number(raw)
  return raw !== undefined && raw !== "" && Number.isFinite(n) && n >= 0 && n <= 100
    ? n
    : DEFAULT_MIN_IDLE_PCT
}

/** Idle share of all CPUs between two calls, from the kernel's per-core tick counters. */
export function cpuIdleSampler(): () => number | undefined {
  let prev: { idle: number; total: number } | null = null
  return () => {
    let idle = 0
    let total = 0
    for (const c of os.cpus()) {
      idle += c.times.idle
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq
    }
    const last = prev
    prev = { idle, total }
    if (last === null || total <= last.total) return undefined
    return ((idle - last.idle) / (total - last.total)) * 100
  }
}

// ---------------------------------------------------------------------------
// Memory gate

export interface MemorySample {
  /** Memory a new job can get without the system paging: free plus reclaimable caches. */
  availableMb: number
  /** Swap in use. */
  swapUsedMb: number
  /** macOS only: the kernel's memory pressure level (kern.memorystatus_vm_pressure_level,
   *  1 normal, 2 warn, 4 critical), the signal jetsam acts on. */
  pressureLevel?: number
}

/**
 * 1 GB on macOS, a backstop only: the live gate there is the kernel's pressure
 * level (`DARWIN_PRESSURE_WARN`). Free plus cached-file pages leave out the
 * inactive pages macOS reclaims by compressing, so on a busy 16 GB Mac they sit
 * near 2.5 GB at normal pressure with most of the memory reclaimable; a 3 GB
 * floor there held every job back for hours while the kernel reported normal.
 */
export const DEFAULT_MIN_FREE_MB_DARWIN = 1024
/**
 * A new job waits at this kernel pressure level or above (2 = warn, 4 = critical).
 * The kernel raises warn when it can no longer hand out memory without heavy
 * compression or swapping, ahead of the critical level at which jetsam kills
 * processes (a CI step died with SIGKILL, exit 137, under such pressure).
 */
export const DARWIN_PRESSURE_WARN = 2
/**
 * 4 GB. macOS swap stays allocated long after the pressure that caused it has
 * passed (pages come back only when touched): the machine sat at 4.8 GB of swap
 * with most of its memory free and every job held for hours. So on macOS swap
 * counts only while the kernel reports warn or critical pressure; stale swap
 * under normal pressure holds nothing.
 */
export const DEFAULT_MAX_SWAP_MB_DARWIN = 4096

function mbSetting(raw: string | undefined, fallback: number): number {
  if (raw !== undefined && raw !== "") {
    if (raw === "off") return 0
    const n = Number(raw)
    if (Number.isFinite(n) && n >= 0) return n
  }
  return fallback
}

/**
 * The available memory (MB) below which a new job waits; 0 means no gate.
 * LIAISON_SLOT_MIN_FREE_MB ("off" or 0 disables it). Unset: 1024 on macOS, off
 * elsewhere (CI and container hosts, where the host's memory is not the job's).
 */
export function minFreeMb(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): number {
  return mbSetting(
    env.LIAISON_SLOT_MIN_FREE_MB,
    platform === "darwin" ? DEFAULT_MIN_FREE_MB_DARWIN : 0,
  )
}

/**
 * The swap in use (MB) above which a new job waits; 0 means no gate.
 * LIAISON_SLOT_MAX_SWAP_MB ("off" or 0 disables it). Unset: 4096 on macOS, off elsewhere.
 */
export function maxSwapMb(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): number {
  return mbSetting(
    env.LIAISON_SLOT_MAX_SWAP_MB,
    platform === "darwin" ? DEFAULT_MAX_SWAP_MB_DARWIN : 0,
  )
}

const MB = 1024 * 1024

/** Parses `sysctl -n hw.pagesize vm.page_free_count vm.page_speculative_count vm.page_pageable_external_count vm.page_purgeable_count vm.swapusage kern.memorystatus_vm_pressure_level`. */
export function parseDarwinSysctl(out: string): MemorySample | null {
  const lines = out.trim().split("\n")
  const [pageSize, free, speculative, external, purgeable] = lines.slice(0, 5).map(Number)
  const swap = /used = ([\d.]+)([KMG])/.exec(lines[5] ?? "")
  if (![pageSize, free, speculative, external, purgeable].every((n) => Number.isFinite(n)) || !swap)
    return null
  const unit = { K: 1 / 1024, M: 1, G: 1024 }[swap[2] as "K" | "M" | "G"]
  const pressure = Number(lines[6])
  return {
    availableMb:
      (((free ?? 0) + (speculative ?? 0) + (external ?? 0) + (purgeable ?? 0)) * (pageSize ?? 0)) /
      MB,
    swapUsedMb: Number(swap[1]) * unit,
    ...(lines[6] !== undefined && Number.isFinite(pressure) ? { pressureLevel: pressure } : {}),
  }
}

/** Parses /proc/meminfo: MemAvailable, and SwapTotal - SwapFree. */
export function parseMeminfo(text: string): MemorySample | null {
  const kb = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(text)
    return m ? Number(m[1]) : null
  }
  const avail = kb("MemAvailable")
  if (avail === null) return null
  return {
    availableMb: avail / 1024,
    swapUsedMb: ((kb("SwapTotal") ?? 0) - (kb("SwapFree") ?? 0)) / 1024,
  }
}

/**
 * Reads available memory and swap once.
 *
 * macOS: one `sysctl` call (about 2 ms) for the kernel's pressure level, free +
 * speculative + file-backed (pageable external) + purgeable pages, and
 * vm.swapusage. The pressure level is the live gate: it is what the kernel itself
 * acts on. The page sum (Activity Monitor's free plus cached files, pages handed
 * out without compressing anything) is only a low backstop, since it leaves out
 * the inactive pages macOS reclaims by compressing. `memory_pressure`'s
 * percentage is not used: it counts compressible memory and read 65% free during
 * the pressure of a SIGKILL. No node builtin reads these (os.freemem() is the free
 * list only), so one subprocess per poll is the cheapest read.
 * Linux: /proc/meminfo MemAvailable, the kernel's own estimate. Elsewhere: os.freemem(), no swap.
 */
export function readMemory(platform: NodeJS.Platform = process.platform): MemorySample | null {
  try {
    if (platform === "darwin") {
      const out = execFileSync(
        "sysctl",
        [
          "-n",
          "hw.pagesize",
          "vm.page_free_count",
          "vm.page_speculative_count",
          "vm.page_pageable_external_count",
          "vm.page_purgeable_count",
          "vm.swapusage",
          "kern.memorystatus_vm_pressure_level",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      )
      return parseDarwinSysctl(out)
    }
    if (platform === "linux") return parseMeminfo(fs.readFileSync("/proc/meminfo", "utf8"))
    return { availableMb: os.freemem() / MB, swapUsedMb: 0 }
  } catch {
    return null
  }
}

/** A memory reader that reads at most once per `ttlMs`: one read per poll, shared with the status line. */
export function memorySampler(
  read: () => MemorySample | null = () => readMemory(),
  ttlMs = 1_000,
  now: () => number = () => Date.now(),
): () => MemorySample | null {
  let at = Number.NEGATIVE_INFINITY
  let last: MemorySample | null = null
  return () => {
    const t = now()
    if (t - at >= ttlMs) {
      last = read()
      at = t
    }
    return last
  }
}

/** Why memory holds a new job back, or null when it does not. */
export function memoryHold(
  sample: MemorySample | null,
  minFree: number,
  maxSwap: number,
): string | null {
  if (sample === null) return null
  const avail = Math.round(sample.availableMb)
  const swap = Math.round(sample.swapUsedMb)
  if (sample.pressureLevel !== undefined && sample.pressureLevel >= DARWIN_PRESSURE_WARN)
    return `macOS memory pressure is ${sample.pressureLevel >= 4 ? "critical" : "warn"} (available memory ${avail} MB, swap used ${swap} MB)`
  if (minFree > 0 && sample.availableMb < minFree)
    return `available memory ${avail} MB is below LIAISON_SLOT_MIN_FREE_MB ${minFree} (swap used ${swap} MB)`
  // Under normal kernel pressure (macOS), swap in use is a past spike, not a reason to wait.
  const calm = sample.pressureLevel !== undefined && sample.pressureLevel < DARWIN_PRESSURE_WARN
  if (maxSwap > 0 && sample.swapUsedMb > maxSwap && !calm)
    return `swap used ${swap} MB is above LIAISON_SLOT_MAX_SWAP_MB ${maxSwap} (available memory ${avail} MB)`
  return null
}

function memoryGateText(env: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string {
  const minFree = minFreeMb(env, platform)
  const maxSwap = maxSwapMb(env, platform)
  if (minFree <= 0 && maxSwap <= 0) return "no memory gate"
  const parts: string[] = []
  if (minFree > 0) parts.push(`available < ${minFree} MB`)
  if ((platform ?? process.platform) === "darwin") parts.push("kernel pressure warn or critical")
  if (maxSwap > 0)
    parts.push(
      (platform ?? process.platform) === "darwin"
        ? `swap > ${maxSwap} MB under pressure`
        : `swap > ${maxSwap} MB`,
    )
  return `new jobs wait at ${parts.join(" or ")}`
}

// ---------------------------------------------------------------------------
// Machine reservation

/** The live reservation: one run holds the machine for its own heavy and native jobs. */
export interface Reservation {
  id: string
  /** Who reserved it ("nightly"), shown to the jobs it holds back. */
  owner: string
  reason?: string
  /** The holding process; null for a scheduled window no run holds yet. */
  pid: number | null
  procStart?: string
  startedAt: string
  /** When the holder expects to be done (epoch ms), for the waiting message. */
  etaMs: number
}

/** A daily window: the machine is reserved from `at` (local HH:MM) until released or `maxMinutes` pass. */
export interface ReservationSchedule {
  owner: string
  reason?: string
  /** Local time of day, "HH:MM". */
  at: string
  /** The window lapses this long after `at` even when nothing releases it. */
  maxMinutes: number
  /** When the waiting message says the window should end, minutes after `at`. */
  etaMinutes?: number
  /** The local date ("YYYY-MM-DD") of the window the run already released. */
  releasedOn?: string
}

export function reservationPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(slotDir(env), "reservation.json")
}

export function reservationSchedulePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(slotDir(env), "reservation-schedule.json")
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T
  } catch {
    return null
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value))
  fs.renameSync(tmp, file)
}

/** A Date's local calendar date, "YYYY-MM-DD". */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** The window of `s` that contains `nowMs` (today's, or yesterday's when it runs past midnight), or null. */
export function scheduledWindow(
  s: ReservationSchedule,
  nowMs: number,
): { startMs: number; endMs: number; date: string } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.at)
  if (!m || !(s.maxMinutes > 0)) return null
  for (const dayOffset of [0, -1]) {
    const start = new Date(nowMs)
    start.setDate(start.getDate() + dayOffset)
    start.setHours(Number(m[1]), Number(m[2]), 0, 0)
    const startMs = start.getTime()
    const endMs = startMs + s.maxMinutes * 60_000
    if (nowMs >= startMs && nowMs < endMs) return { startMs, endMs, date: localDate(start) }
  }
  return null
}

/**
 * The reservation in force now, or null: the live one while its holder runs, else the scheduled
 * window when `nowMs` is inside it and its run has not released it yet.
 */
export function machineReservation(
  env: NodeJS.ProcessEnv = process.env,
  probe: ProcessProbe = realProbe,
  nowMs: number = Date.now(),
): Reservation | null {
  const live = readJson<Reservation>(reservationPath(env))
  if (live && typeof live.pid === "number") {
    const rec: LockRecord = {
      pid: live.pid,
      startedAt: live.startedAt,
      cmd: live.owner,
      ...(live.procStart ? { procStart: live.procStart } : {}),
    }
    if (holderAlive(rec, probe)) return live
  }
  const s = readJson<ReservationSchedule>(reservationSchedulePath(env))
  if (!s) return null
  const w = scheduledWindow(s, nowMs)
  if (!w || s.releasedOn === w.date) return null
  return {
    id: `scheduled-${w.date}`,
    owner: s.owner,
    ...(s.reason ? { reason: s.reason } : {}),
    pid: null,
    startedAt: new Date(w.startMs).toISOString(),
    etaMs: Math.min(w.endMs, w.startMs + (s.etaMinutes ?? s.maxMinutes) * 60_000),
  }
}

/** Whether `r` lets this job through: the holder itself, one of its descendants, or a job carrying its id. */
export function reservationAdmits(
  r: Reservation,
  who: { pid: number; ancestors: readonly number[]; env: NodeJS.ProcessEnv },
): boolean {
  if (who.env.LIAISON_RESERVATION && who.env.LIAISON_RESERVATION === r.id) return true
  if (r.pid === null) return false
  return who.pid === r.pid || who.ancestors.includes(r.pid)
}

function clock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

/** What a job held back by `r` is told. */
export function reservationText(r: Reservation, nowMs: number = Date.now()): string {
  const eta =
    r.etaMs > nowMs
      ? `about ${clock(r.etaMs)}`
      : `the ${r.owner} run ends (it is past its estimate of ${clock(r.etaMs)})`
  return `${r.owner} window: the machine is reserved for the ${r.owner} run${r.reason ? ` (${r.reason})` : ""}; new heavy and native jobs wait and resume after ${eta}. Running jobs are not touched`
}

export interface ReservationHandle {
  id: string
  /** A new estimate of when the run ends. */
  setEta(etaMs: number): void
  /** Ends the reservation; `releaseWindow` also closes today's scheduled window. */
  release(opts?: { releaseWindow?: boolean }): void
}

/**
 * Reserves the machine for this process (or `pid`) and its descendants until release() or its exit.
 * The scheduled window it runs in is released with it (releaseWindow, the default on release()).
 */
export function reserveMachine(opts: {
  owner: string
  reason?: string
  etaMs: number
  env?: NodeJS.ProcessEnv
  probe?: ProcessProbe
  pid?: number
  now?: () => number
  installExitHandlers?: boolean
}): ReservationHandle {
  const env = opts.env ?? process.env
  const probe = opts.probe ?? realProbe
  const now = opts.now ?? (() => Date.now())
  const pid = opts.pid ?? process.pid
  const procStart = probe.startTime(pid)
  const id = `${opts.owner}-${pid}-${now()}`
  const file = reservationPath(env)
  const current = machineReservation(env, probe, now())
  if (current && current.pid !== null && current.pid !== pid)
    throw new Error(`machine slots: already reserved by pid ${current.pid} (${current.owner})`)
  let r: Reservation = {
    id,
    owner: opts.owner,
    ...(opts.reason ? { reason: opts.reason } : {}),
    pid,
    ...(procStart ? { procStart } : {}),
    startedAt: new Date(now()).toISOString(),
    etaMs: opts.etaMs,
  }
  writeJsonAtomic(file, r)
  let released = false
  const dropFile = () => {
    if (readJson<Reservation>(file)?.id === id) fs.rmSync(file, { force: true })
  }
  const release = (o: { releaseWindow?: boolean } = {}) => {
    if (released) return
    released = true
    if (o.releaseWindow !== false) {
      const sFile = reservationSchedulePath(env)
      const s = readJson<ReservationSchedule>(sFile)
      const w = s ? scheduledWindow(s, now()) : null
      if (s && w) writeJsonAtomic(sFile, { ...s, releasedOn: w.date })
    }
    dropFile()
  }
  if (opts.installExitHandlers ?? true) process.on("exit", () => release())
  return {
    id,
    setEta(etaMs: number) {
      if (released) return
      r = { ...r, etaMs }
      writeJsonAtomic(file, r)
    },
    release,
  }
}

/** Writes the daily reservation window (keeps the date it was last released when the time is unchanged). */
export function setReservationSchedule(
  s: Omit<ReservationSchedule, "releasedOn">,
  env: NodeJS.ProcessEnv = process.env,
): ReservationSchedule {
  const file = reservationSchedulePath(env)
  const prev = readJson<ReservationSchedule>(file)
  const next: ReservationSchedule = {
    ...s,
    ...(prev?.releasedOn && prev.at === s.at ? { releasedOn: prev.releasedOn } : {}),
  }
  writeJsonAtomic(file, next)
  return next
}

// ---------------------------------------------------------------------------
// Admission

export interface GateInput {
  lane: Lane
  /** This waiter's place in its lane's queue, 0 first. */
  position: number
  /** Free slots in the lane right now. */
  freeSlots: number
  load: number
  /** The load gate, 0 for none. */
  maxLoad: number
  /** CPU idle share since the last poll, undefined until measured. */
  idlePct: number | undefined
  minIdlePct: number | null
  /** How long this waiter has waited. */
  waitedMs: number
  /** The anti-starvation age, 0 for never. */
  starveMs: number
  /** Why memory holds a job back (memoryHold), or null. */
  memHold: string | null
  /** A landing's check (LIAISON_SLOT_PRIORITY=land): the load gate does not hold it, memory still does. */
  priority?: boolean
}

export interface GateDecision {
  /** May claim a free slot now. */
  admit: boolean
  /** Why not, when this waiter's turn has come but a gate holds it. Empty when it is not its turn. */
  reasons: string[]
  /** Admitted over the load gate by the anti-starvation rule. */
  starved: boolean
}

/**
 * The admission rule, pure. A waiter may claim when its turn has come (FIFO: one of the first
 * `freeSlots` in its lane's queue), memory is fine, and either the load is under the gate,
 * the CPUs are idle enough that the load is I/O wait, the lane is light, or the waiter has
 * starved past `starveMs`.
 */
export function gateDecision(g: GateInput): GateDecision {
  if (g.position >= g.freeSlots) return { admit: false, reasons: [], starved: false }
  const reasons: string[] = []
  if (g.memHold !== null) reasons.push(g.memHold)
  const idleOk = g.minIdlePct !== null && g.idlePct !== undefined && g.idlePct >= g.minIdlePct
  const overLoad =
    g.lane !== "light" &&
    g.lane !== "device" &&
    !g.priority &&
    g.maxLoad > 0 &&
    g.load >= g.maxLoad &&
    !idleOk
  const starved = overLoad && g.starveMs > 0 && g.waitedMs >= g.starveMs
  if (overLoad && !starved)
    reasons.push(
      `load ${g.load.toFixed(1)} is at or above LIAISON_SLOT_MAX_LOAD ${g.maxLoad} and the CPUs are busy (${g.idlePct === undefined ? "idle not measured yet" : `${g.idlePct.toFixed(0)}% idle`})${g.starveMs > 0 ? `; a free slot is taken anyway after ${Math.round(g.starveMs / 1000)}s of waiting` : ""}`,
    )
  return { admit: reasons.length === 0, reasons, starved: starved && reasons.length === 0 }
}

// ---------------------------------------------------------------------------
// Process probe

/** A process state from `ps -o stat=` or /proc/<pid>/stat is a zombie (Z) or dead (X). */
export function isDeadProcessState(state: string | null | undefined): boolean {
  const c = state?.trim()[0]
  return c === "Z" || c === "X"
}

function realProcessState(pid: number): string | null {
  if (process.platform === "linux") return procStatFields(pid)?.[0] ?? null
  try {
    return execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {
    return null
  }
}

function realIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
  } catch (err) {
    // EPERM: the process exists but belongs to another user.
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return false
  }
  // A zombie still answers kill(pid, 0) until its parent reaps it, but it holds
  // nothing: a killed run whose parent never waited kept a slot for 40 minutes.
  return !isDeadProcessState(realProcessState(pid))
}

/** /proc/<pid>/stat fields after the command name (which may hold spaces). */
function procStatFields(pid: number): string[] | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")
  } catch {
    return null
  }
}

let bootId: string | undefined
function linuxBootId(): string {
  if (bootId === undefined) {
    try {
      bootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
    } catch {
      bootId = ""
    }
  }
  return bootId
}

function realStartTime(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  if (process.platform === "linux") {
    // Field 22 (starttime, clock ticks since boot); index 19 after the name.
    const f = procStatFields(pid)
    return f?.[19] ? `${linuxBootId()}:${f[19]}` : null
  }
  try {
    // An absolute wall-clock start ("Mon Nov  2 19:31:05 2026"): a pid reused
    // after a reboot or a recycle carries another one.
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    return out || null
  } catch {
    return null
  }
}

function realAncestors(): number[] {
  const parentOf = new Map<number, number>()
  if (process.platform === "linux") {
    const out: number[] = []
    let pid = process.ppid
    for (let i = 0; i < 64 && pid > 1; i++) {
      out.push(pid)
      const f = procStatFields(pid)
      pid = f ? Number(f[1]) : 0
    }
    return out
  }
  try {
    const table = execFileSync("ps", ["-axo", "pid=,ppid="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
    for (const line of table.split("\n")) {
      const [p, pp] = line.trim().split(/\s+/).map(Number)
      if (p && pp !== undefined) parentOf.set(p, pp)
    }
  } catch {
    return [process.ppid]
  }
  const out: number[] = []
  let pid = process.ppid
  for (let i = 0; i < 64 && pid > 1; i++) {
    out.push(pid)
    pid = parentOf.get(pid) ?? 0
  }
  return out
}

export const realProbe: ProcessProbe = {
  isAlive: realIsAlive,
  startTime: realStartTime,
  ancestors: realAncestors,
}

/**
 * The probe for a call. A caller that injects only `isAlive` (older tests,
 * fake pids) gets no start-time or ancestry lookups against the real system.
 */
export function resolveProbe(opts: Pick<AcquireOptions, "isAlive" | "probe">): ProcessProbe {
  const injected = opts.probe?.isAlive ?? opts.isAlive
  if (injected) {
    return {
      isAlive: injected,
      startTime: opts.probe?.startTime ?? (() => null),
      ancestors: opts.probe?.ancestors ?? (() => []),
    }
  }
  return { ...realProbe, ...opts.probe }
}

/** A record's holder is alive: its pid runs, and it is the same process that wrote it. */
export function holderAlive(r: LockRecord, probe: ProcessProbe): boolean {
  if (!probe.isAlive(r.pid)) return false
  if (!r.procStart) return true
  const now = probe.startTime(r.pid)
  return now === null || now === r.procStart
}

// ---------------------------------------------------------------------------
// Files

export function readRecord(file: string): LockRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<LockRecord>
    if (typeof parsed.pid !== "number") return null
    return {
      pid: parsed.pid,
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
      cmd: typeof parsed.cmd === "string" ? parsed.cmd : "",
      ...(typeof parsed.ns === "string" ? { ns: parsed.ns } : {}),
      ...(typeof parsed.procStart === "string" ? { procStart: parsed.procStart } : {}),
      ...(typeof parsed.cwd === "string" ? { cwd: parsed.cwd } : {}),
      ...(typeof parsed.reservation === "string" ? { reservation: parsed.reservation } : {}),
      ...(parsed.priority === "land" ? { priority: "land" as const } : {}),
    }
  } catch {
    return null
  }
}

/** Creates the file exclusively. Returns false when it already exists. */
export function tryCreate(file: string, record: LockRecord): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const fd = fs.openSync(file, "wx")
    try {
      fs.writeFileSync(fd, JSON.stringify(record))
    } finally {
      fs.closeSync(fd)
    }
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false
    throw err
  }
}

/**
 * One claim attempt on an exclusive file. Returns null on success, else the
 * live holder. A dead (or unreadable) holder's file is removed and retried once.
 */
export function claimOnce(
  file: string,
  record: LockRecord,
  probe: ProcessProbe,
  log: (m: string) => void,
): LockRecord | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (tryCreate(file, record)) return null
    const held = readRecord(file)
    if (held && holderAlive(held, probe)) return held
    log(
      `machine slots: replacing a stale ${path.basename(file)} held by ${held ? `pid ${held.pid}` : "an unreadable record"}`,
    )
    try {
      fs.rmSync(file, { force: true })
    } catch {
      /* another waiter got there first */
    }
  }
  return readRecord(file) ?? { pid: -1, startedAt: "", cmd: "unknown" }
}

/** Removes `file` once, only while it still carries `pid`'s record. */
export function releaser(file: string, pid: number, install: boolean): () => void {
  let released = false
  const release = () => {
    if (released) return
    released = true
    const held = readRecord(file)
    // Only our own record: a stale-takeover race must not delete the record of
    // whoever legitimately owns it now.
    if (held && held.pid !== pid) return
    try {
      fs.rmSync(file, { force: true })
    } catch {
      /* best effort */
    }
  }
  if (install) {
    process.on("exit", release)
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => {
        release()
        process.exit(signal === "SIGINT" ? 130 : 143)
      })
    }
  }
  return release
}

export function describeHolder(r: LockRecord): string {
  const ns = r.ns ? ` ns=${r.ns}` : ""
  return `pid ${r.pid}${ns} (${r.cmd || "unknown"}) since ${r.startedAt || "?"}`
}

// ---------------------------------------------------------------------------
// State

export interface SlotHolder {
  slot: number
  file: string
  record: LockRecord
}

/** Live slot holders of a lane. Dead holders' files are left for the next claimer to replace. */
export function liveHolders(
  env: NodeJS.ProcessEnv = process.env,
  probe: ProcessProbe = realProbe,
  lane: Lane = "heavy",
): SlotHolder[] {
  const slotRe = new RegExp(`^${laneFiles(lane).slot}(\\d+)\\.lock$`)
  const out: SlotHolder[] = []
  const dir = slotDir(env)
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return out
  }
  for (const name of names) {
    const m = slotRe.exec(name)
    if (!m) continue
    const file = path.join(dir, name)
    const record = readRecord(file)
    if (record && holderAlive(record, probe)) out.push({ slot: Number(m[1]), file, record })
  }
  return out.sort((a, b) => a.slot - b.slot)
}

export interface Waiter {
  file: string
  record: LockRecord
}

/** A lane's waiters in arrival order. A dead waiter's ticket is removed (except `keep`). */
export function liveWaiters(
  env: NodeJS.ProcessEnv = process.env,
  probe: ProcessProbe = realProbe,
  keep?: string,
  lane: Lane = "heavy",
): Waiter[] {
  const ticketRe = new RegExp(`^${laneFiles(lane).ticket}\\d+-\\d+\\.wait$`)
  const dir = slotDir(env)
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const out: Waiter[] = []
  for (const name of names.filter((n) => ticketRe.test(n)).sort()) {
    const file = path.join(dir, name)
    const record = readRecord(file)
    if (file === keep || (record && holderAlive(record, probe))) {
      if (record) out.push({ file, record })
      continue
    }
    try {
      fs.rmSync(file, { force: true })
    } catch {
      /* best effort */
    }
  }
  return out
}

/** Who holds what right now: one line per live slot holder, plus the legacy lock. */
export function describeSlots(
  env: NodeJS.ProcessEnv = process.env,
  isAliveOrProbe: ((pid: number) => boolean) | ProcessProbe = realProbe,
): string[] {
  const probe =
    typeof isAliveOrProbe === "function"
      ? resolveProbe({ isAlive: isAliveOrProbe })
      : isAliveOrProbe
  const lines = LANES.flatMap((lane) =>
    liveHolders(env, probe, lane).map(
      (h) => `${lane === "light" ? "light slot" : "slot"} ${h.slot}: ${describeHolder(h.record)}`,
    ),
  )
  for (const h of liveHolders(env, probe, "native"))
    lines.push(
      `iOS build lock${h.slot > 0 ? " (landing overflow)" : ""}: ${describeHolder(h.record)}`,
    )
  for (const h of liveHolders(env, probe, "native-jvm"))
    lines.push(
      `JVM build lock${h.slot > 0 ? " (landing overflow)" : ""}: ${describeHolder(h.record)}`,
    )
  for (const h of liveHolders(env, probe, "device"))
    lines.push(`device lock: ${describeHolder(h.record)}`)
  const legacy = readRecord(legacyLockPath(env))
  if (legacy && holderAlive(legacy, probe))
    lines.push(`legacy exclusive lock: ${describeHolder(legacy)}`)
  return lines
}

function age(startedAt: string, now: number): string {
  const t = Date.parse(startedAt)
  if (!Number.isFinite(t)) return "?"
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 120) return `${s}s`
  if (s < 7200) return `${Math.round(s / 60)}m`
  return `${(s / 3600).toFixed(1)}h`
}

function line(r: LockRecord, now: number): string {
  if (r.priority === "land") return `[land] ${lineBody(r, now)}`
  return lineBody(r, now)
}

function lineBody(r: LockRecord, now: number): string {
  return `pid ${r.pid}, ${age(r.startedAt, now)}, cwd ${r.cwd ?? "?"}, ${r.cmd || "unknown"}`
}

/** The `bun run slots` report: holders, waiters in order, load and the gate. */
export function formatStatus(
  opts: {
    env?: NodeJS.ProcessEnv
    probe?: ProcessProbe
    now?: number
    load?: number
    /** Defaults to a live read when a memory gate is on. */
    memory?: MemorySample | null
    /** The simulators and emulators running; defaults to a live read. */
    devices?: DeviceProcess[] | null
    platform?: NodeJS.Platform
  } = {},
): string {
  const env = opts.env ?? process.env
  const probe = opts.probe ?? realProbe
  const now = opts.now ?? Date.now()
  const load = opts.load ?? os.loadavg()[0] ?? 0
  const gate = maxLoad(env, opts.platform)
  const slots = slotCount(env)
  const holders = liveHolders(env, probe)
  const memory = opts.memory !== undefined ? opts.memory : readMemory(opts.platform)
  const memLine =
    memory === null
      ? "memory unreadable"
      : `available memory ${Math.round(memory.availableMb)} MB, swap used ${Math.round(memory.swapUsedMb)} MB${memory.pressureLevel === undefined ? "" : `, pressure ${memory.pressureLevel >= 4 ? "critical" : memory.pressureLevel >= DARWIN_PRESSURE_WARN ? "warn" : "normal"}`}`
  const starve = starveMs(env)
  const out: string[] = [
    `machine slots: ${holders.length}/${slots} held, load ${load.toFixed(1)} (${gate > 0 ? `new heavy jobs wait at ${gate}${starve > 0 ? `, or ${Math.round(starve / 1000)}s at most when a slot is free` : ""}` : "no load gate"}), ${slotDir(env)}`,
    `  memory: ${memLine} (${memoryGateText(env, opts.platform)})`,
  ]
  const jobs = machineJobs(env)
  if (jobs !== null)
    out.push(
      `  shared budget: LIAISON_MACHINE_JOBS ${jobs} heavy + native jobs; a native build's lock is its capacity (no slot), the heavy lane keeps at least one slot`,
    )
  const resv = machineReservation(env, probe, now)
  if (resv)
    out.push(
      `  RESERVED: ${reservationText(resv, now)}${resv.pid === null ? " (scheduled window; the run has not started yet)" : ` (held by pid ${resv.pid}, id ${resv.id})`}`,
    )
  for (let i = 0; i < slots; i++) {
    const h = holders.find((x) => x.slot === i)
    out.push(`  slot ${i}: ${h ? line(h.record, now) : "free"}`)
  }
  for (const h of holders.filter((x) => x.slot >= slots))
    out.push(`  slot ${h.slot} (above LIAISON_TEST_SLOTS): ${line(h.record, now)}`)
  const legacy = readRecord(legacyLockPath(env))
  if (legacy && holderAlive(legacy, probe))
    out.push(`  legacy exclusive lock: ${line(legacy, now)}`)
  const waiters = serveOrder(liveWaiters(env, probe))
  out.push(waiters.length === 0 ? "  waiting: none" : `  waiting (served in this order):`)
  waiters.forEach((w, i) => {
    out.push(`    ${i + 1}. ${line(w.record, now)}`)
  })
  const lightSlots = lightSlotCount(env)
  const lightHolders = liveHolders(env, probe, "light")
  out.push(
    `light lane (tsgo, Biome; memory gate, no load gate): ${lightHolders.length}/${lightSlots} held`,
  )
  for (let i = 0; i < lightSlots; i++) {
    const h = lightHolders.find((x) => x.slot === i)
    out.push(`  light ${i}: ${h ? line(h.record, now) : "free"}`)
  }
  const lightWaiters = serveOrder(liveWaiters(env, probe, undefined, "light"))
  out.push(lightWaiters.length === 0 ? "  waiting: none" : `  waiting (served in this order):`)
  lightWaiters.forEach((w, i) => {
    out.push(`    ${i + 1}. ${line(w.record, now)}`)
  })
  for (const [l, title] of [
    [
      "native",
      "iOS build lock (xcodebuild, simulator; one at a time plus one isolated landing overflow with enough free memory)",
    ],
    [
      "native-jvm",
      "JVM build lock (Gradle, emulator; one at a time plus one landing overflow, beside iOS with enough free memory)",
    ],
  ] as const) {
    const lockHolders = liveHolders(env, probe, l)
    out.push(`${title}: ${lockHolders.length > 0 ? "held" : "free"}`)
    for (const h of lockHolders)
      out.push(`  ${l}${h.slot > 0 ? " (landing overflow)" : ""}: ${line(h.record, now)}`)
    const waiters = serveOrder(liveWaiters(env, probe, undefined, l))
    out.push(waiters.length === 0 ? "  waiting: none" : `  waiting (served in this order):`)
    waiters.forEach((w, i) => {
      out.push(`    ${i + 1}. ${line(w.record, now)}`)
    })
  }
  const deviceHolders = liveHolders(env, probe, "device")
  const running = opts.devices !== undefined ? opts.devices : readDevices(opts.platform)
  out.push(
    `device lock (one running simulator or emulator on the machine, declared or not): ${deviceHolders.length > 0 ? "held" : running && running.length > 0 ? "HELD by an undeclared device" : "free"}`,
  )
  for (const h of deviceHolders) out.push(`  device: ${line(h.record, now)}`)
  out.push(
    running === null
      ? "  devices running: unreadable"
      : `  devices running: ${running.length === 0 ? "none" : running.map(deviceText).join("; ")}`,
  )
  const deviceWaiters = serveOrder(liveWaiters(env, probe, undefined, "device"))
  out.push(deviceWaiters.length === 0 ? "  waiting: none" : `  waiting (served in this order):`)
  deviceWaiters.forEach((w, i) => {
    out.push(`    ${i + 1}. ${line(w.record, now)}`)
  })
  return out.join("\n")
}

// ---------------------------------------------------------------------------
// Acquire / release

function ticketName(ms: number, pid: number, lane: Lane): string {
  return `${laneFiles(lane).ticket}${String(ms).padStart(15, "0")}-${String(pid).padStart(10, "0")}.wait`
}

/**
 * Waits for a slot, then returns a handle that releases it on `release()` and
 * (unless installExitHandlers is false) on exit, SIGINT and SIGTERM.
 *
 * Throws when TEST_LOCK_WAIT_SEC elapses without a slot: a timeout is a real
 * condition worth reporting, not something to run through.
 */
export async function acquireSlot(opts: AcquireOptions): Promise<TestLock> {
  const env = opts.env ?? process.env
  const log = opts.log ?? ((m: string) => console.log(m))
  const now = opts.now ?? (() => Date.now())
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const probe = resolveProbe(opts)
  const loadAvg = opts.loadAvg ?? (() => os.loadavg()[0] ?? 0)
  const cpuIdle = opts.cpuIdle ?? cpuIdleSampler()
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS
  const logEveryMs = opts.logEveryMs ?? DEFAULT_LOG_EVERY_MS
  const waitSecRaw = Number(env.TEST_LOCK_WAIT_SEC)
  const waitMs =
    (Number.isFinite(waitSecRaw) && waitSecRaw >= 0 && env.TEST_LOCK_WAIT_SEC !== ""
      ? waitSecRaw
      : DEFAULT_WAIT_SEC) * 1000
  const pid = opts.pid ?? process.pid
  const install = opts.installExitHandlers ?? true
  const lane: Lane = opts.lane ?? "heavy"
  const files = laneFiles(lane)
  const slots = laneSlotCount(lane, env)
  const starve = starveMs(env)
  const gate = maxLoad(env, opts.platform)
  const minIdle = minIdlePct(env)
  const maxSwap = maxSwapMb(env, opts.platform)
  // A native lock is its job's capacity (no slot is taken beside it), so it has the slots' memory gate;
  // the JVM lock a higher one, since it may run beside an iOS build.
  const minFree =
    lane === "native-jvm"
      ? Math.max(minFreeMb(env, opts.platform), nativeJvmMinFreeMb(env))
      : minFreeMb(env, opts.platform)
  const memGated = minFree > 0 || maxSwap > 0
  // A landing's overflow on the iOS lock needs room for a second iOS build (the JVM lane's minFree has it).
  const overflowMinFree = lane === "native" ? Math.max(minFree, nativeIosMinFreeMb(env)) : minFree
  const jobs = machineJobs(env)
  const memory = opts.memory ?? memorySampler(() => readMemory(opts.platform))
  const devices = opts.devices ?? (() => readDevices(opts.platform))
  const reuses = opts.reuses ?? []
  let memUnreadableLogged = false
  cpuIdle()

  if (env.TEST_LOCK_SKIP === "1") {
    log("")
    log("!! TEST_LOCK_SKIP=1 : the machine wide slots are BYPASSED.")
    log("!! Each run sizes its workers from its share of RAM; running more jobs")
    log("!! than there are slots can exhaust RAM and overload the machine.")
    log("")
    return { path: null, slot: -1, slots, bypassed: true, inherited: false, release() {} }
  }

  // A slot leased to a process above us (a CI job's runner, a wrapper that
  // spawned us) already accounts for this work.
  if (opts.pid === undefined) {
    const above = new Set(probe.ancestors())
    const mine = (h: SlotHolder) => h.record.pid === pid || above.has(h.record.pid)
    // One lock order: a native lock, then the device. A device holder waiting for a native lock that
    // a native holder keeps while it waits for the device is a deadlock.
    if (
      isNativeLane(lane) &&
      liveHolders(env, probe, "device").some(mine) &&
      !liveHolders(env, probe, lane).some(mine)
    )
      throw new Error(
        `machine slots: lock order: this job holds the device lock and asks for ${laneLabel(lane, 0)}. Take the native lock first, then the device (acquireNativeLock with device: true, or ops/slot.ts --native-ios|--native-jvm --device, does both in that order)`,
      )
    // A native lock held by this process or one above it is the job's capacity: a slot asked for
    // inside it (slot.ts --native, with-test-lock.ts --slot-only --native) is covered by the lock.
    if (!isLockLane(lane)) {
      const native = (["native", "native-jvm"] as const)
        .flatMap((l) => liveHolders(env, probe, l))
        .find((h) => h.record.pid === pid || above.has(h.record.pid))
      if (native)
        return { path: null, slot: -1, slots, bypassed: false, inherited: true, release() {} }
    }
    if (above.size > 0) {
      // Either slot lane: a tsgo step inside a suite's tree is inside that suite's slot.
      // The native lock covers only a nested native acquire, never a slot.
      const covering = (isLockLane(lane) ? [lane] : LANES)
        .flatMap((l) => liveHolders(env, probe, l))
        .find((h) => above.has(h.record.pid))
      if (covering) {
        return {
          path: null,
          slot: covering.slot,
          slots,
          bypassed: false,
          inherited: true,
          release() {},
        }
      }
    }
  }

  const dir = slotDir(env)
  fs.mkdirSync(dir, { recursive: true })
  const procStart = probe.startTime(pid)
  const record: LockRecord = {
    pid,
    startedAt: new Date(now()).toISOString(),
    cmd: opts.cmd,
    ...(opts.ns ? { ns: opts.ns } : {}),
    ...(procStart ? { procStart } : {}),
    cwd: process.cwd(),
    ...(slotPriority(env) === "land" ? { priority: "land" as const } : {}),
  }

  // Take a ticket: our place in the queue.
  let ticket = ""
  for (let ms = now(); ; ms++) {
    ticket = path.join(dir, ticketName(ms, pid, lane))
    if (tryCreate(ticket, record)) break
  }
  const dropTicket = releaser(ticket, pid, false)
  const onExit = () => dropTicket()
  if (install) process.on("exit", onExit)

  const start = now()
  let lastLogged = start - logEveryMs
  // Time held back by a machine reservation: it does not count toward the wait limit or starvation.
  let reservedMs = 0
  let lastPoll = start
  let loggedWaiting = false
  let ancestors: readonly number[] | null = null
  try {
    for (;;) {
      const pollAt = now()
      const queue = liveWaiters(env, probe, ticket, lane)
      // A machine reservation holds every new heavy and native job but the reserving run's own,
      // and those take the free slots ahead of the queue. The light lane is never held.
      // The device lock is taken under a native lock, which the reservation already admitted.
      const resv =
        lane === "light" || lane === "device" ? null : machineReservation(env, probe, pollAt)
      let resvAdmits = false
      if (resv) {
        if (ancestors === null) ancestors = opts.pid === undefined ? probe.ancestors() : []
        resvAdmits = reservationAdmits(resv, { pid, ancestors, env })
        if (resvAdmits && record.reservation !== resv.id) {
          record.reservation = resv.id
          fs.writeFileSync(ticket, JSON.stringify(record))
        }
      }
      // Landing checks are served first (serveOrder); the reservation's own jobs before anyone.
      const ordered = serveOrder(
        resv && resvAdmits
          ? queue.filter((w) => w.file === ticket || w.record.reservation === resv.id)
          : queue,
      )
      const position = Math.max(
        0,
        ordered.findIndex((w) => w.file === ticket),
      )

      // A live holder of the old exclusive lock is a run this semaphore cannot
      // see the size of: count it as one slot. Never touch its file.
      const legacy = readRecord(legacyLockPath(env))
      const legacyHeld =
        lane === "heavy" && legacy !== null && legacy.pid !== pid && holderAlive(legacy, probe)
      // The heavy lane shares the machine's job budget with the native locks in use (held or waited
      // for), never under one slot: a landing's tests always have one.
      // A native build started by older slot code holds a heavy slot beside its lock (a worktree or
      // submodule that predates the shared budget): it counts once, as its native lock.
      const nativePids =
        jobs === null
          ? new Set<number>()
          : new Set(
              (["native", "native-jvm"] as const).flatMap((l) =>
                liveHolders(env, probe, l).map((h) => h.record.pid),
              ),
            )
      const nativeBusy =
        lane === "heavy" && jobs !== null
          ? (["native", "native-jvm"] as const).filter(
              (l) =>
                liveHolders(env, probe, l).length > 0 ||
                liveWaiters(env, probe, undefined, l).length > 0,
            ).length
          : 0
      const capacity = Math.max(
        1,
        Math.min(slots - (legacyHeld ? 1 : 0), jobs === null ? slots : jobs - nativeBusy),
      )
      const holding = liveHolders(env, probe, lane)
      const held = new Set(holding.map((h) => h.slot))
      const counted = holding.filter(
        (h) => lane !== "heavy" || !nativePids.has(h.record.pid),
      ).length
      // A landing's Gradle check, or its isolated iOS check, may hold its native lock beside ONE
      // non-land holder (see the header): one overflow at most per lock, never beside another
      // landing, never for a device job or an iOS command sharing DerivedData or a simulator.
      const overflowBeside =
        isNativeLane(lane) &&
        record.priority === "land" &&
        holding.length === 1 &&
        holding[0]?.record.priority !== "land" &&
        (lane === "native-jvm" ? jvmOverflowEligible(record.cmd) : iosOverflowEligible(record.cmd))
          ? holding[0]
          : undefined
      const laneCapacity = capacity + (overflowBeside ? 1 : 0)
      // Capacity counts holders, whatever their index (a holder sized for more slots may sit above it).
      const free: number[] = []
      for (let i = 0; free.length < laneCapacity - counted; i++) if (!held.has(i)) free.push(i)
      // A native job starts only while the heavy holders and the other native lock leave room in the
      // machine's job budget.
      const machineFull =
        isNativeLane(lane) && jobs !== null
          ? (() => {
              const heavy = liveHolders(env, probe, "heavy").filter(
                (h) => !nativePids.has(h.record.pid),
              ).length
              const other = liveHolders(
                env,
                probe,
                lane === "native" ? "native-jvm" : "native",
              ).length
              // The heavy lane's one guaranteed slot is never a reason to starve a native build: a
              // budget under (one heavy + the native builds) counts as that much.
              const limit = Math.max(jobs, 1 + other + 1)
              return heavy + other >= limit
                ? `the machine's job budget is full (${heavy} heavy slot(s) and ${other} other native build(s) of LIAISON_MACHINE_JOBS ${jobs})`
                : null
            })()
          : null

      const load = loadAvg()
      const idle = cpuIdle()
      // Memory is read only when a gate is on (an overflow always has one), and once per poll.
      const sample = (memGated || overflowBeside) && position < free.length ? memory() : null
      if (memGated && position < free.length && sample === null && !memUnreadableLogged) {
        memUnreadableLogged = true
        log(
          "machine slots: available memory is unreadable here; the memory gate does not hold this job",
        )
      }
      const memHold = memoryHold(sample, overflowBeside ? overflowMinFree : minFree, maxSwap)
      // The device lock is free: a device nobody declared still holds it (read once per poll, on our turn).
      const devHold =
        lane === "device" && position < free.length ? deviceHold(devices(), reuses) : null
      if (resv && !resvAdmits) reservedMs += pollAt - lastPoll
      lastPoll = pollAt
      const waited = now() - start - reservedMs
      // FIFO: the first `free.length` waiters may claim; the rest wait their turn.
      const gated: GateDecision | null =
        resv && !resvAdmits
          ? { admit: false, reasons: [reservationText(resv, pollAt)], starved: false }
          : machineFull !== null && position < free.length
            ? { admit: false, reasons: [machineFull], starved: false }
            : devHold !== null
              ? { admit: false, reasons: [devHold], starved: false }
              : overflowBeside && position < free.length && sample === null
                ? {
                    admit: false,
                    reasons: [
                      `available memory is unreadable: a landing's check runs beside ${lane === "native" ? "an iOS build only with LIAISON_NATIVE_IOS_MIN_FREE_MB" : "a JVM build only with LIAISON_NATIVE_JVM_MIN_FREE_MB"} measured free`,
                    ],
                    starved: false,
                  }
                : null
      const decision: GateDecision =
        gated ??
        gateDecision({
          lane,
          position,
          freeSlots: free.length,
          load,
          maxLoad: gate,
          idlePct: idle,
          minIdlePct: minIdle,
          waitedMs: waited,
          starveMs: starve,
          memHold,
          priority: record.priority === "land",
        })
      if (decision.admit) {
        for (const i of free) {
          const file = path.join(dir, `${files.slot}${i}.lock`)
          if (claimOnce(file, record, probe, log) === null) {
            if (decision.starved)
              log(
                `machine slots: load ${load.toFixed(1)} is over the gate ${gate}, but this job waited ${Math.round(waited / 1000)}s with a slot free and memory fine: it takes ${lane === "light" ? "light " : ""}slot ${i}`,
              )
            if (overflowBeside)
              log(
                `machine slots: this landing check takes the ${lane === "native" ? "iOS" : "JVM"} build lock as an overflow holder beside ${lineBody(overflowBeside.record, now())} (available memory ${Math.round(sample?.availableMb ?? 0)} MB)`,
              )
            // The queue wait, for whoever reads this job's log (the landing watchdog reports it).
            if (loggedWaiting)
              log(
                `machine slots: acquired ${laneLabel(lane, i)} after ${Math.round((now() - start) / 1000)}s waiting`,
              )
            dropTicket()
            if (install) process.off("exit", onExit)
            return {
              path: file,
              slot: i,
              slots,
              bypassed: false,
              inherited: false,
              release: releaser(file, pid, install),
            }
          }
        }
      }

      const holders = describeSlots(env, probe)
      const why =
        decision.reasons.length > 0
          ? decision.reasons.join("; ")
          : `${laneHeldText(lane, free.length, capacity)}${position > 0 ? `, ${position} waiter(s) ahead` : ""}`
      if (waited >= waitMs) {
        throw new Error(
          `machine slots: no slot after ${Math.round(waited / 1000)}s (${why}). Held by:\n  ${holders.join("\n  ") || "nobody"}\nSee \`bun run slots\`. Wait, or set TEST_LOCK_SKIP=1 only if you are certain the holders are not running.`,
        )
      }
      if (now() - lastLogged >= logEveryMs) {
        lastLogged = now()
        loggedWaiting = true
        log(
          `machine slots: waiting (${why}), ${Math.round((now() - start) / 1000)}s so far. Held by:\n  ${holders.join("\n  ") || "nobody"}`,
        )
      }
      await sleep(pollMs)
    }
  } finally {
    // On success the ticket is already gone; on a throw it must go too.
    dropTicket()
    if (install) process.off("exit", onExit)
  }
}

/**
 * Waits for the machine-wide native build lock of its kind (iOS: xcodebuild, swift; JVM: Gradle), FIFO,
 * with the slots' stale-holder recovery. It holds no slot: take one after it (with-test-lock.ts
 * --slot-only --native does). A device job (`device: true`, or a command deviceJobOf classifies as one)
 * then takes the device lock too, in that order; the handle releases both.
 */
export async function acquireNativeLock(
  opts: Omit<AcquireOptions, "lane"> & { kind?: "ios" | "jvm"; device?: boolean },
): Promise<TestLock> {
  const { kind, device, ...rest } = opts
  const lock = await acquireSlot({
    ...rest,
    lane: (kind ?? nativeKindOf(opts.cmd)) === "jvm" ? "native-jvm" : "native",
  })
  if (!(device ?? deviceJobOf(opts.cmd))) return lock
  let dev: TestLock
  try {
    dev = await acquireDeviceLock(rest)
  } catch (err) {
    lock.release()
    throw err
  }
  return {
    ...lock,
    release() {
      dev.release()
      lock.release()
    },
  }
}

/**
 * Waits for the machine's one device (a simulator or an emulator): no other device holder and no
 * undeclared device running but the ones this job reuses (`reuses`, plus the UDIDs and -avd its command
 * names and LIAISON_IOS_SIM_UDID). A job that also builds takes its native lock FIRST
 * (acquireNativeLock with device: true). A process below a device holder inherits its device.
 */
export function acquireDeviceLock(opts: Omit<AcquireOptions, "lane">): Promise<TestLock> {
  const env = opts.env ?? process.env
  return acquireSlot({
    ...opts,
    lane: "device",
    reuses: [...new Set([...(opts.reuses ?? []), ...deviceReuses(opts.cmd, env)])],
  })
}

/**
 * Runs a preflight step while holding `lock`; when it fails (throws, or
 * returns false), releases the slot AT ONCE so a run that cannot start (its
 * infrastructure is down) does not keep a slot others wait for.
 */
export async function releaseOnFailure<T>(
  lock: Pick<TestLock, "release">,
  step: () => T | Promise<T>,
): Promise<T> {
  let result: T
  try {
    result = await step()
  } catch (err) {
    lock.release()
    throw err
  }
  if (result === false) lock.release()
  return result
}

/** Removes every slot and ticket held for `pid` (a lease's end). Returns how many. */
export function releaseHeldBy(pid: number, env: NodeJS.ProcessEnv = process.env): number {
  const dir = slotDir(env)
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return 0
  }
  let n = 0
  for (const name of names) {
    if (
      !/^(slot-\d+\.lock|ticket-\d+-\d+\.wait|light-\d+\.lock|light-ticket-\d+-\d+\.wait|native(-jvm)?-\d+\.lock|native(-jvm)?-ticket-\d+-\d+\.wait|device-\d+\.lock|device-ticket-\d+-\d+\.wait)$/.test(
        name,
      )
    )
      continue
    const file = path.join(dir, name)
    if (readRecord(file)?.pid !== pid) continue
    try {
      fs.rmSync(file, { force: true })
      n++
    } catch {
      /* best effort */
    }
  }
  return n
}

/**
 * Which native lock a command needs: Gradle and emulators take the JVM lock; xcodebuild, simulators, swift
 * and anything unrecognised take the iOS lock (an xcodebuild run builds the Kotlin core through Gradle
 * inside the iOS lock, in its own tree).
 */
export function nativeKindOf(cmd: string | undefined): "ios" | "jvm" {
  const c = ` ${cmd ?? ""} `
  if (/xcodebuild|simctl|ios-simulator|swift (build|test)/.test(c)) return "ios"
  if (/(^|[\s/])(gradlew?|emulator|adb)(\s|$)/.test(c)) return "jvm"
  return "ios"
}
