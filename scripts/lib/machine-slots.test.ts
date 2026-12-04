// SPDX-License-Identifier: FSL-1.1-ALv2

import { afterEach, describe, expect, it } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  acquireDeviceLock,
  acquireNativeLock,
  acquireSlot,
  type DeviceProcess,
  describeSlots,
  deviceHold,
  deviceJobOf,
  deviceReuses,
  formatStatus,
  type GateInput,
  gateDecision,
  iosOverflowEligible,
  isDeadProcessState,
  isLightCommand,
  jvmOverflowEligible,
  lightSlotCount,
  liveHolders,
  liveWaiters,
  localDate,
  type MemorySample,
  machineJobs,
  machineReservation,
  maxLoad,
  maxSwapMb,
  memoryHold,
  memorySampler,
  minFreeMb,
  minIdlePct,
  nativeIosMinFreeMb,
  nativeKindOf,
  type ProcessProbe,
  parseDarwinSysctl,
  parseDevices,
  parseMeminfo,
  readMemory,
  realProbe,
  releaseHeldBy,
  releaseOnFailure,
  reservationSchedulePath,
  reserveMachine,
  scheduledWindow,
  serveOrder,
  setReservationSchedule,
  slotDir,
  starveMs,
} from "./machine-slots"

const created: string[] = []

function freshEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "machine-slots-"))
  created.push(dir)
  return {
    TEST_SLOT_DIR: path.join(dir, "slots"),
    TEST_LOCK_PATH: path.join(dir, "legacy.lock"),
    LIAISON_SLOT_MAX_LOAD: "off",
    LIAISON_SLOT_MIN_IDLE: "off",
    LIAISON_SLOT_MIN_FREE_MB: "off",
    // The default light count follows the machine's RAM: pin it.
    LIAISON_LIGHT_SLOTS: "2",
    LIAISON_SLOT_MAX_SWAP_MB: "off",
    LIAISON_SLOT_STARVE_SEC: "off",
    ...extra,
  }
}

afterEach(() => {
  while (created.length > 0) {
    const dir = created.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

/** A fake process table: pid -> start stamp. Absent = not running. */
function fakeProcs(initial: Record<number, string>, ancestors: number[] = []) {
  const table = new Map<number, string>(Object.entries(initial).map(([k, v]) => [Number(k), v]))
  const probe: ProcessProbe = {
    isAlive: (pid) => table.has(pid),
    startTime: (pid) => table.get(pid) ?? null,
    ancestors: () => ancestors,
  }
  return { table, probe }
}

/** A fake clock whose sleep advances time and runs a hook (the world moving on). */
function fakeClock(onTick: (t: number) => void = () => {}) {
  let t = 1_000_000
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms
      onTick(t)
      // Yield to timers and the other acquirers, as a real sleep would.
      await new Promise((r) => setImmediate(r))
    },
  }
}

// No real simulator or emulator is read in a test: the device lock sees the devices a test gives it.
const quiet = {
  log: () => {},
  installExitHandlers: false,
  pollMs: 1_000,
  devices: () => [],
} as const

describe("zombie holders", () => {
  it("treats a zombie or dead process state as not alive", () => {
    expect(isDeadProcessState("Z")).toBe(true)
    expect(isDeadProcessState("Z+")).toBe(true)
    expect(isDeadProcessState("X")).toBe(true)
    expect(isDeadProcessState("S+")).toBe(false)
    expect(isDeadProcessState("R")).toBe(false)
    expect(isDeadProcessState(null)).toBe(false)
  })

  it("reports a finished child as not alive, reaped or zombie", async () => {
    const { spawn } = await import("node:child_process")
    const { realProbe } = await import("./machine-slots")
    // A child that exits while its parent does not wait for it stays a zombie.
    const child = spawn("sh", ["-c", "exit 0"], { stdio: "ignore" })
    const pid = child.pid as number
    await new Promise((r) => setTimeout(r, 300))
    expect(realProbe.isAlive(pid)).toBe(false)
    expect(realProbe.isAlive(process.pid)).toBe(true)
  })
})

describe("start-time stamping", () => {
  it("records the holder's process start time", async () => {
    const env = freshEnv()
    const { probe } = fakeProcs({ 10: "boot-a 09:00" })
    const lock = await acquireSlot({ cmd: "x", env, pid: 10, probe, ...quiet })
    const rec = JSON.parse(fs.readFileSync(lock.path as string, "utf8"))
    expect(rec.procStart).toBe("boot-a 09:00")
    expect(rec.cwd).toBe(process.cwd())
    lock.release()
  })

  it("treats a dead holder as free", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1" })
    const procs = fakeProcs({ 10: "s10", 20: "s20" })
    await acquireSlot({ cmd: "gone", env, pid: 10, probe: procs.probe, ...quiet })
    procs.table.delete(10)
    const b = await acquireSlot({ cmd: "next", env, pid: 20, probe: procs.probe, ...quiet })
    expect(b.slot).toBe(0)
    b.release()
  })

  it("treats a REUSED pid (same pid, another start time) as free", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 10: "before-reboot", 20: "s20" })
    await acquireSlot({ cmd: "old", env, pid: 10, probe: procs.probe, ...quiet })
    // Same pid, still "alive", but a different process now.
    procs.table.set(10, "after-reboot")
    const b = await acquireSlot({ cmd: "new", env, pid: 20, probe: procs.probe, ...quiet })
    expect(b.slot).toBe(0)
    expect(JSON.parse(fs.readFileSync(b.path as string, "utf8")).cmd).toBe("new")
    b.release()
  })

  it("keeps a live holder with a matching start time", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 10: "s10", 20: "s20" })
    const a = await acquireSlot({ cmd: "a", env, pid: 10, probe: procs.probe, ...quiet })
    await expect(
      acquireSlot({ cmd: "b", env, pid: 20, probe: procs.probe, ...quiet }),
    ).rejects.toThrow(/slot 0: pid 10/)
    a.release()
  })

  it("the real probe stamps this process and sees its parent as an ancestor", () => {
    expect(realProbe.startTime(process.pid)).toBeTruthy()
    expect(realProbe.startTime(process.pid)).toBe(realProbe.startTime(process.pid))
    expect(realProbe.ancestors()[0]).toBe(process.ppid)
  })
})

describe("FIFO tickets", () => {
  it("serves waiters in arrival order, not polling luck", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1" })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3", 4: "s4" })
    const holder = await acquireSlot({ cmd: "h", env, pid: 1, probe: procs.probe, ...quiet })
    const order: number[] = []
    const clock = fakeClock()
    const waiter = (pid: number, now: () => number) =>
      acquireSlot({
        cmd: `w${pid}`,
        env,
        pid,
        probe: procs.probe,
        now,
        sleep: clock.sleep,
        ...quiet,
      }).then((lock) => {
        order.push(pid)
        // Hold briefly, then hand over.
        setTimeout(() => lock.release(), 0)
        return lock
      })
    // Arrivals at distinct times: 3 first, then 2, then 4.
    const w3 = waiter(3, () => clock.now())
    await Promise.resolve()
    const w2 = waiter(2, () => clock.now() + 1)
    await Promise.resolve()
    const w4 = waiter(4, () => clock.now() + 2)
    await new Promise((r) => setTimeout(r, 5))
    holder.release()
    await Promise.all([w3, w2, w4])
    expect(order).toEqual([3, 2, 4])
  })

  it("drops a dead waiter's ticket so the queue moves on", async () => {
    const env = freshEnv()
    const procs = fakeProcs({ 5: "s5" })
    fs.mkdirSync(slotDir(env), { recursive: true })
    const ghost = path.join(
      slotDir(env),
      `ticket-${"1".padStart(15, "0")}-${"9".padStart(10, "0")}.wait`,
    )
    fs.writeFileSync(ghost, JSON.stringify({ pid: 9, startedAt: "", cmd: "ghost" }))
    const lock = await acquireSlot({ cmd: "a", env, pid: 5, probe: procs.probe, ...quiet })
    expect(lock.slot).toBe(0)
    expect(fs.existsSync(ghost)).toBe(false)
    lock.release()
  })

  it("removes its own ticket when it gets a slot and when it gives up", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const a = await acquireSlot({ cmd: "a", env, pid: 1, probe: procs.probe, ...quiet })
    expect(liveWaiters(env, procs.probe)).toEqual([])
    await expect(
      acquireSlot({ cmd: "b", env, pid: 2, probe: procs.probe, ...quiet }),
    ).rejects.toThrow()
    expect(liveWaiters(env, procs.probe)).toEqual([])
    a.release()
  })
})

