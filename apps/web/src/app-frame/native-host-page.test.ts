// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' host page: it relays to native only what comes from the
// frame and parses with the protocol, and builds the frame's Blob answers.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  MAX_NATIVE_BLOB_BYTES,
  MAX_NATIVE_MESSAGE_CHARS,
  NATIVE_FRAME_CSS,
  NATIVE_FRAME_TEXT_TOKENS,
  NATIVE_HOST_PAGE_POLICY,
  nativeChannel,
  nativeHostPageDocument,
  scaleFontSizes,
  startNativeHostPage,
} from "./native-host-page"

afterEach(() => {
  document.body.innerHTML = ""
})

function harness(css = "") {
  const sent: string[] = []
  let deliver: (text: string) => void = () => {}
  const listeners: Array<(event: MessageEvent) => void> = []
  const win = {
    document,
    addEventListener: (type: string, listener: (event: MessageEvent) => void) => {
      if (type === "message") listeners.push(listener)
    },
  } as unknown as Window & typeof globalThis
  const frame = startNativeHostPage(
    win,
    {
      send: (text) => sent.push(text),
      onReceive: (listener) => {
        deliver = listener
      },
    },
    { css },
  )
  const toFrame: unknown[] = []
  const frameWindow = { postMessage: (message: unknown) => toFrame.push(message) }
  Object.defineProperty(frame, "contentWindow", { value: frameWindow })
  const post = (data: unknown, source: unknown = frameWindow) => {
    for (const l of listeners) l({ data, source } as MessageEvent)
  }
  return { sent, deliver: (t: string) => deliver(t), post, toFrame, frame, frameWindow }
}

