// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { Hono } from "hono"
import { env } from "~/lib/env"
import { CallsConfigTestAccess } from "~/modules/calls/config"
import { DemoModeTestAccess } from "~/modules/demo/demo-mode"
import {
  contentSecurityPolicy,
  inlineScriptHashes,
  rtcConnectSources,
  securityHeaders,
  TURNSTILE_ORIGIN,
  webShellHeaders,
} from "./security-headers"

describe("securityHeaders middleware", () => {
  const app = new Hono()
  app.use("*", securityHeaders())
  app.get("/test", (c) => c.text("ok"))

  it("sets X-Content-Type-Options", async () => {
    const res = await app.request("/test")
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff")
  })

  it("sets X-Frame-Options", async () => {
    const res = await app.request("/test")
    expect(res.headers.get("X-Frame-Options")).toBe("DENY")
  })

  it("sets Referrer-Policy", async () => {
    const res = await app.request("/test")
    expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin")
  })

  const RTC = {
    apiUrl: "http://127.0.0.1:7880",
    publicUrl: "wss://rtc.example.test",
    apiKey: "APIkey",
    apiSecret: "secret-secret-secret-secret-secret-0123",
  }
  const WITH_CALLS = "camera=(self), microphone=(self), display-capture=(self), geolocation=()"
  const WITHOUT_CALLS = "camera=(), microphone=(self), geolocation=()"

  it("sets Permissions-Policy: with calls configured, microphone, camera and screen capture for the app origin only, geolocation off", async () => {
    CallsConfigTestAccess.set(RTC)
    try {
      const res = await app.request("/test")
      expect(res.headers.get("Permissions-Policy")).toBe(WITH_CALLS)
    } finally {
      CallsConfigTestAccess.set(undefined)
    }
  })

  it("keeps the policy without calls (no LIVEKIT_*): microphone only, no camera or screen capture", async () => {
    CallsConfigTestAccess.set(null)
    try {
      const res = await app.request("/test")
      expect(res.headers.get("Permissions-Policy")).toBe(WITHOUT_CALLS)
      for (const html of ["<html></html>", null]) {
        expect(webShellHeaders({ html })["Permissions-Policy"]).toBe(WITHOUT_CALLS)
      }
    } finally {
      CallsConfigTestAccess.set(undefined)
    }
  })

  it("gives the web shell the same Permissions-Policy, so the SPA document may record", () => {
    // lib/server.ts answers the SPA document itself, before Hono: the
    // document's own header is the one getUserMedia is judged against.
    CallsConfigTestAccess.set(RTC)
    try {
      for (const html of ["<html></html>", null]) {
        expect(webShellHeaders({ html })["Permissions-Policy"]).toBe(WITH_CALLS)
      }
      expect(webShellHeaders({ html: null, rtcUrl: null })["Permissions-Policy"]).toBe(
        WITHOUT_CALLS,
      )
    } finally {
      CallsConfigTestAccess.set(undefined)
    }
  })

  it("sets Content-Security-Policy", async () => {
    const res = await app.request("/test")
    const csp = res.headers.get("Content-Security-Policy")
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
  })

  it("allows the mailbox crypto worker to boot from a blob url", async () => {
    // The mailbox crypto worker is fetched, hashed against the hash baked into
    // the page, and booted from a blob URL only on a match (no browser can
    // SRI-pin a worker). Without an explicit worker-src that blob boot falls
    // back to default-src 'self' and the browser blocks it, which leaves the
    // mailbox unopenable for every user.
    const res = await app.request("/test")
    const csp = res.headers.get("Content-Security-Policy")
    expect(csp).toContain("worker-src 'self' blob:")
  })

  it("applies to error responses too", async () => {
    const errApp = new Hono()
    errApp.use("*", securityHeaders())
    errApp.get("/fail", () => {
      throw new Error("boom")
    })
    const res = await errApp.request("/fail")
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff")
  })

  // A route that answers with its own, stricter policy keeps it. The default
  // used to overwrite it: a served upload lost its `sandbox`, and a page that
  // allows one hashed stylesheet was handed `style-src 'unsafe-inline'`.
  it("keeps a route's own Content-Security-Policy and Referrer-Policy", async () => {
    const own = new Hono()
    own.use("*", securityHeaders())
    own.get(
      "/strict",
      () =>
        new Response("x", {
          headers: {
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Referrer-Policy": "no-referrer",
          },
        }),
    )
    const res = await own.request("/strict")
    expect(res.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox")
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer")
    expect(res.headers.get("X-Frame-Options")).toBe("DENY")
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff")
  })

  it("keeps a route's own framing rule (the app frame document is framed by this origin)", async () => {
    const own = new Hono()
    own.use("*", securityHeaders())
    own.get(
      "/frame",
      () =>
        new Response("x", {
          headers: {
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
            "X-Frame-Options": "SAMEORIGIN",
          },
        }),
    )
    const res = await own.request("/frame")
    expect(res.headers.get("X-Frame-Options")).toBe("SAMEORIGIN")
    expect(res.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; frame-ancestors 'self'",
    )
  })
})

// The policy names the object store exactly when the delivery decision sends
// the browser there (infra/storage/delivery.ts), and never otherwise.
describe("securityHeaders: the object store in the policy", () => {
  async function cspWith(storageOrigin: string | null | undefined) {
    const app = new Hono()
    app.use("*", securityHeaders(storageOrigin === undefined ? {} : { storageOrigin }))
    app.get("/t", (c) => c.text("ok"))
    const res = await app.request("/t")
    return res.headers.get("Content-Security-Policy") ?? ""
  }
  const directive = (csp: string, name: string) =>
    csp.split("; ").find((d) => d.startsWith(`${name} `))

  it("adds the store origin to connect-src and img-src when direct", async () => {
    const origin = "https://bucket.s3.eu-west-1.amazonaws.com"
    const csp = await cspWith(origin)
    expect(directive(csp, "connect-src")).toBe(`connect-src 'self' wss: ${origin}`)
    expect(directive(csp, "img-src")).toBe(`img-src 'self' data: https: ${origin}`)
  })

  it("leaves the policy unchanged when relayed", async () => {
    const csp = await cspWith(null)
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' wss:")
    expect(directive(csp, "img-src")).toBe("img-src 'self' data: https:")
  })

  it("follows the deployment's switch by default (off: relayed)", async () => {
    const csp = await cspWith(undefined)
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' wss:")
  })
})

describe("Turnstile in the web shell's policy", () => {
  function withDemo<T>(demo: boolean, siteKey: string | undefined, run: () => T): T {
    const before = env.TURNSTILE_SITE_KEY
    env.TURNSTILE_SITE_KEY = siteKey
    DemoModeTestAccess.set(demo)
    try {
      return run()
    } finally {
      DemoModeTestAccess.set(null)
      env.TURNSTILE_SITE_KEY = before
    }
  }

  it("names Cloudflare in script-src and frame-src on a demo box with a site key", () => {
    const csp = withDemo(true, "1x00000000000000000000AA", () =>
      contentSecurityPolicy({ storageOrigin: null, scriptHashes: [] }),
    )
    expect(csp).toContain(`script-src 'self' 'wasm-unsafe-eval' ${TURNSTILE_ORIGIN}`)
    expect(csp).toContain(`frame-src 'self' blob: ${TURNSTILE_ORIGIN}`)
  })

  it("names no third party anywhere else", () => {
    for (const [demo, key] of [
      [false, "1x00000000000000000000AA"],
      [true, undefined],
      [false, undefined],
    ] as const) {
      const csp = withDemo(demo, key, () =>
        contentSecurityPolicy({ storageOrigin: null, scriptHashes: [] }),
      )
      expect(csp).not.toContain("challenges.cloudflare.com")
      expect(csp).toContain("frame-src 'self' blob:;")
    }
  })

  it("lets the web shell frame what it makes itself, and nothing more", () => {
    const shell = contentSecurityPolicy({ storageOrigin: null, scriptHashes: [] })
    // No plugin, no remote frame, and no new way to run a script.
    expect(shell).toContain("object-src 'none'")
    expect(/frame-src ([^;]+)/.exec(shell)?.[1]).toBe("'self' blob:")
    expect(shell).not.toContain("'unsafe-inline' blob:")
    expect(/script-src ([^;]+)/.exec(shell)?.[1]).not.toContain("blob:")
    expect(shell.split(/[\s;]+/)).not.toContain("'unsafe-eval'")
    // An API response is never a page: no frame source at all.
    expect(contentSecurityPolicy({ storageOrigin: null })).not.toContain("frame-src")
  })

  // A blob frame inherits this policy, and WebKit applies its frame-ancestors to the blob
  // itself: under 'none' the PDF tab stayed blank there. 'self' is the least that loads it.
  it("the web shell may be framed by its own origin only; an API response by nothing", () => {
    const ancestors = (csp: string) => /frame-ancestors ([^;]+)/.exec(csp)?.[1]
    expect(ancestors(contentSecurityPolicy({ storageOrigin: null, scriptHashes: [] }))).toBe(
      "'self'",
    )
    expect(ancestors(contentSecurityPolicy({ storageOrigin: null }))).toBe("'none'")
  })

  it("never opens it on API responses, only the web shell", () => {
    const csp = withDemo(true, "1x00000000000000000000AA", () =>
      contentSecurityPolicy({ storageOrigin: null }),
    )
    expect(csp).not.toContain("challenges.cloudflare.com")
  })
})

describe("inlineScriptHashes", () => {
  const hash = (body: string) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`

  it("hashes each inline script, whatever form its end tag takes, and skips src scripts", () => {
    const html =
      "<script>a()</script><script >b()</script ><SCRIPT>c()</SCRIPT\n><script src=x.js></script><script>d()</script foo>"
    expect(inlineScriptHashes(html)).toEqual([hash("a()"), hash("b()"), hash("c()"), hash("d()")])
  })

  it("does not end a script at a longer tag name", () => {
    expect(inlineScriptHashes("<script>x</scripts>y</script>")).toEqual([hash("x</scripts>y")])
  })
})

describe("the media server in connect-src (calls)", () => {
  const directive = (csp: string, name: string) =>
    csp.split("; ").find((d) => d.startsWith(`${name} `))
  const config = (publicUrl: string) => ({
    apiUrl: "http://127.0.0.1:7880",
    publicUrl,
    apiKey: "k",
    apiSecret: "s",
  })
  afterEach(() => CallsConfigTestAccess.set(undefined))

  it("leaves connect-src unchanged when calls are not configured", async () => {
    CallsConfigTestAccess.set(null)
    const app = new Hono()
    app.use("*", securityHeaders({ storageOrigin: null }))
    app.get("/t", (c) => c.text("ok"))
    const csp = (await app.request("/t")).headers.get("Content-Security-Policy") ?? ""
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' wss:")
    expect(
      directive(
        webShellHeaders({ html: "<html></html>", storageOrigin: null })[
          "Content-Security-Policy"
        ] ?? "",
        "connect-src",
      ),
    ).toBe("connect-src 'self' wss:")
  })

  it("adds https:// and wss:// of the configured LIVEKIT_PUBLIC_URL host", async () => {
    CallsConfigTestAccess.set(config("wss://rtc.example.test"))
    const app = new Hono()
    app.use("*", securityHeaders({ storageOrigin: null }))
    app.get("/t", (c) => c.text("ok"))
    const csp = (await app.request("/t")).headers.get("Content-Security-Policy") ?? ""
    const want = "connect-src 'self' wss: https://rtc.example.test wss://rtc.example.test"
    expect(directive(csp, "connect-src")).toBe(want)
    const shell = webShellHeaders({ html: "<html></html>", storageOrigin: null })
    expect(directive(shell["Content-Security-Policy"] ?? "", "connect-src")).toBe(want)
  })

  it("maps each URL form to its sources, keeping the port", () => {
    expect(rtcConnectSources("wss://rtc.example.test")).toBe(
      " https://rtc.example.test wss://rtc.example.test",
    )
    expect(rtcConnectSources("https://rtc.example.test:8443/x")).toBe(
      " https://rtc.example.test:8443 wss://rtc.example.test:8443",
    )
    expect(rtcConnectSources("ws://localhost:7880")).toBe(
      " http://localhost:7880 ws://localhost:7880",
    )
    expect(rtcConnectSources(null)).toBe("")
    expect(rtcConnectSources("ftp://x.test")).toBe("")
    expect(rtcConnectSources("nonsense")).toBe("")
  })
})