describe("load gate", () => {
  it("defaults to 1.5x the core count on macOS, off elsewhere, and honours LIAISON_SLOT_MAX_LOAD", () => {
    expect(maxLoad({}, "darwin", 10)).toBe(15)
    expect(maxLoad({}, "darwin", 8)).toBe(12)
    expect(maxLoad({}, "darwin", 0)).toBe(1)
    expect(maxLoad({}, "linux")).toBe(0)
    expect(maxLoad({ LIAISON_SLOT_MAX_LOAD: "12" }, "darwin")).toBe(12)
    expect(maxLoad({ LIAISON_SLOT_MAX_LOAD: "6" }, "linux")).toBe(6)
    expect(maxLoad({ LIAISON_SLOT_MAX_LOAD: "off" }, "darwin")).toBe(0)
    expect(maxLoad({ LIAISON_SLOT_MAX_LOAD: "0" }, "darwin")).toBe(0)
  })

  it("holds a new job back while the load is at or above the gate, even with a free slot", async () => {
    const env = freshEnv({ LIAISON_SLOT_MAX_LOAD: "8" })
    const procs = fakeProcs({ 1: "s1" })
    let load = 20
    const lines: string[] = []
    const clock = fakeClock((t) => {
      if (t >= 1_000_000 + 5_000) load = 7.5
    })
    const lock = await acquireSlot({
      cmd: "a",
      env,
      pid: 1,
      probe: procs.probe,
      loadAvg: () => load,
      ...clock,
      ...quiet,
      log: (m) => lines.push(m),
      logEveryMs: 1,
    })
    expect(clock.now() - 1_000_000).toBeGreaterThanOrEqual(5_000)
    expect(lines.join("\n")).toContain("load 20.0 is at or above LIAISON_SLOT_MAX_LOAD 8")
    lock.release()
  })

  it("lets a job start over the load gate when the CPUs are idle (load from disk waits)", async () => {
    const env = freshEnv({ LIAISON_SLOT_MAX_LOAD: "8", LIAISON_SLOT_MIN_IDLE: "25" })
    const procs = fakeProcs({ 1: "s1" })
    const lock = await acquireSlot({
      cmd: "a",
      env,
      pid: 1,
      probe: procs.probe,
      loadAvg: () => 20,
      cpuIdle: () => 60,
      ...quiet,
    })
    expect(lock.bypassed).toBe(false)
    lock.release()
  })

  it("holds a job back over the gate while the CPUs are busy, and says how busy", async () => {
    const env = freshEnv({
      LIAISON_SLOT_MAX_LOAD: "8",
      LIAISON_SLOT_MIN_IDLE: "25",
      TEST_LOCK_WAIT_SEC: "0",
    })
    const procs = fakeProcs({ 1: "s1" })
    await expect(
      acquireSlot({
        cmd: "a",
        env,
        pid: 1,
        probe: procs.probe,
        loadAvg: () => 20,
        cpuIdle: () => 3,
        ...quiet,
      }),
    ).rejects.toThrow(
      /load 20.0 is at or above LIAISON_SLOT_MAX_LOAD 8 and the CPUs are busy \(3% idle\)/,
    )
  })

  it("reads LIAISON_SLOT_MIN_IDLE: a percentage, 25 by default, off to let the load alone decide", () => {
    expect(minIdlePct({})).toBe(25)
    expect(minIdlePct({ LIAISON_SLOT_MIN_IDLE: "40" })).toBe(40)
    expect(minIdlePct({ LIAISON_SLOT_MIN_IDLE: "off" })).toBeNull()
    expect(minIdlePct({ LIAISON_SLOT_MIN_IDLE: "abc" })).toBe(25)
  })

  it("applies at acquire only: a holder keeps its slot whatever the load does after", async () => {
    const env = freshEnv({ LIAISON_SLOT_MAX_LOAD: "8", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    let load = 1
    const a = await acquireSlot({
      cmd: "a",
      env,
      pid: 1,
      probe: procs.probe,
      loadAvg: () => load,
      ...quiet,
    })
    load = 50
    // The holder's record is untouched; only the newcomer is held back.
    expect(fs.existsSync(a.path as string)).toBe(true)
    await expect(
      acquireSlot({ cmd: "b", env, pid: 2, probe: procs.probe, loadAvg: () => load, ...quiet }),
    ).rejects.toThrow(/load 50.0/)
    expect(JSON.parse(fs.readFileSync(a.path as string, "utf8")).pid).toBe(1)
    a.release()
  })
})

describe("memory gate", () => {
  it("defaults to 1024 MB free and 4096 MB swap on macOS, off elsewhere, and honours the variables", () => {
    expect(minFreeMb({}, "darwin")).toBe(1024)
    expect(maxSwapMb({}, "darwin")).toBe(4096)
    expect(minFreeMb({}, "linux")).toBe(0)
    expect(maxSwapMb({}, "linux")).toBe(0)
    expect(minFreeMb({ LIAISON_SLOT_MIN_FREE_MB: "2048" }, "linux")).toBe(2048)
    expect(maxSwapMb({ LIAISON_SLOT_MAX_SWAP_MB: "512" }, "darwin")).toBe(512)
    expect(minFreeMb({ LIAISON_SLOT_MIN_FREE_MB: "off" }, "darwin")).toBe(0)
    expect(maxSwapMb({ LIAISON_SLOT_MAX_SWAP_MB: "0" }, "darwin")).toBe(0)
  })

  it("reads macOS sysctl output and /proc/meminfo", () => {
    const mac = parseDarwinSysctl(
      "16384\n4381\n24327\n188357\n4387\ntotal = 3072.00M  used = 1388.69M  free = 1683.31M  (encrypted)\n",
    )
    expect(Math.round(mac?.availableMb ?? 0)).toBe(
      Math.round(((4381 + 24327 + 188357 + 4387) * 16384) / 1048576),
    )
    expect(mac?.swapUsedMb).toBeCloseTo(1388.69)
    expect(mac?.pressureLevel).toBeUndefined()
    const withPressure = parseDarwinSysctl(
      "16384\n4381\n24327\n188357\n4387\ntotal = 3072.00M  used = 1388.69M  free = 1683.31M  (encrypted)\n2\n",
    )
    expect(withPressure?.pressureLevel).toBe(2)
    expect(parseDarwinSysctl("garbage")).toBeNull()
    const linux = parseMeminfo(
      "MemTotal: 100 kB\nMemAvailable:    2097152 kB\nSwapTotal: 1048576 kB\nSwapFree: 524288 kB\n",
    )
    expect(linux).toEqual({ availableMb: 2048, swapUsedMb: 512 })
  })

  it("the sampler reads once per interval", () => {
    let reads = 0
    let t = 0
    const sample = memorySampler(
      () => ({ availableMb: ++reads, swapUsedMb: 0 }),
      1_000,
      () => t,
    )
    sample()
    sample()
    expect(reads).toBe(1)
    t = 1_000
    sample()
    expect(reads).toBe(2)
  })

  it("holds a newcomer while available memory is low, and lets it in once memory recovers", async () => {
    const env = freshEnv({ LIAISON_SLOT_MIN_FREE_MB: "3072" })
    const procs = fakeProcs({ 1: "s1" })
    let mem: MemorySample = { availableMb: 1500, swapUsedMb: 1400 }
    const lines: string[] = []
    const clock = fakeClock((t) => {
      if (t >= 1_000_000 + 6_000) mem = { availableMb: 5000, swapUsedMb: 1400 }
    })
    const lock = await acquireSlot({
      cmd: "a",
      env,
      pid: 1,
      probe: procs.probe,
      memory: () => mem,
      ...clock,
      ...quiet,
      log: (m) => lines.push(m),
      logEveryMs: 1,
    })
    expect(clock.now() - 1_000_000).toBeGreaterThanOrEqual(6_000)
    expect(lines.join("\n")).toContain(
      "available memory 1500 MB is below LIAISON_SLOT_MIN_FREE_MB 3072 (swap used 1400 MB)",
    )
    lock.release()
  })

  it("holds on the kernel's warn or critical pressure, never at normal", () => {
    // A busy Mac at normal pressure: little free + cached-file memory, most of it reclaimable.
    expect(
      memoryHold({ availableMb: 2500, swapUsedMb: 2000, pressureLevel: 1 }, 1024, 4096),
    ).toBeNull()
    expect(memoryHold({ availableMb: 2500, swapUsedMb: 2000, pressureLevel: 2 }, 1024, 4096)).toBe(
      "macOS memory pressure is warn (available memory 2500 MB, swap used 2000 MB)",
    )
    expect(
      memoryHold({ availableMb: 2500, swapUsedMb: 2000, pressureLevel: 4 }, 1024, 4096),
    ).toContain("is critical")
    // Stale swap under normal pressure holds nothing; under warn it would.
    expect(
      memoryHold({ availableMb: 5000, swapUsedMb: 4800, pressureLevel: 1 }, 1024, 4096),
    ).toBeNull()
    expect(memoryHold({ availableMb: 5000, swapUsedMb: 4800 }, 1024, 4096)).toContain(
      "swap used 4800 MB",
    )
    // The free-memory backstop still holds at normal pressure.
    expect(memoryHold({ availableMb: 800, swapUsedMb: 0, pressureLevel: 1 }, 1024, 4096)).toContain(
      "below LIAISON_SLOT_MIN_FREE_MB 1024",
    )
  })

  it("holds a newcomer while swap in use is above the gate, and names both numbers", async () => {
    const env = freshEnv({ LIAISON_SLOT_MAX_SWAP_MB: "4096", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1" })
    await expect(
      acquireSlot({
        cmd: "a",
        env,
        pid: 1,
        probe: procs.probe,
        memory: () => ({ availableMb: 8000, swapUsedMb: 5000 }),
        ...quiet,
      }),
    ).rejects.toThrow(
      /swap used 5000 MB is above LIAISON_SLOT_MAX_SWAP_MB 4096 \(available memory 8000 MB\)/,
    )
  })

  it("never revokes a holder when memory drops after it started", async () => {
    const env = freshEnv({ LIAISON_SLOT_MIN_FREE_MB: "3072", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    let mem: MemorySample = { availableMb: 9000, swapUsedMb: 0 }
    const a = await acquireSlot({
      cmd: "a",
      env,
      pid: 1,
      probe: procs.probe,
      memory: () => mem,
      ...quiet,
    })
    mem = { availableMb: 200, swapUsedMb: 6000 }
    await expect(
      acquireSlot({ cmd: "b", env, pid: 2, probe: procs.probe, memory: () => mem, ...quiet }),
    ).rejects.toThrow(/available memory 200 MB/)
    expect(JSON.parse(fs.readFileSync(a.path as string, "utf8")).pid).toBe(1)
    a.release()
  })

  it("opt-out: off reads no memory and lets a job start whatever memory says", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1" })
    let reads = 0
    const lock = await acquireSlot({
      cmd: "a",
      env,
      pid: 1,
      probe: procs.probe,
      platform: "darwin",
      memory: () => {
        reads++
        return { availableMb: 10, swapUsedMb: 99_999 }
      },
      ...quiet,
    })
    expect(lock.slot).toBe(0)
    expect(reads).toBe(0)
    lock.release()
  })

  it("an unreadable memory sample does not hold a job back", async () => {
    const env = freshEnv({ LIAISON_SLOT_MIN_FREE_MB: "3072", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1" })
    const lines: string[] = []
    const lock = await acquireSlot({
      cmd: "a",
      env,
      pid: 1,
      probe: procs.probe,
      memory: () => null,
      ...quiet,
      log: (m) => lines.push(m),
    })
    expect(lock.slot).toBe(0)
    expect(lines.join("\n")).toContain("memory is unreadable")
    lock.release()
  })

  it("the real reader returns plausible numbers on this machine", async () => {
    const m = readMemory()
    expect(m).not.toBeNull()
    expect(m?.availableMb).toBeGreaterThan(0)
    expect(m?.availableMb).toBeLessThan(os.totalmem() / 1048576 + 1)
    expect(m?.swapUsedMb).toBeGreaterThanOrEqual(0)
  })
})

describe("preflight failure", () => {
  it("releases the slot at once when the preflight throws", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const a = await acquireSlot({ cmd: "a", env, pid: 1, probe: procs.probe, ...quiet })
    await expect(
      releaseOnFailure(a, () => {
        throw new Error("postgres is down")
      }),
    ).rejects.toThrow("postgres is down")
    // The holder (pid 1) is still alive, yet the next job gets the slot now.
    const b = await acquireSlot({ cmd: "b", env, pid: 2, probe: procs.probe, ...quiet })
    expect(b.slot).toBe(0)
    b.release()
  })

  it("releases on a false result and keeps the slot on success", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1" })
    const procs = fakeProcs({ 1: "s1" })
    const a = await acquireSlot({ cmd: "a", env, pid: 1, probe: procs.probe, ...quiet })
    expect(await releaseOnFailure(a, () => true)).toBe(true)
    expect(fs.existsSync(a.path as string)).toBe(true)
    expect(await releaseOnFailure(a, async () => false)).toBe(false)
    expect(fs.existsSync(a.path as string)).toBe(false)
  })
})

describe("leases and ancestors", () => {
  it("a slot leased to an ancestor covers its descendants without a second slot", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 700: "runner-worker" }, [650, 700, 1])
    await acquireSlot({ cmd: "ci job", env, pid: 700, probe: procs.probe, ...quiet })
    const inner = await acquireSlot({ cmd: "bun run typecheck", env, probe: procs.probe, ...quiet })
    expect(inner.inherited).toBe(true)
    expect(inner.path).toBeNull()
  })

  it("releaseHeldBy gives back a lease and leaves other holders alone", async () => {
    const env = freshEnv()
    const procs = fakeProcs({ 700: "w", 800: "x" })
    await acquireSlot({ cmd: "lease", env, pid: 700, probe: procs.probe, ...quiet })
    const other = await acquireSlot({ cmd: "other", env, pid: 800, probe: procs.probe, ...quiet })
    expect(releaseHeldBy(700, env)).toBe(1)
    expect(fs.existsSync(other.path as string)).toBe(true)
    other.release()
  })
})

describe("status", () => {
  it("lists holders with pid, age, cwd and command, waiters in order, and the load", async () => {
    const env = freshEnv({ LIAISON_SLOT_MAX_LOAD: "8" })
    const procs = fakeProcs({ 1: "s1", 9: "s9" })
    const t0 = Date.parse("2026-11-02T10:00:00Z")
    const a = await acquireSlot({
      cmd: "test-run.ts unit",
      env,
      pid: 1,
      probe: procs.probe,
      now: () => t0,
      // The machine's own load and memory must not hold this acquire back.
      loadAvg: () => 1,
      memory: () => ({ availableMb: 8192, swapUsedMb: 0 }),
      ...quiet,
    })
    fs.writeFileSync(
      path.join(slotDir(env), `ticket-${"5".padStart(15, "0")}-${"9".padStart(10, "0")}.wait`),
      JSON.stringify({ pid: 9, startedAt: "2026-11-02T10:04:00Z", cmd: "tsc", cwd: "/w" }),
    )
    const out = formatStatus({
      env,
      probe: procs.probe,
      now: t0 + 600_000,
      load: 3.25,
      memory: { availableMb: 5120.4, swapUsedMb: 1388.7 },
      platform: "darwin",
    })
    expect(out).toContain("1/2 held, load 3.3 (new heavy jobs wait at 8)")
    expect(out).toContain("light lane (tsgo, Biome; memory gate, no load gate): 0/2 held")
    expect(out).toContain("light 0: free")
    expect(out).toContain("memory: available memory 5120 MB, swap used 1389 MB (no memory gate)")
    expect(out).toContain(`slot 0: pid 1, 10m, cwd ${process.cwd()}, test-run.ts unit`)
    expect(out).toContain("slot 1: free")
    expect(out).toContain("1. pid 9, 6m, cwd /w, tsc")
    a.release()
  })
})

const base: GateInput = {
  lane: "heavy",
  position: 0,
  freeSlots: 1,
  load: 2,
  maxLoad: 15,
  idlePct: 10,
  minIdlePct: 25,
  waitedMs: 0,
  starveMs: 600_000,
  memHold: null,
}

describe("gate decision", () => {
  it("admits the head of the queue when a slot is free, the load is under the gate and memory is fine", () => {
    expect(gateDecision(base)).toEqual({ admit: true, reasons: [], starved: false })
  })

  it("keeps FIFO: a waiter behind as many waiters as there are free slots waits, with no gate reason", () => {
    expect(gateDecision({ ...base, position: 1, freeSlots: 1 })).toEqual({
      admit: false,
      reasons: [],
      starved: false,
    })
    expect(gateDecision({ ...base, position: 1, freeSlots: 2 }).admit).toBe(true)
  })

  it("holds a heavy job over the load gate while the CPUs are busy, and names the starvation limit", () => {
    const d = gateDecision({ ...base, load: 16, waitedMs: 60_000 })
    expect(d.admit).toBe(false)
    expect(d.reasons[0]).toContain("load 16.0 is at or above LIAISON_SLOT_MAX_LOAD 15")
    expect(d.reasons[0]).toContain("taken anyway after 600s of waiting")
  })

  it("lets the load through when the CPUs are idle (the load is I/O wait)", () => {
    expect(gateDecision({ ...base, load: 30, idlePct: 60 }).admit).toBe(true)
  })

  it("anti-starvation: a waiter past the limit takes a free slot over the load gate", () => {
    const d = gateDecision({ ...base, load: 30, waitedMs: 600_000 })
    expect(d).toEqual({ admit: true, reasons: [], starved: true })
  })

  it("anti-starvation never overrides memory", () => {
    const d = gateDecision({
      ...base,
      load: 30,
      waitedMs: 3_600_000,
      memHold: "macOS memory pressure is warn",
    })
    expect(d.admit).toBe(false)
    expect(d.starved).toBe(false)
    expect(d.reasons).toEqual(["macOS memory pressure is warn"])
  })

  it("anti-starvation never takes a slot that is not free", () => {
    expect(gateDecision({ ...base, freeSlots: 0, load: 30, waitedMs: 3_600_000 }).admit).toBe(false)
  })

  it("with starvation off, the load gate holds however long the wait", () => {
    const d = gateDecision({ ...base, load: 30, waitedMs: 86_400_000, starveMs: 0 })
    expect(d.admit).toBe(false)
    expect(d.reasons[0]).not.toContain("taken anyway")
  })

  it("the light lane has no load gate but keeps the memory gate", () => {
    expect(gateDecision({ ...base, lane: "light", load: 99 }).admit).toBe(true)
    expect(gateDecision({ ...base, lane: "light", load: 99, memHold: "low" }).admit).toBe(false)
  })

  it("reads LIAISON_SLOT_STARVE_SEC: 600 s by default, off or 0 for never", () => {
    expect(starveMs({})).toBe(600_000)
    expect(starveMs({ LIAISON_SLOT_STARVE_SEC: "120" })).toBe(120_000)
    expect(starveMs({ LIAISON_SLOT_STARVE_SEC: "off" })).toBe(0)
    expect(starveMs({ LIAISON_SLOT_STARVE_SEC: "0" })).toBe(0)
    expect(starveMs({ LIAISON_SLOT_STARVE_SEC: "abc" })).toBe(600_000)
  })
})

describe("anti-starvation in acquire", () => {
  it("a waiter held by other work's load takes a free slot once it has waited the limit", async () => {
    const env = freshEnv({ LIAISON_SLOT_MAX_LOAD: "10", LIAISON_SLOT_STARVE_SEC: "600" })
    const procs = fakeProcs({ 1: "s1" })
    const lines: string[] = []
    const clock = fakeClock()
    const lock = await acquireSlot({
      cmd: "a",
      env,
      pid: 1,
      probe: procs.probe,
      // The 23:14 machine: load 11.2 on 10 cores, from other projects, all along.
      loadAvg: () => 11.2,
      cpuIdle: () => 5,
      ...clock,
      ...quiet,
      pollMs: 30_000,
      log: (m) => lines.push(m),
    })
    expect(clock.now() - 1_000_000).toBeGreaterThanOrEqual(600_000)
    expect(clock.now() - 1_000_000).toBeLessThan(700_000)
    expect(lines.join("\n")).toContain("with a slot free and memory fine: it takes slot 0")
    lock.release()
  })

  it("a starved waiter still waits while memory is short", async () => {
    const env = freshEnv({
      LIAISON_SLOT_MAX_LOAD: "10",
      LIAISON_SLOT_STARVE_SEC: "1",
      LIAISON_SLOT_MIN_FREE_MB: "1024",
      TEST_LOCK_WAIT_SEC: "5",
    })
    const procs = fakeProcs({ 1: "s1" })
    await expect(
      acquireSlot({
        cmd: "a",
        env,
        pid: 1,
        probe: procs.probe,
        loadAvg: () => 30,
        cpuIdle: () => 0,
        memory: () => ({ availableMb: 300, swapUsedMb: 0 }),
        ...fakeClock(),
        ...quiet,
      }),
    ).rejects.toThrow(/available memory 300 MB is below LIAISON_SLOT_MIN_FREE_MB 1024/)
  })

  it("serves starved waiters in FIFO order: the second waits for the first", async () => {
    const env = freshEnv({
      LIAISON_SLOT_MAX_LOAD: "10",
      LIAISON_SLOT_STARVE_SEC: "10",
      LIAISON_TEST_SLOTS: "1",
    })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const order: string[] = []
    const clock = fakeClock()
    const opts = {
      env,
      probe: procs.probe,
      loadAvg: () => 30,
      cpuIdle: () => 0,
      ...clock,
      ...quiet,
    }
    const first = acquireSlot({ ...opts, cmd: "a", pid: 1 }).then((l) => {
      order.push("a")
      return l
    })
    const second = acquireSlot({ ...opts, cmd: "b", pid: 2 }).then((l) => {
      order.push("b")
      return l
    })
    const a = await first
    expect(order).toEqual(["a"])
    a.release()
    const b = await second
    expect(order).toEqual(["a", "b"])
    b.release()
  })
})

describe("light lane", () => {
  it("classifies tsgo and Biome commands as light, tsc and tests as heavy", () => {
    expect(isLightCommand(["bunx", "tsgo", "--noEmit", "-p", "apps/api"])).toBe(true)
    expect(isLightCommand(["node_modules/.bin/tsgo", "-p", "x"])).toBe(true)
    expect(isLightCommand(["bunx", "biome", "check", "."])).toBe(true)
    expect(
      isLightCommand(["bun", "run", "scripts/ci-scope.ts", "typecheck", "--tool", "tsgo"]),
    ).toBe(true)
    expect(isLightCommand(["bunx", "tsc", "--noEmit", "-p", "apps/api"])).toBe(false)
    expect(isLightCommand(["bun", "test", "a.test.ts"])).toBe(false)
    expect(isLightCommand(["bash", "scripts/build-bundled-app.sh", "mail"])).toBe(false)
  })

  it("reads LIAISON_LIGHT_SLOTS, by default 2 capped by RAM", () => {
    expect(lightSlotCount({}, 65536)).toBe(2)
    expect(lightSlotCount({ LIAISON_LIGHT_SLOTS: "3" }, 16384)).toBe(3)
    expect(lightSlotCount({ LIAISON_LIGHT_SLOTS: "0" }, 65536)).toBe(2)
    // The default is capped by RAM: a whole-project tsgo peaks near 7.5 GB.
    expect(lightSlotCount({}, 16384)).toBe(1)
    expect(lightSlotCount({}, 8192)).toBe(1)
  })

  it("a light job starts while both heavy slots are held and heavy waiters queue", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3", 4: "s4" })
    const h1 = await acquireSlot({ cmd: "suite 1", env, pid: 1, probe: procs.probe, ...quiet })
    const h2 = await acquireSlot({ cmd: "suite 2", env, pid: 2, probe: procs.probe, ...quiet })
    // A heavy waiter is queued ahead (its ticket is older than the light job's).
    fs.writeFileSync(
      path.join(slotDir(env), `ticket-${"1".padStart(15, "0")}-${"3".padStart(10, "0")}.wait`),
      JSON.stringify({ pid: 3, startedAt: "", cmd: "suite 3" }),
    )
    const light = await acquireSlot({
      cmd: "tsgo",
      lane: "light",
      env,
      pid: 4,
      probe: procs.probe,
      ...quiet,
    })
    expect(path.basename(light.path as string)).toBe("light-0.lock")
    expect(liveWaiters(env, procs.probe).map((w) => w.record.pid)).toEqual([3])
    light.release()
    h1.release()
    h2.release()
  })

  it("ignores the load gate, keeps the memory gate", async () => {
    const env = freshEnv({
      LIAISON_SLOT_MAX_LOAD: "10",
      LIAISON_SLOT_MIN_FREE_MB: "1024",
      TEST_LOCK_WAIT_SEC: "0",
    })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const ok = await acquireSlot({
      cmd: "tsgo",
      lane: "light",
      env,
      pid: 1,
      probe: procs.probe,
      loadAvg: () => 40,
      cpuIdle: () => 0,
      memory: () => ({ availableMb: 4000, swapUsedMb: 0 }),
      ...quiet,
    })
    expect(ok.slot).toBe(0)
    await expect(
      acquireSlot({
        cmd: "biome",
        lane: "light",
        env,
        pid: 2,
        probe: procs.probe,
        loadAvg: () => 1,
        memory: () => ({ availableMb: 200, swapUsedMb: 0 }),
        ...quiet,
      }),
    ).rejects.toThrow(/available memory 200 MB/)
    ok.release()
  })

  it("has its own FIFO queue and cap", async () => {
    const env = freshEnv({ LIAISON_LIGHT_SLOTS: "1", TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3" })
    const a = await acquireSlot({
      cmd: "a",
      lane: "light",
      env,
      pid: 1,
      probe: procs.probe,
      ...quiet,
    })
    await expect(
      acquireSlot({ cmd: "b", lane: "light", env, pid: 2, probe: procs.probe, ...quiet }),
    ).rejects.toThrow(/all 1 light slots held/)
    // The heavy lane is untouched by the light one.
    const h = await acquireSlot({ cmd: "h", env, pid: 3, probe: procs.probe, ...quiet })
    expect(path.basename(h.path as string)).toBe("slot-0.lock")
    a.release()
    h.release()
  })

  it("frees a dead light holder and releases light files for a lease", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0", LIAISON_LIGHT_SLOTS: "1" })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    await acquireSlot({ cmd: "a", lane: "light", env, pid: 1, probe: procs.probe, ...quiet })
    procs.table.delete(1)
    const b = await acquireSlot({
      cmd: "b",
      lane: "light",
      env,
      pid: 2,
      probe: procs.probe,
      ...quiet,
    })
    expect(b.slot).toBe(0)
    expect(releaseHeldBy(2, env)).toBe(1)
    expect(fs.existsSync(path.join(slotDir(env), "light-0.lock"))).toBe(false)
  })

  it("a job inside a light holder's tree inherits its slot", async () => {
    const env = freshEnv()
    const parent = fakeProcs({ 77: "s77" })
    await acquireSlot({ cmd: "tsgo", lane: "light", env, pid: 77, probe: parent.probe, ...quiet })
    const child = fakeProcs({ 77: "s77" }, [77])
    const lock = await acquireSlot({ cmd: "child", env, probe: child.probe, ...quiet })
    expect(lock.inherited).toBe(true)
    releaseHeldBy(77, env)
  })
})

describe("native build lock", () => {
  it("a second --native holder waits until the first releases, then takes it", async () => {
    const env = freshEnv()
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const first = await acquireNativeLock({
      cmd: "xcodebuild test",
      env,
      pid: 1,
      probe: procs.probe,
      ...quiet,
    })
    expect(path.basename(first.path as string)).toBe("native-0.lock")
    let tick = 0
    const clock = fakeClock(() => {
      tick++
      if (tick === 3) first.release()
    })
    let got = false
    const second = acquireNativeLock({
      cmd: "xcodebuild build",
      env,
      pid: 2,
      probe: procs.probe,
      now: clock.now,
      sleep: clock.sleep,
      ...quiet,
    }).then((l) => {
      got = true
      return l
    })
    await new Promise((r) => setImmediate(r))
    expect(got).toBe(false)
    expect(liveWaiters(env, procs.probe, undefined, "native").map((w) => w.record.pid)).toEqual([2])
    const lock = await second
    expect(tick).toBeGreaterThanOrEqual(3)
    expect(lock.slot).toBe(0)
    expect(liveHolders(env, procs.probe, "native").map((h) => h.record.pid)).toEqual([2])
    lock.release()
  })

  it("is exclusive: a second holder times out naming the native lock", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0", LIAISON_TEST_SLOTS: "4" })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const a = await acquireNativeLock({ cmd: "a", env, pid: 1, probe: procs.probe, ...quiet })
    await expect(
      acquireNativeLock({ cmd: "b", env, pid: 2, probe: procs.probe, ...quiet }),
    ).rejects.toThrow(/iOS build lock held/)
    a.release()
  })

  it("a dead holder frees the lock, and a reused pid reads as free", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3" })
    await acquireNativeLock({ cmd: "a", env, pid: 1, probe: procs.probe, ...quiet })
    procs.table.delete(1)
    const b = await acquireNativeLock({ cmd: "b", env, pid: 2, probe: procs.probe, ...quiet })
    expect(b.slot).toBe(0)
    procs.table.set(2, "reused")
    const c = await acquireNativeLock({ cmd: "c", env, pid: 3, probe: procs.probe, ...quiet })
    expect(readOwner(env)).toBe(3)
    c.release()
  })

  it("takes no machine slot: both heavy slots stay free while it is held", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0" })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3" })
    const n = await acquireNativeLock({
      cmd: "xcodebuild",
      env,
      pid: 1,
      probe: procs.probe,
      ...quiet,
    })
    const h1 = await acquireSlot({ cmd: "h1", env, pid: 2, probe: procs.probe, ...quiet })
    const h2 = await acquireSlot({ cmd: "h2", env, pid: 3, probe: procs.probe, ...quiet })
    expect([h1.slot, h2.slot]).toEqual([0, 1])
    expect(liveHolders(env, procs.probe).map((h) => h.record.pid)).toEqual([2, 3])
    n.release()
    h1.release()
    h2.release()
  })

  it("a native lock is its job's capacity: a slot asked for by its holder or below it is covered", async () => {
    const env = freshEnv({
      TEST_LOCK_WAIT_SEC: "0",
      LIAISON_TEST_SLOTS: "1",
      LIAISON_NATIVE_JVM_MIN_FREE_MB: "0",
    })
    const parent = fakeProcs({ 77: "s77", 78: "s78" })
    await acquireNativeLock({ cmd: "xcodebuild", env, pid: 77, probe: parent.probe, ...quiet })
    await acquireNativeLock({ cmd: "./gradlew test", env, pid: 78, probe: parent.probe, ...quiet })
    // A process below each holder (slot.ts --native's own heavy acquire runs in the holder itself).
    for (const above of [77, 78]) {
      const child = fakeProcs({ 77: "s77", 78: "s78" }, [above])
      for (const lane of ["heavy", "light"] as const) {
        const lock = await acquireSlot({ cmd: "child", lane, env, probe: child.probe, ...quiet })
        expect(lock.inherited).toBe(true)
        expect(lock.path).toBeNull()
      }
    }
    // Two native builds leave the heavy slot free for everyone else.
    const other = fakeProcs({ 77: "s77", 78: "s78", 90: "s90" })
    const test = await acquireSlot({ cmd: "suite", env, pid: 90, probe: other.probe, ...quiet })
    expect(path.basename(test.path as string)).toBe("slot-0.lock")
    test.release()
    releaseHeldBy(77, env)
    expect(releaseHeldBy(78, env)).toBe(1)
  })

  it("a job inside the native holder's tree inherits the native lock", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0" })
    const parent = fakeProcs({ 77: "s77" })
    await acquireNativeLock({ cmd: "outer", env, pid: 77, probe: parent.probe, ...quiet })
    const child = fakeProcs({ 77: "s77" }, [77])
    const lock = await acquireNativeLock({ cmd: "inner", env, probe: child.probe, ...quiet })
    expect(lock.inherited).toBe(true)
    expect(releaseHeldBy(77, env)).toBe(1)
    expect(fs.existsSync(path.join(slotDir(env), "native-0.lock"))).toBe(false)
  })

  it("status shows the native holder and its waiters in order", async () => {
    const env = freshEnv()
    const procs = fakeProcs({ 1: "s1", 9: "s9" })
    const t0 = Date.parse("2026-11-29T10:00:00Z")
    const a = await acquireNativeLock({
      cmd: "xcodebuild test",
      env,
      pid: 1,
      probe: procs.probe,
      now: () => t0,
      ...quiet,
    })
    fs.writeFileSync(
      path.join(
        slotDir(env),
        `native-ticket-${"5".padStart(15, "0")}-${"9".padStart(10, "0")}.wait`,
      ),
      JSON.stringify({
        pid: 9,
        startedAt: "2026-11-29T10:04:00Z",
        cmd: "./gradlew test",
        cwd: "/w",
      }),
    )
    const out = formatStatus({
      env,
      probe: procs.probe,
      now: t0 + 600_000,
      load: 1,
      memory: null,
      platform: "darwin",
    })
    expect(out).toContain(
      "iOS build lock (xcodebuild, simulator; one at a time plus one isolated landing overflow with enough free memory): held",
    )
    expect(out).toContain(`native: pid 1, 10m, cwd ${process.cwd()}, xcodebuild test`)
    expect(out).toMatch(/iOS build lock[\s\S]*1\. pid 9, 6m, cwd \/w, \.\/gradlew test/)
    expect(out).toContain(
      "JVM build lock (Gradle, emulator; one at a time plus one landing overflow, beside iOS with enough free memory): free",
    )
    // The heavy lane's own lines are unchanged.
    expect(out).toContain("machine slots: 0/2 held")
    expect(describeSlots(env, procs.probe)).toContain(
      `iOS build lock: pid 1 (xcodebuild test) since ${new Date(t0).toISOString()}`,
    )
    a.release()
    const free = formatStatus({ env, probe: procs.probe, now: t0, load: 1, memory: null })
    expect(free).toContain(
      "iOS build lock (xcodebuild, simulator; one at a time plus one isolated landing overflow with enough free memory): free",
    )
  })
})

