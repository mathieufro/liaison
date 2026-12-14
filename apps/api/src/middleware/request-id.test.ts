// SPDX-License-Identifier: FSL-1.1-ALv2
//
// S31: the id a native call carries in X-Request-Id is the one the server logs
// for that request and answers back, success or failure; anything that is not
// a plain token is replaced, never logged as sent.
import { describe, expect, it } from "bun:test"
import { Writable } from "node:stream"
import { Hono } from "hono"
import { pinoLogger } from "hono-pino"
import pino from "pino"
import type { AppEnv } from "~/app-env"
import { REQUEST_ID_HEADER, requestIdFor, requestIdMiddleware } from "~/middleware/request-id"

describe("requestIdFor", () => {
  const mint = () => "minted-0000"
  it("keeps a plain client id of 8 to 64 characters", () => {
    expect(requestIdFor("abcd-1234", mint)).toBe("abcd-1234")
    expect(requestIdFor("A".repeat(64), mint)).toBe("A".repeat(64))
  })
  it("mints one for a missing, short, long or unsafe value", () => {
    for (const v of [
      undefined,
      "",
      "short",
      "A".repeat(65),
      "abc def12",
      "abcd\n1234",
      "abcd_1234",
    ]) {
      expect(requestIdFor(v, mint)).toBe("minted-0000")
    }
  })
})

/** The app's own arrangement: the id first, then the request logger. */
function harness() {
  const lines: Record<string, unknown>[] = []
  const sink = new Writable({
    write(chunk, _enc, done) {
      for (const line of chunk.toString().split("\n")) if (line.trim()) lines.push(JSON.parse(line))
      done()
    },
  })
  const app = new Hono<AppEnv>()
  app.use("*", requestIdMiddleware)
  app.use(pinoLogger({ pino: pino({ level: "info" }, sink) }))
  app.get("/ok", (c) => c.json({ data: { ok: true } }))
  app.get("/fail", (c) => c.json({ error: { message: "nope" } }, 404))
  app.get("/raw", () => new Response("raw"))
  return { app, lines }
}

describe("requestIdMiddleware", () => {
  it("echoes the client's id and logs it on a 2xx, not only on failures", async () => {
    const { app, lines } = harness()
    const res = await app.request("/ok", { headers: { [REQUEST_ID_HEADER]: "trace-1234abcd" } })
    expect(res.status).toBe(200)
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe("trace-1234abcd")
    await Bun.sleep(5)
    expect(lines.some((l) => l.reqId === "trace-1234abcd")).toBe(true)
  })

  it("echoes and logs it on a failure too", async () => {
    const { app, lines } = harness()
    const res = await app.request("/fail", { headers: { [REQUEST_ID_HEADER]: "trace-fail-0001" } })
    expect(res.status).toBe(404)
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe("trace-fail-0001")
    await Bun.sleep(5)
    expect(lines.some((l) => l.reqId === "trace-fail-0001")).toBe(true)
  })

  it("mints an id when none or an unsafe one is sent, and answers that one", async () => {
    const { app, lines } = harness()
    const res = await app.request("/ok", { headers: { [REQUEST_ID_HEADER]: "bad id" } })
    const id = res.headers.get(REQUEST_ID_HEADER)
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    await Bun.sleep(5)
    expect(lines.some((l) => l.reqId === id)).toBe(true)
    expect(lines.some((l) => l.reqId === "bad id")).toBe(false)
  })

  it("adds the header to a Response a handler built itself", async () => {
    const { app } = harness()
    const res = await app.request("/raw", { headers: { [REQUEST_ID_HEADER]: "trace-raw-0001" } })
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe("trace-raw-0001")
  })
})