describe("the native host page", () => {
  it("embeds the frame document sandboxed, without a referrer", () => {
    const { frame, sent } = harness()
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms")
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer")
    expect(frame.getAttribute("src")).toBe("app-frame.html")
    expect(sent).toEqual(['{"t":"hello"}'])
  })

  it("relays the frame's protocol messages, re-serialized from the parsed shape", () => {
    const { sent, post } = harness()
    post({ kind: "call", id: 1, method: "toast", args: ["hi"], extra: "dropped" })
    post({ kind: "call", id: 2, method: "readContacts", args: [] })
    post(JSON.stringify({ type: "toast", payload: { message: "m" } }))
    post(JSON.stringify({ type: "closeTab", payload: {} }))
    expect(sent.slice(1).map((s) => JSON.parse(s))).toEqual([
      { t: "frame", m: { kind: "call", id: 1, method: "toast", args: ["hi"] } },
      { t: "frame", m: { kind: "unsupported", id: 2, method: "readContacts" } },
      { t: "legacy", m: JSON.stringify({ type: "toast", payload: { message: "m" } }) },
      { t: "legacy", m: JSON.stringify({ type: "closeTab", payload: {} }) },
    ])
  })

  it("drops posts from anything but the frame, and out-of-schema or oversized ones", () => {
    const { sent, post } = harness()
    post({ kind: "call", id: 1, method: "toast", args: [] }, { postMessage() {} })
    post({ kind: "call", id: 1, method: "toast", args: [] }, null)
    post({ kind: "evil" })
    post("not the bridge")
    post({ kind: "call", id: 3, method: "toast", args: ["x".repeat(MAX_NATIVE_MESSAGE_CHARS)] })
    expect(sent.slice(1).map((s) => JSON.parse(s))).toEqual([
      { t: "dropped", reason: "forged-source" },
      { t: "dropped", reason: "forged-source" },
      { t: "dropped", reason: "out-of-schema" },
      { t: "dropped", reason: "out-of-schema" },
      { t: "dropped", reason: "oversized" },
    ])
  })

  it("gives init the stylesheet it ships with, theme variables and all, never one from native", () => {
    const css = ":root{--color-bg:#111113}[data-theme=light]{--color-bg:#fafafa}"
    const { deliver, toFrame } = harness(css)
    for (const theme of ["dark", "light"]) {
      deliver(
        JSON.stringify({
          t: "frame",
          m: { kind: "init", theme, css: "body{background:url(https://x.test/a)}" },
        }),
      )
      deliver(JSON.stringify({ t: "frame", m: { kind: "appearance", theme, fontScale: 1.5 } }))
    }
    expect(toFrame).toEqual([
      { kind: "init", theme: "dark", css: `${scaleFontSizes(css)}\n${NATIVE_FRAME_CSS}` },
      { kind: "appearance", theme: "dark", fontScale: 1.5 },
      { kind: "init", theme: "light", css: `${scaleFontSizes(css)}\n${NATIVE_FRAME_CSS}` },
      { kind: "appearance", theme: "light", fontScale: 1.5 },
    ])
    // Text follows the system size; the page under the frame is the native screen.
    expect(NATIVE_FRAME_CSS).toContain("var(--liaison-font-scale, 1)")
    expect(NATIVE_FRAME_CSS).toContain("background-color:transparent")
  })

  it("scales the px font sizes apps use (text-[12.5px]) with the system text size", () => {
    expect(scaleFontSizes(".a{font-size:12.5px;line-height:1.4}.b{font-size: 11px}")).toBe(
      ".a{font-size:calc(12.5px * var(--liaison-font-scale, 1));line-height:1.4}.b{font-size:calc(11px * var(--liaison-font-scale, 1))}",
    )
    // Anything but a px size is left as it is (rem already follows the root, tokens are scaled).
    expect(scaleFontSizes(".c{font-size:var(--text-sm)}.d{font-size:0.875rem}")).toBe(
      ".c{font-size:var(--text-sm)}.d{font-size:0.875rem}",
    )
  })

  it("scales every px text token of the web theme with the system text size", () => {
    // The theme's `text-sm` & co. are px: the root size alone left them at their default size
    // at the largest accessibility sizes while the native screen around them grew.
    const theme = readFileSync(join(import.meta.dirname, "../styles/theme.css"), "utf8")
    const tokens = Object.fromEntries(
      [...theme.matchAll(/^\s*--text-([a-z0-9]+):\s*([\d.]+)px;/gm)].map((m) => [
        m[1],
        Number(m[2]),
      ]),
    )
    expect(Object.keys(tokens).length).toBeGreaterThan(0)
    expect(NATIVE_FRAME_TEXT_TOKENS).toEqual(tokens)
    for (const [name, px] of Object.entries(tokens)) {
      expect(NATIVE_FRAME_CSS).toContain(
        `--text-${name}:calc(${px}px * var(--liaison-font-scale, 1))`,
      )
    }
  })

  it("posts native answers to the frame and turns blob answers into a Blob", async () => {
    const { deliver, toFrame } = harness()
    deliver(JSON.stringify({ t: "frame", m: { kind: "result", id: 1, ok: true, value: null } }))
    deliver(JSON.stringify({ t: "blob", id: 2, type: "text/csv", b64: btoa("a,b") }))
    deliver("not json")
    deliver(JSON.stringify({ t: "eval", m: "x" }))
    expect(toFrame).toHaveLength(2)
    expect(toFrame[0]).toEqual({ kind: "result", id: 1, ok: true, value: null })
    const blob = (toFrame[1] as { value: Blob }).value
    expect(blob.type).toBe("text/csv")
    expect(await blob.text()).toBe("a,b")
  })

  it("answers native's flush behind the frame posts it relayed before, and posts nothing to the frame", () => {
    const { sent, post, deliver, toFrame } = harness()
    post({ kind: "call", id: 1, method: "navigate", args: ["/parity-fixture/calls"] })
    post({ kind: "call", id: 2, method: "openApprovals", args: [] })
    deliver(JSON.stringify({ t: "flush", id: 7 }))
    deliver(JSON.stringify({ t: "flush", id: "7" }))
    expect(sent.slice(1).map((s) => JSON.parse(s))).toEqual([
      {
        t: "frame",
        m: { kind: "call", id: 1, method: "navigate", args: ["/parity-fixture/calls"] },
      },
      { t: "frame", m: { kind: "call", id: 2, method: "openApprovals", args: [] } },
      { t: "flushed", id: 7 },
    ])
    expect(toFrame).toEqual([])
  })

  it("carries a call's Blob argument to native as base64, and refuses one too large", async () => {
    const { sent, post, toFrame } = harness()
    post({
      kind: "call",
      id: 7,
      method: "openBlob",
      args: [
        new Blob(["id,name\n"], { type: "text/csv" }),
        "items.csv",
        { disposition: "download" },
      ],
    })
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(JSON.parse(sent[1] ?? "")).toEqual({
      t: "frame",
      m: {
        kind: "call",
        id: 7,
        method: "openBlob",
        args: [
          { $blob: { type: "text/csv", b64: btoa("id,name\n") } },
          "items.csv",
          { disposition: "download" },
        ],
      },
    })
    const big = new Blob([new Uint8Array(MAX_NATIVE_BLOB_BYTES + 1)])
    post({ kind: "call", id: 8, method: "openBlob", args: [big, "big.bin"] })
    await vi.waitFor(() => expect(toFrame).toHaveLength(1))
    expect(toFrame[0]).toEqual({
      kind: "result",
      id: 8,
      ok: false,
      error: "openBlob: the file is too large",
    })
    expect(sent).toHaveLength(2)
  })

  it("finds no channel in a browser", () => {
    expect(nativeChannel(window)).toBeNull()
  })

  it("is a page with no network and only its own script", () => {
    const html = nativeHostPageDocument()
    expect(html).toContain(NATIVE_HOST_PAGE_POLICY)
    expect(NATIVE_HOST_PAGE_POLICY).toContain("connect-src 'none'")
    expect(NATIVE_HOST_PAGE_POLICY).toContain("script-src 'self'")
    expect(NATIVE_HOST_PAGE_POLICY).not.toContain("unsafe-eval")
    expect(html).toContain('<script src="app-host.js"></script>')
  })
})