function readOwner(env: NodeJS.ProcessEnv): number | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(slotDir(env), "native-0.lock"), "utf8")).pid
  } catch {
    return undefined
  }
}

describe("native build locks: iOS and JVM", () => {
  it("routes each command to its lock", () => {
    expect(nativeKindOf("timeout 1800 ./gradlew --no-daemon core:jvmTest")).toBe("jvm")
    expect(nativeKindOf("apps/native/gradlew -p apps/native android:testDebugUnitTest")).toBe("jvm")
    expect(nativeKindOf("$ANDROID_HOME/emulator/emulator -avd Pixel")).toBe("jvm")
    expect(nativeKindOf("bun ../../scripts/lib/ios-simulator.ts --exec xcodebuild test")).toBe(
      "ios",
    )
    expect(nativeKindOf("xcrun simctl boot x")).toBe("ios")
    expect(nativeKindOf("swift test --package-path p")).toBe("ios")
    expect(nativeKindOf("something else")).toBe("ios")
  })

  it("a Gradle build does not wait for a running iOS build when memory allows", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0", LIAISON_NATIVE_JVM_MIN_FREE_MB: "6144" })
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const ios = await acquireNativeLock({
      cmd: "xcodebuild test",
      env,
      pid: 1,
      probe: procs.probe,
      ...quiet,
    })
    const jvm = await acquireNativeLock({
      cmd: "./gradlew test",
      env,
      pid: 2,
      probe: procs.probe,
      memory: () => ({ availableMb: 9000, swapUsedMb: 0, pressureLevel: 1 }),
      ...quiet,
    })
    expect(path.basename(ios.path as string)).toBe("native-0.lock")
    expect(path.basename(jvm.path as string)).toBe("native-jvm-0.lock")
    jvm.release()
    ios.release()
  })

  it("a Gradle build waits when free memory is under its gate", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0", LIAISON_NATIVE_JVM_MIN_FREE_MB: "6144" })
    const procs = fakeProcs({ 2: "s2" })
    await expect(
      acquireNativeLock({
        cmd: "./gradlew test",
        env,
        pid: 2,
        probe: procs.probe,
        memory: () => ({ availableMb: 3000, swapUsedMb: 0, pressureLevel: 1 }),
        ...quiet,
      }),
    ).rejects.toThrow(/6144/)
  })
})

