// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Walk D9: a node socket whose peer went away without a close (Wi-Fi off) is
// cut within its silence deadline, so its sessions pause in seconds rather
// than at Bun's 120 s idle timeout or the session lease's lapse.
import { describe, expect, it } from "bun:test"
import { watchNodeLink } from "./link-liveness"

function fakeSocket() {
  return {
    pings: 0,
    terminated: 0,
    ping() {
      this.pings++
    },
    terminate() {
      this.terminated++
    },
  }
}

/** Waits for `done`, polling; a watch that never gets there fails the test at 5 s. */
async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the watch")
    await Bun.sleep(5)
  }
}

describe("node link liveness (walk D9)", () => {
  it("pings while the peer answers, and cuts the socket once it stays silent past the deadline", async () => {
    const ws = fakeSocket()
    // The peer answers every ping at once while it is there; then it goes silent. Read at each
    // check, so no timer of the test's own races the watch's when the event loop runs late.
    let silentSince: number | null = null
    const stop = watchNodeLink(ws, () => silentSince ?? Date.now(), {
      intervalMs: 10,
      deadlineMs: 60,
    })
    // While it answers, the watch keeps pinging and never cuts, however late its timer runs.
    await until(() => ws.pings > 3)
    expect(ws.terminated).toBe(0)
    silentSince = Date.now()
    await until(() => ws.terminated > 0)
    // Cut only once the silence passed the deadline.
    expect(Date.now() - silentSince).toBeGreaterThanOrEqual(60)
    expect(ws.terminated).toBe(1)
    const pings = ws.pings
    await Bun.sleep(40)
    // Cut once, then the watch is over.
    expect(ws.terminated).toBe(1)
    expect(ws.pings).toBe(pings)
    stop()
  })

  it("stop ends the watch", async () => {
    const ws = fakeSocket()
    const stop = watchNodeLink(ws, () => 0, { intervalMs: 10, deadlineMs: 20 })
    stop()
    await Bun.sleep(60)
    expect(ws.terminated).toBe(0)
    expect(ws.pings).toBe(0)
  })

  it("the default deadline is well under Bun's 120 s idle timeout and over the client's 30 s heartbeat", async () => {
    const { NODE_LINK_DEADLINE_MS, NODE_LINK_PING_MS } = await import("./link-liveness")
    expect(NODE_LINK_DEADLINE_MS).toBeGreaterThan(30_000)
    expect(NODE_LINK_DEADLINE_MS).toBeLessThanOrEqual(45_000)
    expect(NODE_LINK_PING_MS * 3).toBeLessThanOrEqual(NODE_LINK_DEADLINE_MS)
  })
})