describe("machine reservation", () => {
  const blocked = async (p: Promise<unknown>) => {
    let done = false
    p.then(
      () => {
        done = true
      },
      () => {
        done = true
      },
    )
    await new Promise((r) => setTimeout(r, 20))
    return !done
  }

  it("holds a new heavy job of another run and admits the holder's descendants ahead of the queue", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "2" })
    // 10: an unrelated job already running; 20: the reserving run; 21 waits outside it.
    const procs = fakeProcs({ 10: "s10", 20: "s20", 21: "s21" })
    const running = await acquireSlot({
      cmd: "ios ui tests",
      env,
      pid: 10,
      probe: procs.probe,
      ...quiet,
    })
    const r = reserveMachine({
      owner: "nightly",
      etaMs: Date.now() + 3_600_000,
      env,
      pid: 20,
      probe: procs.probe,
      installExitHandlers: false,
    })
    const clock = fakeClock()
    const outsider = acquireSlot({
      cmd: "gradle",
      env,
      pid: 21,
      probe: procs.probe,
      now: clock.now,
      sleep: clock.sleep,
      ...quiet,
    })
    expect(await blocked(outsider)).toBe(true)
    // The run's own suite (a descendant of 20) arrives later and gets the free slot first.
    const childProbe = { ...procs.probe, ancestors: () => [20, 1] }
    const own = await acquireSlot({
      cmd: "suite",
      env,
      probe: childProbe,
      now: () => clock.now() + 5,
      sleep: clock.sleep,
      ...quiet,
    })
    expect(own.slot).toBe(1)
    // The running job was not touched.
    expect(fs.existsSync(running.path as string)).toBe(true)
    own.release()
    running.release()
    expect(await blocked(outsider)).toBe(true)
    r.release()
    const lock = await outsider
    expect(lock.slot).toBe(0)
    lock.release()
  })

  it("tells a held job why and when, and the wait does not count toward the wait limit", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "5" })
    const procs = fakeProcs({ 20: "s20", 21: "s21" })
    const r = reserveMachine({
      owner: "nightly",
      reason: "full suite",
      etaMs: Date.now() + 3_600_000,
      env,
      pid: 20,
      probe: procs.probe,
      installExitHandlers: false,
    })
    const lines: string[] = []
    let ticks = 0
    const clock = fakeClock(() => {
      if (++ticks === 30) r.release()
    })
    const lock = await acquireSlot({
      cmd: "x",
      env,
      pid: 21,
      probe: procs.probe,
      now: clock.now,
      sleep: clock.sleep,
      log: (m) => lines.push(m),
      installExitHandlers: false,
      pollMs: 1_000,
    })
    expect(lock.slot).toBe(0)
    expect(lines.join("\n")).toContain(
      "nightly window: the machine is reserved for the nightly run (full suite)",
    )
    expect(lines.join("\n")).toContain("Running jobs are not touched")
    lock.release()
  })

  it("never holds the light lane", async () => {
    const env = freshEnv()
    const procs = fakeProcs({ 20: "s20", 21: "s21" })
    reserveMachine({
      owner: "nightly",
      etaMs: Date.now() + 60_000,
      env,
      pid: 20,
      probe: procs.probe,
      installExitHandlers: false,
    })
    const lock = await acquireSlot({
      cmd: "tsgo",
      lane: "light",
      env,
      pid: 21,
      probe: procs.probe,
      ...quiet,
    })
    expect(lock.slot).toBe(0)
    lock.release()
  })

  it("holds the native locks and admits a job carrying the reservation id", async () => {
    const env = freshEnv()
    const procs = fakeProcs({ 20: "s20", 21: "s21", 30: "s30" })
    const r = reserveMachine({
      owner: "nightly",
      etaMs: Date.now() + 60_000,
      env,
      pid: 20,
      probe: procs.probe,
      installExitHandlers: false,
    })
    const ios = acquireNativeLock({
      cmd: "xcodebuild test",
      env,
      pid: 21,
      probe: procs.probe,
      ...quiet,
    })
    expect(await blocked(ios)).toBe(true)
    const tagged = await acquireNativeLock({
      cmd: "xcodebuild build",
      env: { ...env, LIAISON_RESERVATION: r.id },
      pid: 30,
      probe: procs.probe,
      ...quiet,
    })
    // The run's own native job takes the lock ahead of the earlier outside waiter.
    expect(tagged.slot).toBe(0)
    tagged.release()
    expect(await blocked(ios)).toBe(true)
    r.release()
    ;(await ios).release()
  })

  it("lapses when its holder dies", () => {
    const env = freshEnv()
    const procs = fakeProcs({ 20: "s20" })
    reserveMachine({
      owner: "nightly",
      etaMs: Date.now() + 60_000,
      env,
      pid: 20,
      probe: procs.probe,
      installExitHandlers: false,
    })
    expect(machineReservation(env, procs.probe)?.pid).toBe(20)
    procs.table.delete(20)
    expect(machineReservation(env, procs.probe)).toBeNull()
  })

  it("a scheduled window holds jobs before the run starts, until the run releases it or the cap passes", () => {
    const env = freshEnv()
    const procs = fakeProcs({ 20: "s20" })
    setReservationSchedule({ owner: "nightly", at: "01:45", maxMinutes: 120, etaMinutes: 60 }, env)
    const at = (h: number, m: number, dayOffset = 0) =>
      new Date(2026, 11, 2 + dayOffset, h, m).getTime()
    expect(machineReservation(env, procs.probe, at(1, 44))).toBeNull()
    const w = machineReservation(env, procs.probe, at(1, 50))
    expect(w?.pid).toBeNull()
    expect(w?.etaMs).toBe(at(2, 45))
    expect(machineReservation(env, procs.probe, at(3, 46))).toBeNull()
    // The run starts, takes over, and releases the window when it ends.
    const r = reserveMachine({
      owner: "nightly",
      etaMs: at(2, 40),
      env,
      pid: 20,
      probe: procs.probe,
      now: () => at(2, 0),
      installExitHandlers: false,
    })
    expect(machineReservation(env, procs.probe, at(2, 1))?.pid).toBe(20)
    r.release()
    expect(machineReservation(env, procs.probe, at(2, 31))).toBeNull()
    const sched = JSON.parse(fs.readFileSync(reservationSchedulePath(env), "utf8"))
    expect(sched.releasedOn).toBe(localDate(new Date(at(1, 45))))
    // The next night's window holds again.
    expect(machineReservation(env, procs.probe, at(1, 50, 1))?.owner).toBe("nightly")
    // Rewriting the same schedule keeps tonight's release.
    setReservationSchedule({ owner: "nightly", at: "01:45", maxMinutes: 120 }, env)
    expect(machineReservation(env, procs.probe, at(2, 31))).toBeNull()
  })

  it("a window that runs past midnight belongs to the day it started", () => {
    const s = { owner: "nightly", at: "23:30", maxMinutes: 90 }
    const w = scheduledWindow(s, new Date(2026, 11, 3, 0, 30).getTime())
    expect(w?.date).toBe("2026-12-02")
    expect(scheduledWindow(s, new Date(2026, 11, 3, 1, 1).getTime())).toBeNull()
  })

  it("shows the reservation in the status", () => {
    const env = freshEnv()
    const procs = fakeProcs({ 20: "s20" })
    reserveMachine({
      owner: "nightly",
      etaMs: Date.now() + 60_000,
      env,
      pid: 20,
      probe: procs.probe,
      installExitHandlers: false,
    })
    const text = formatStatus({ env, probe: procs.probe, load: 0, memory: null })
    expect(text).toContain("RESERVED: nightly window")
    expect(text).toContain("held by pid 20")
  })

  it("refuses a second reservation while the first holder runs", () => {
    const env = freshEnv()
    const procs = fakeProcs({ 20: "s20", 21: "s21" })
    reserveMachine({
      owner: "nightly",
      etaMs: Date.now() + 60_000,
      env,
      pid: 20,
      probe: procs.probe,
      installExitHandlers: false,
    })
    expect(() =>
      reserveMachine({
        owner: "other",
        etaMs: Date.now() + 60_000,
        env,
        pid: 21,
        probe: procs.probe,
        installExitHandlers: false,
      }),
    ).toThrow("already reserved")
  })
})

describe("shared job budget: native locks beside the heavy lane", () => {
  it("reads LIAISON_MACHINE_JOBS, unset by default", () => {
    expect(machineJobs({})).toBeNull()
    expect(machineJobs({ LIAISON_MACHINE_JOBS: "3" })).toBe(3)
    expect(machineJobs({ LIAISON_MACHINE_JOBS: "0" })).toBeNull()
  })

  it("two native builds leave the heavy lane one slot of three, never none", async () => {
    const env = freshEnv({
      TEST_LOCK_WAIT_SEC: "0",
      LIAISON_TEST_SLOTS: "3",
      LIAISON_MACHINE_JOBS: "3",
      LIAISON_NATIVE_JVM_MIN_FREE_MB: "0",
    })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3", 4: "s4" })
    await acquireNativeLock({ cmd: "xcodebuild test", env, pid: 1, probe: procs.probe, ...quiet })
    await acquireNativeLock({ cmd: "./gradlew test", env, pid: 2, probe: procs.probe, ...quiet })
    const land = await acquireSlot({ cmd: "guards", env, pid: 3, probe: procs.probe, ...quiet })
    expect(land.slot).toBe(0)
    await expect(
      acquireSlot({ cmd: "another suite", env, pid: 4, probe: procs.probe, ...quiet }),
    ).rejects.toThrow(/all 1 slots held/)
    // One native build done: two heavy slots.
    releaseHeldBy(2, env)
    const second = await acquireSlot({
      cmd: "another suite",
      env,
      pid: 4,
      probe: procs.probe,
      ...quiet,
    })
    expect(second.slot).toBe(1)
    second.release()
    land.release()
    releaseHeldBy(1, env)
  })

  it("a native build waits while the heavy lane and the other native build fill the budget", async () => {
    const env = freshEnv({
      TEST_LOCK_WAIT_SEC: "0",
      LIAISON_TEST_SLOTS: "3",
      LIAISON_MACHINE_JOBS: "3",
      LIAISON_NATIVE_JVM_MIN_FREE_MB: "0",
    })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3", 4: "s4" })
    await acquireNativeLock({ cmd: "xcodebuild test", env, pid: 1, probe: procs.probe, ...quiet })
    const h2 = await acquireSlot({ cmd: "a", env, pid: 2, probe: procs.probe, ...quiet })
    const h3 = await acquireSlot({ cmd: "b", env, pid: 3, probe: procs.probe, ...quiet })
    await expect(
      acquireNativeLock({ cmd: "./gradlew test", env, pid: 4, probe: procs.probe, ...quiet }),
    ).rejects.toThrow(/job budget is full \(2 heavy slot\(s\) and 1 other native build/)
    h3.release()
    const jvm = await acquireNativeLock({
      cmd: "./gradlew test",
      env,
      pid: 4,
      probe: procs.probe,
      ...quiet,
    })
    expect(path.basename(jvm.path as string)).toBe("native-jvm-0.lock")
    jvm.release()
    h2.release()
    releaseHeldBy(1, env)
  })

  it("a native build of older slot code holding a heavy slot beside its lock counts once", async () => {
    const env = freshEnv({
      TEST_LOCK_WAIT_SEC: "0",
      LIAISON_TEST_SLOTS: "2",
      LIAISON_MACHINE_JOBS: "3",
      LIAISON_NATIVE_JVM_MIN_FREE_MB: "0",
    })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3" })
    // pid 1: the iOS lock and a heavy slot (older code took both); pid 2: the JVM lock alone.
    await acquireNativeLock({ cmd: "xcodebuild test", env, pid: 1, probe: procs.probe, ...quiet })
    await acquireSlot({ cmd: "xcodebuild test", env, pid: 1, probe: procs.probe, ...quiet })
    await acquireNativeLock({ cmd: "./gradlew test", env, pid: 2, probe: procs.probe, ...quiet })
    const land = await acquireSlot({ cmd: "guards", env, pid: 3, probe: procs.probe, ...quiet })
    expect(land.slot).toBe(1)
    land.release()
    releaseHeldBy(1, env)
    releaseHeldBy(2, env)
  })

  it("a native build waiting for room shrinks the heavy lane so it is not starved", async () => {
    const env = freshEnv({
      TEST_LOCK_WAIT_SEC: "0",
      LIAISON_TEST_SLOTS: "3",
      LIAISON_MACHINE_JOBS: "3",
    })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3", 9: "s9" })
    const h1 = await acquireSlot({ cmd: "a", env, pid: 1, probe: procs.probe, ...quiet })
    const h2 = await acquireSlot({ cmd: "b", env, pid: 2, probe: procs.probe, ...quiet })
    // An iOS build waits its turn (a ticket in its lane): the heavy lane now has 3 - 1 = 2 slots, both held.
    fs.writeFileSync(
      path.join(
        slotDir(env),
        `native-ticket-${"5".padStart(15, "0")}-${"9".padStart(10, "0")}.wait`,
      ),
      JSON.stringify({ pid: 9, startedAt: new Date().toISOString(), cmd: "xcodebuild test" }),
    )
    await expect(
      acquireSlot({ cmd: "c", env, pid: 3, probe: procs.probe, ...quiet }),
    ).rejects.toThrow(/all 2 slots held/)
    h1.release()
    h2.release()
  })

  it("the iOS lock now has the memory gate the slot used to give it", async () => {
    const env = freshEnv({ TEST_LOCK_WAIT_SEC: "0", LIAISON_SLOT_MIN_FREE_MB: "1024" })
    const procs = fakeProcs({ 1: "s1" })
    await expect(
      acquireNativeLock({
        cmd: "xcodebuild test",
        env,
        pid: 1,
        probe: procs.probe,
        memory: () => ({ availableMb: 4000, swapUsedMb: 0, pressureLevel: 2 }),
        ...quiet,
      }),
    ).rejects.toThrow(/pressure is warn/)
  })
})

describe("landing priority", () => {
  it("a landing check is not held by the load gate, but memory still holds it", () => {
    const base: GateInput = {
      lane: "heavy",
      position: 0,
      freeSlots: 1,
      load: 40,
      maxLoad: 15,
      idlePct: 5,
      minIdlePct: 25,
      waitedMs: 0,
      starveMs: 600_000,
      memHold: null,
    }
    expect(gateDecision(base).admit).toBe(false)
    expect(gateDecision({ ...base, priority: true }).admit).toBe(true)
    expect(gateDecision({ ...base, priority: true, memHold: "pressure" }).admit).toBe(false)
  })

  it("a landing check is served ahead of earlier waiters, and says how long it waited", async () => {
    const env = freshEnv({ LIAISON_TEST_SLOTS: "1" })
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3" })
    const holder = await acquireSlot({
      cmd: "dev build",
      env,
      pid: 1,
      probe: procs.probe,
      ...quiet,
    })
    const clock = fakeClock()
    const order: number[] = []
    const lines: string[] = []
    const other = acquireSlot({
      cmd: "someone's suite",
      env,
      pid: 2,
      probe: procs.probe,
      now: clock.now,
      sleep: clock.sleep,
      ...quiet,
    }).then((l) => {
      order.push(2)
      return l
    })
    await new Promise((r) => setImmediate(r))
    const land = acquireSlot({
      cmd: "guards",
      env: { ...env, LIAISON_SLOT_PRIORITY: "land" },
      pid: 3,
      probe: procs.probe,
      now: () => clock.now() + 5,
      sleep: clock.sleep,
      ...quiet,
      log: (m: string) => lines.push(m),
    }).then((l) => {
      order.push(3)
      return l
    })
    await new Promise((r) => setTimeout(r, 20))
    const queue = serveOrder(liveWaiters(env, procs.probe))
    expect(queue.map((w) => w.record.pid)).toEqual([3, 2])
    expect(formatStatus({ env, probe: procs.probe, load: 1, memory: null })).toMatch(
      /1\. \[land\] pid 3[\s\S]*2\. pid 2/,
    )
    holder.release()
    const first = await land
    expect(order[0]).toBe(3)
    expect(lines.some((l) => /machine slots: acquired slot 0 after \d+s waiting/.test(l))).toBe(
      true,
    )
    first.release()
    ;(await other).release()
    expect(order).toEqual([3, 2])
  })
})

describe("landing overflow on the JVM build lock", () => {
  const roomy = () => ({ availableMb: 9000, swapUsedMb: 0, pressureLevel: 1 })
  const land = (env: NodeJS.ProcessEnv) => ({ ...env, LIAISON_SLOT_PRIORITY: "land" })
  const jvmEnv = () => freshEnv({ TEST_LOCK_WAIT_SEC: "0", LIAISON_NATIVE_JVM_MIN_FREE_MB: "6144" })

  it("a landing's Gradle check runs beside one long non-land JVM holder, and the status names it", async () => {
    const env = jvmEnv()
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const dev = await acquireNativeLock({
      cmd: "emulator parity gate",
      kind: "jvm",
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    const lines: string[] = []
    const check = await acquireNativeLock({
      cmd: "./gradlew --no-daemon android:testDebugUnitTest core:jvmTest",
      env: land(env),
      pid: 2,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
      log: (m: string) => lines.push(m),
    })
    expect(path.basename(check.path as string)).toBe("native-jvm-1.lock")
    expect(lines.some((l) => /overflow holder beside pid 1/.test(l))).toBe(true)
    expect(formatStatus({ env, probe: procs.probe, load: 1, memory: null })).toMatch(
      /native-jvm: pid 1[\s\S]*native-jvm \(landing overflow\): \[land\] pid 2/,
    )
    expect(
      describeSlots(env, procs.probe).some((l) =>
        l.startsWith("JVM build lock (landing overflow): pid 2"),
      ),
    ).toBe(true)
    check.release()
    dev.release()
  })

  it("never a second overflow, never beside another landing, never for a non-land job", async () => {
    const env = jvmEnv()
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3", 4: "s4" })
    const dev = await acquireNativeLock({
      cmd: "./gradlew assemble",
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    // A non-land job waits for the one lock.
    await expect(
      acquireNativeLock({
        cmd: "./gradlew test",
        env,
        pid: 3,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/JVM build lock held/)
    const first = await acquireNativeLock({
      cmd: "./gradlew core:jvmTest",
      env: land(env),
      pid: 2,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    expect(path.basename(first.path as string)).toBe("native-jvm-1.lock")
    // A second landing check: the lane already has its one overflow.
    await expect(
      acquireNativeLock({
        cmd: "./gradlew core:jvmTest",
        env: land(env),
        pid: 4,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/JVM build lock held/)
    dev.release()
    // The dev holder is gone, a landing holds the lane: another landing does not overflow beside it,
    // and a non-land job does not take the freed slot 0 either.
    await expect(
      acquireNativeLock({
        cmd: "./gradlew core:jvmTest",
        env: land(env),
        pid: 4,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/JVM build lock held/)
    await expect(
      acquireNativeLock({
        cmd: "./gradlew test",
        env,
        pid: 3,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/JVM build lock held/)
    first.release()
  })

  it("needs LIAISON_NATIVE_JVM_MIN_FREE_MB measured free", async () => {
    const env = jvmEnv()
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const dev = await acquireNativeLock({
      cmd: "./gradlew assemble",
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    const ask = (memory: () => MemorySample | null) =>
      acquireNativeLock({
        cmd: "./gradlew core:jvmTest",
        env: land(env),
        pid: 2,
        probe: procs.probe,
        memory,
        ...quiet,
      })
    await expect(
      ask(() => ({ availableMb: 4000, swapUsedMb: 0, pressureLevel: 1 })),
    ).rejects.toThrow(/6144/)
    await expect(ask(() => null)).rejects.toThrow(/unreadable/)
    dev.release()
  })

  it("a device job (emulator, adb, connected tests) never overflows; nor does a shared-state iOS job", async () => {
    expect(
      jvmOverflowEligible("./gradlew --no-daemon android:testDebugUnitTest core:jvmTest"),
    ).toBe(true)
    expect(jvmOverflowEligible("./gradlew connectedDebugAndroidTest")).toBe(false)
    expect(jvmOverflowEligible("$ANDROID_HOME/emulator/emulator -avd Pixel")).toBe(false)
    expect(jvmOverflowEligible("adb install app.apk")).toBe(false)
    const env = jvmEnv()
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3", 4: "s4" })
    const dev = await acquireNativeLock({
      cmd: "./gradlew assemble",
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    await expect(
      acquireNativeLock({
        cmd: "./gradlew connectedDebugAndroidTest",
        env: land(env),
        pid: 2,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/JVM build lock held/)
    const ios = await acquireNativeLock({
      cmd: "xcodebuild test",
      env,
      pid: 3,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    await expect(
      acquireNativeLock({
        cmd: "xcodebuild test",
        env: land(env),
        pid: 4,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/iOS build lock held/)
    ios.release()
    dev.release()
  })
})

describe("landing overflow on the iOS build lock", () => {
  const roomy = () => ({ availableMb: 9000, swapUsedMb: 0, pressureLevel: 1 })
  const land = (env: NodeJS.ProcessEnv) => ({ ...env, LIAISON_SLOT_PRIORITY: "land" })
  const iosEnv = () => freshEnv({ TEST_LOCK_WAIT_SEC: "0", LIAISON_NATIVE_IOS_MIN_FREE_MB: "6144" })
  const isolated =
    "timeout 3600 bun ../../scripts/lib/ios-simulator.ts --fresh --exec xcodebuild test -project ios/Liaison.xcodeproj -scheme Liaison -derivedDataPath /land/run/tree.xcode-derived-data -destination id={udid}"
  const swiftIsolated =
    "timeout 1800 swift test --package-path apps/native/ios/Packages/LiaisonCalls --scratch-path /land/run/tree.swiftpm"

  it("only an isolated iOS command is eligible", () => {
    expect(iosOverflowEligible(isolated)).toBe(true)
    expect(iosOverflowEligible(swiftIsolated)).toBe(true)
    // The default DerivedData, or a shared simulator.
    expect(
      iosOverflowEligible(
        "bun ../../scripts/lib/ios-simulator.ts --exec xcodebuild test -scheme Liaison -destination id={udid}",
      ),
    ).toBe(false)
    expect(
      iosOverflowEligible(
        "bun ../../scripts/lib/ios-simulator.ts --exec xcodebuild test -derivedDataPath /x -destination id={udid}",
      ),
    ).toBe(false)
    expect(
      iosOverflowEligible(
        "bun ../../scripts/lib/ios-simulator.ts --fresh --exec xcodebuild test -scheme Liaison",
      ),
    ).toBe(false)
    expect(iosOverflowEligible("swift test --package-path Packages/LiaisonCalls")).toBe(false)
    expect(iosOverflowEligible("xcrun simctl boot 1234")).toBe(false)
    expect(iosOverflowEligible("/tmp/ios-test.sh")).toBe(false)
    expect(nativeIosMinFreeMb({})).toBe(6144)
    expect(nativeIosMinFreeMb({ LIAISON_NATIVE_IOS_MIN_FREE_MB: "7000" })).toBe(7000)
  })

  it("a landing's isolated iOS check runs beside one dev iOS holder, and the status names it", async () => {
    const env = iosEnv()
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3" })
    const dev = await acquireNativeLock({
      cmd: "/tmp/ios-test.sh test -only-testing:LiaisonUITests",
      kind: "ios",
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    const lines: string[] = []
    const check = await acquireNativeLock({
      cmd: isolated,
      env: land(env),
      pid: 2,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
      log: (m: string) => lines.push(m),
    })
    expect(path.basename(check.path as string)).toBe("native-1.lock")
    expect(
      lines.some((l) => /takes the iOS build lock as an overflow holder beside pid 1/.test(l)),
    ).toBe(true)
    expect(formatStatus({ env, probe: procs.probe, load: 1, memory: null })).toMatch(
      /native: pid 1[\s\S]*native \(landing overflow\): \[land\] pid 2/,
    )
    expect(
      describeSlots(env, procs.probe).some((l) =>
        l.startsWith("iOS build lock (landing overflow): pid 2"),
      ),
    ).toBe(true)
    // The swift test check of the same landing is a second landing overflow: it waits.
    await expect(
      acquireNativeLock({
        cmd: swiftIsolated,
        env: land(env),
        pid: 3,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/iOS build lock held/)
    check.release()
    dev.release()
  })

  it("never for a non-land or shared-state job, never beside a landing, never a second overflow", async () => {
    const env = iosEnv()
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3", 4: "s4" })
    const dev = await acquireNativeLock({
      cmd: "xcodebuild build -scheme Liaison",
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    // Isolated but not a landing's: waits.
    await expect(
      acquireNativeLock({
        cmd: isolated,
        env,
        pid: 3,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/iOS build lock held/)
    // A landing's, but on the default DerivedData and a shared simulator: waits.
    await expect(
      acquireNativeLock({
        cmd: "bun ../../scripts/lib/ios-simulator.ts --exec xcodebuild test -destination id={udid}",
        env: land(env),
        pid: 3,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/iOS build lock held/)
    const first = await acquireNativeLock({
      cmd: isolated,
      env: land(env),
      pid: 2,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    expect(path.basename(first.path as string)).toBe("native-1.lock")
    dev.release()
    // The dev holder is gone, a landing holds the lock: no landing overflows beside it, and a
    // non-land job does not take the freed slot 0 either.
    for (const [pid, e] of [
      [4, land(env)],
      [3, env],
    ] as const)
      await expect(
        acquireNativeLock({
          cmd: isolated,
          env: e,
          pid,
          probe: procs.probe,
          memory: roomy,
          ...quiet,
        }),
      ).rejects.toThrow(/iOS build lock held/)
    first.release()
    // Free again: a landing takes slot 0 the ordinary way.
    const plain = await acquireNativeLock({
      cmd: isolated,
      env: land(env),
      pid: 4,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    expect(path.basename(plain.path as string)).toBe("native-0.lock")
    plain.release()
  })

  it("needs LIAISON_NATIVE_IOS_MIN_FREE_MB measured free; the JVM lock is not affected", async () => {
    const env = iosEnv()
    const procs = fakeProcs({ 1: "s1", 2: "s2", 3: "s3" })
    const dev = await acquireNativeLock({
      cmd: "xcodebuild build",
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    const ask = (memory: () => MemorySample | null) =>
      acquireNativeLock({
        cmd: isolated,
        env: land(env),
        pid: 2,
        probe: procs.probe,
        memory,
        ...quiet,
      })
    await expect(
      ask(() => ({ availableMb: 4000, swapUsedMb: 0, pressureLevel: 1 })),
    ).rejects.toThrow(/6144/)
    await expect(
      ask(() => ({ availableMb: 9000, swapUsedMb: 0, pressureLevel: 2 })),
    ).rejects.toThrow(/pressure is warn/)
    await expect(ask(() => null)).rejects.toThrow(/LIAISON_NATIVE_IOS_MIN_FREE_MB measured free/)
    // A plain (non-overflow) iOS acquire keeps the ordinary gate: 4000 MB is enough with the lock free.
    dev.release()
    const plain = await acquireNativeLock({
      cmd: "xcodebuild build",
      env,
      pid: 3,
      probe: procs.probe,
      memory: () => ({ availableMb: 4000, swapUsedMb: 0, pressureLevel: 1 }),
      ...quiet,
    })
    expect(path.basename(plain.path as string)).toBe("native-0.lock")
    plain.release()
  })
})

describe("the device rule: one running simulator or emulator", () => {
  const roomy = () => ({ availableMb: 9000, swapUsedMb: 0, pressureLevel: 1 })
  const env0 = () =>
    freshEnv({
      TEST_LOCK_WAIT_SEC: "0",
      LIAISON_NATIVE_JVM_MIN_FREE_MB: "6144",
      LIAISON_NATIVE_IOS_MIN_FREE_MB: "6144",
    })
  const sim = (id: string, pid = 900): DeviceProcess => ({ kind: "simulator", pid, id })
  const emu = (id: string, pid = 901): DeviceProcess => ({ kind: "emulator", pid, id })
  const UDID = "0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0"

  it("classifies device commands, whatever lock they name", () => {
    for (const cmd of [
      "bun ops/native-parity-gate.ts --device-step ios --run-dir /r",
      "bun ops/native-parity-gate.ts --device-step android --run-dir /r",
      "timeout 3600 bun ../../scripts/lib/ios-simulator.ts --fresh --exec xcodebuild test -scheme Liaison -destination id={udid}",
      "bun scripts/lib/ios-simulator.ts --exec xcodebuild test-without-building -destination id={udid}",
      "/tmp/x/xcodebuild test -only-testing:LiaisonUITests",
      "xcrun simctl boot 1234",
      "$ANDROID_HOME/emulator/emulator -avd Pixel -no-window",
      "adb install app.apk",
      "./gradlew connectedDebugAndroidTest",
      "bun scripts/test-run.ts native-ios",
    ])
      expect([cmd, deviceJobOf(cmd)]).toEqual([cmd, true])
    for (const cmd of [
      "./gradlew --no-daemon core:jvmTest android:testDebugUnitTest",
      "xcodebuild build-for-testing -destination generic/platform=iOS Simulator",
      "xcodebuild -scheme Liaison build",
      "swift test --package-path p --scratch-path /s",
      "xcrun simctl list devices",
      "bun scripts/lib/ios-simulator.ts",
    ])
      expect([cmd, deviceJobOf(cmd)]).toEqual([cmd, false])
  })

  it("reads simulators and emulators from ps, one per device", () => {
    const ps = [
      `  101 /Library/Developer/PrivateFrameworks/CoreSimulator.framework/Resources/bin/launchd_sim /Users/u/Library/Developer/CoreSimulator/Devices/${UDID.toLowerCase()}/data/var/run/launchd_bootstrap.plist`,
      "  102 /Users/u/Library/Android/sdk/emulator/emulator -avd parity-pixel9 -no-window",
      "  103 /Users/u/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd parity-pixel9 -no-window",
      "  104 /bin/bash -c exec emulator -avd x",
      "  105 bun ops/slot.ts --native-jvm -- adb devices",
      "  106 /opt/launchd_sim_helper something",
    ].join("\n")
    expect(parseDevices(ps)).toEqual([sim(UDID, 101), emu("parity-pixel9", 102)])
    // A qemu that names no AVD and no launcher: still a device.
    expect(parseDevices("  7 /sdk/qemu-system-x86_64 -m 4096")).toEqual([emu("pid 7", 7)])
    expect(parseDevices("  8 /x/launchd_sim")).toEqual([sim("pid 8", 8)])
  })

  it("an undeclared device holds the lock unless the job names it as its own", () => {
    expect(deviceHold([])).toBeNull()
    expect(deviceHold(null)).toMatch(/unreadable/)
    expect(deviceHold([sim(UDID)])).toMatch(/an undeclared device is running \(simulator 0F1E/)
    expect(deviceHold([sim(UDID)], [UDID.toLowerCase()])).toBeNull()
    expect(deviceHold([sim(UDID), emu("pixel")], [UDID])).toMatch(/emulator pixel/)
    expect(deviceReuses(`xcodebuild test -destination id=${UDID.toLowerCase()}`, {})).toEqual([
      UDID,
    ])
    expect(deviceReuses("emulator -avd pixel", { LIAISON_IOS_SIM_UDID: "abc" })).toEqual([
      "ABC",
      "pixel",
    ])
  })

  it("the incident: an emulator job waits while a simulator job holds the device, whatever lock each holds", async () => {
    const env = env0()
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    const ios = await acquireNativeLock({
      cmd: "bun ops/native-parity-gate.ts --device-step ios",
      kind: "ios",
      device: true,
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    // The JVM build lock is free and memory is roomy: only the device rule holds it.
    await expect(
      acquireNativeLock({
        cmd: "bun ops/native-parity-gate.ts --device-step android",
        kind: "jvm",
        env,
        pid: 2,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/device lock held[\s\S]*device lock: pid 1/)
    // Its JVM lock went back when the device wait failed.
    expect(liveHolders(env, procs.probe, "native-jvm")).toEqual([])
    // A Gradle build with no device still runs beside the simulator (today's JVM lock rule).
    const gradle = await acquireNativeLock({
      cmd: "./gradlew --no-daemon core:jvmTest",
      env,
      pid: 2,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    expect(path.basename(gradle.path as string)).toBe("native-jvm-0.lock")
    gradle.release()
    const status = formatStatus({ env, probe: procs.probe, load: 1, memory: null, devices: [] })
    expect(status).toMatch(
      /device lock \(one running simulator or emulator[^\n]*: held\n {2}device: pid 1/,
    )
    expect(describeSlots(env, procs.probe)).toContain(
      `device lock: pid 1 (bun ops/native-parity-gate.ts --device-step ios) since ${liveHolders(env, procs.probe, "device")[0]?.record.startedAt}`,
    )
    ios.release()
    expect(liveHolders(env, procs.probe, "device")).toEqual([])
    expect(liveHolders(env, procs.probe, "native")).toEqual([])
    const android = await acquireNativeLock({
      cmd: "bun ops/native-parity-gate.ts --device-step android",
      kind: "jvm",
      env,
      pid: 2,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    expect(liveHolders(env, procs.probe, "device")[0]?.record.pid).toBe(2)
    android.release()
  })

  it("a forgotten flag: a booted simulator nobody declared holds every other device job", async () => {
    const env = env0()
    const procs = fakeProcs({ 2: "s2", 3: "s3" })
    const lines: string[] = []
    await expect(
      acquireNativeLock({
        cmd: "$ANDROID_HOME/emulator/emulator -avd pixel",
        env,
        pid: 2,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
        devices: () => [sim(UDID)],
        log: (m: string) => lines.push(m),
      }),
    ).rejects.toThrow(/an undeclared device is running \(simulator 0F1E2D3C/)
    expect(liveHolders(env, procs.probe, "native-jvm")).toEqual([])
    // The job that booted it names it and reuses it.
    const own = await acquireDeviceLock({
      cmd: `xcodebuild test-without-building -destination id=${UDID}`,
      env,
      pid: 3,
      probe: procs.probe,
      ...quiet,
      devices: () => [sim(UDID)],
    })
    expect(path.basename(own.path as string)).toBe("device-0.lock")
    own.release()
    expect(
      formatStatus({ env, probe: procs.probe, load: 1, memory: null, devices: [sim(UDID)] }),
    ).toMatch(
      /HELD by an undeclared device\n {2}devices running: simulator 0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0 \(launchd_sim pid 900\)/,
    )
  })

  it("a landing overflow that runs a device never boots it beside another device", async () => {
    const env = env0()
    const procs = fakeProcs({ 1: "s1", 2: "s2" })
    // A dev emulator run holds the JVM lock and the device.
    const dev = await acquireNativeLock({
      cmd: "./gradlew connectedDebugAndroidTest",
      env,
      pid: 1,
      probe: procs.probe,
      memory: roomy,
      ...quiet,
    })
    // A landing's isolated iOS check on a fresh simulator: the iOS lock is free, the device is not.
    await expect(
      acquireNativeLock({
        cmd: "timeout 3600 bun ../../scripts/lib/ios-simulator.ts --fresh --exec xcodebuild test -scheme Liaison -derivedDataPath /d -destination id={udid}",
        env: { ...env, LIAISON_SLOT_PRIORITY: "land" },
        pid: 2,
        probe: procs.probe,
        memory: roomy,
        ...quiet,
      }),
    ).rejects.toThrow(/device lock held/)
    expect(liveHolders(env, procs.probe, "native")).toEqual([])
    dev.release()
  })

  it("a process below the device holder inherits it; the reverse lock order is refused", async () => {
    const env = env0()
    const parent = fakeProcs({ 1: "s1" })
    const held = await acquireNativeLock({
      cmd: "bun ops/native-parity-gate.ts --device-step ios",
      kind: "ios",
      device: true,
      env,
      pid: 1,
      probe: parent.probe,
      memory: roomy,
      ...quiet,
    })
    // ios-simulator.ts --exec under it: the parent's device covers it.
    const child = fakeProcs({ 1: "s1", 5: "s5" }, [1])
    const inner = await acquireDeviceLock({
      cmd: "ios-simulator.ts --exec xcodebuild test",
      env,
      probe: child.probe,
      ...quiet,
      devices: () => [sim(UDID)],
    })
    expect(inner.inherited).toBe(true)
    held.release()
    // A device-only holder (a walk) that then asks for a native lock: refused, not deadlocked.
    const walker = fakeProcs({ 6: "s6" }, [6])
    const walk = await acquireDeviceLock({
      cmd: "xcrun simctl boot x",
      env,
      pid: 6,
      probe: walker.probe,
      ...quiet,
    })
    const inside = fakeProcs({ 6: "s6", 7: "s7" }, [6])
    await expect(
      acquireNativeLock({ cmd: "xcodebuild build", env, probe: inside.probe, ...quiet }),
    ).rejects.toThrow(/lock order/)
    walk.release()
  })
})
