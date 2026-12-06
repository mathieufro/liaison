// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE NATIVE APPS' HOST PAGE FOR AN ADD-ON'S FRAME (app-host.html + app-host.js).
//
// On iOS and Android an add-on's UI runs in the same frame document as on the
// web and the desktop (app-frame.html: the frame runtime, `connect-src 'none'`),
// inside a sandboxed iframe (`allow-scripts allow-forms`: an opaque origin, no
// storage, no top navigation, no popups). This page is that iframe's parent,
// loaded from the app's own files. It holds no rule of its own beyond relaying:
//
// - only posts whose `event.source` is the frame are relayed, and only when they
//   parse with protocol.ts (`parseFrameMessage`, or the app-ui string bridge);
//   anything else is reported to native as dropped (native counts it), never relayed;
// - a relayed message is re-serialized from the parsed shape (fields the protocol
//   does not know never reach native) and refused over 8 MB;
// - native answers (`{"t":"frame","m":...}`) are posted to the frame as they are, but
//   for `init`, whose `css` is this page's: the web app's own stylesheet (theme variables,
//   both themes, base text and the classes add-ons use), compiled into app-host.js at build
//   time (build-app-frame.ts) plus NATIVE_FRAME_CSS. Nothing is fetched: the stylesheet ships
//   with the app, and the theme and text size follow as `appearance` messages from native;
//   a `fetchBlob` answer's bytes (`{"t":"blob",...}`) become a Blob here;
// - a call's Blob argument (`openBlob`) crosses as `{"$blob":{"type","b64"}}`, read
//   here; one over MAX_NATIVE_BLOB_BYTES is answered "too large" without reaching native.
//
// Native re-checks every message it receives (apps/native/core apphost FrameGate):
// this page is a filter, never the guard. The channel to native exists in this
// page's main frame only: on Android the `liaisonHost` object the web view injects
// for this origin (an opaque-origin frame never matches it); on iOS a script
// message handler in a content world of its own, where this relay runs.

import { parseAppUiBridgeMessage, parseFrameMessage } from "./protocol"

/** The frame document beside this page (build-app-frame.ts `APP_FRAME_DOCUMENT_FILE`). */
export const NATIVE_FRAME_DOCUMENT = "app-frame.html"
/** The largest message relayed to native, in UTF-16 chars (native refuses larger ones too). */
export const MAX_NATIVE_MESSAGE_CHARS = 8 * 1024 * 1024
/** The largest Blob argument relayed to native: its base64 must fit one message. */
export const MAX_NATIVE_BLOB_BYTES = 5 * 1024 * 1024
/** The key a call's Blob argument is wrapped in (core AppHostDispatcher `BLOB_KEY`). */
export const NATIVE_BLOB_KEY = "$blob"

/** The page's policy: its own script, the frame document, inline style; no network. */
export const NATIVE_HOST_PAGE_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-src 'self'; connect-src 'none'; img-src 'none'; form-action 'none'; base-uri 'none'"

/**
 * The web theme's text sizes (styles/theme.css `--text-*`), in px. A px token does not follow
 * the root size, so a native frame scales each one itself (a guard test reads theme.css).
 */
export const NATIVE_FRAME_TEXT_TOKENS: Readonly<Record<string, number>> = {
  xs: 11,
  sm: 12.5,
  base: 13.5,
  lg: 15,
  xl: 18,
  "2xl": 22,
}

/**
 * What a native frame adds to the web stylesheet: the page under it is the native screen
 * (transparent, sized to its content, so an inline card or a settings block takes the native
 * surface), and its text follows the system text size (`--liaison-font-scale`, set by the frame
 * runtime from `appearance`): the root size scales every `rem`, the theme's px text tokens
 * (`text-xs` .. `text-2xl`) are scaled one by one, and the body takes its base 13.5px.
 */
export const NATIVE_FRAME_CSS = [
  "html{font-size:calc(100% * var(--liaison-font-scale, 1))}",
  `:root{${Object.entries(NATIVE_FRAME_TEXT_TOKENS)
    .map(([name, px]) => `--text-${name}:calc(${px}px * var(--liaison-font-scale, 1))`)
    .join(";")}}`,
  "body{background-color:transparent;min-height:0;font-size:calc(13.5px * var(--liaison-font-scale, 1))}",
].join("\n")

/**
 * The frame stylesheet with every px font size following the system text size: apps size text
 * with px classes (`text-[12.5px]`), which neither the root size nor the theme tokens reach, so
 * at the largest accessibility sizes a frame kept its small text beside the native screen.
 */
export function scaleFontSizes(css: string): string {
  return css.replace(
    /font-size:\s*(\d+(?:\.\d+)?)px/g,
    (_m, px: string) => `font-size:calc(${px}px * var(--liaison-font-scale, 1))`,
  )
}

/** What the page gives every frame it starts. */
export interface NativeHostPageOptions {
  /** The frame stylesheet compiled at build time (the web app's CSS, no font faces). */
  css: string
}

/** The two directions of the native channel, text both ways. */
export interface NativeChannel {
  send(text: string): void
  onReceive(listener: (text: string) => void): void
}

interface AndroidListener {
  postMessage(text: string): void
  onmessage: ((event: { data: unknown }) => void) | null
}

interface IosHandler {
  postMessage(body: unknown): unknown
}

/** The global the iOS app calls (`callAsyncJavaScript` in the relay's content world). */
export const IOS_DELIVER_GLOBAL = "__liaisonHostDeliver"

/** This platform's channel to native, or null (a browser: nothing to relay to). */
export function nativeChannel(win: Window & typeof globalThis): NativeChannel | null {
  const scope = win as unknown as Record<string, unknown>
  const android = scope.liaisonHost as AndroidListener | undefined
  if (android && typeof android.postMessage === "function") {
    return {
      send: (text) => android.postMessage(text),
      onReceive: (listener) => {
        android.onmessage = (event) => {
          if (typeof event.data === "string") listener(event.data)
        }
      },
    }
  }
  const webkit = scope.webkit as { messageHandlers?: Record<string, IosHandler> } | undefined
  const ios = webkit?.messageHandlers?.liaisonHost
  if (ios && typeof ios.postMessage === "function") {
    return {
      send: (text) => {
        void ios.postMessage(text)
      },
      onReceive: (listener) => {
        scope[IOS_DELIVER_GLOBAL] = (text: unknown) => {
          if (typeof text === "string") listener(text)
        }
      },
    }
  }
  return null
}

function base64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const raw = atob(b64)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

function bytesBase64(bytes: Uint8Array): string {
  let raw = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(raw)
}

/** A call's arguments with each Blob read into `{"$blob":{type,b64}}`; throws when one is too large. */
async function blobArgs(args: readonly unknown[]): Promise<unknown[]> {
  return Promise.all(
    args.map(async (arg) => {
      if (!(arg instanceof Blob)) return arg
      if (arg.size > MAX_NATIVE_BLOB_BYTES) throw new Error("openBlob: the file is too large")
      const b64 = bytesBase64(new Uint8Array(await arg.arrayBuffer()))
      return { [NATIVE_BLOB_KEY]: { type: arg.type, b64 } }
    }),
  )
}

/** The app-ui bridge's `closeTab`, which `parseAppUiBridgeMessage` does not map to a call. */
function isCloseTab(data: string): boolean {
  if (data.length > 10_000) return false
  try {
    const parsed = JSON.parse(data) as { type?: unknown; payload?: unknown }
    return (
      parsed?.type === "closeTab" && typeof parsed.payload === "object" && parsed.payload !== null
    )
  } catch {
    return false
  }
}

/** Creates the frame and relays between it and native. Answers the frame element (tests). */
export function startNativeHostPage(
  win: Window & typeof globalThis,
  channel: NativeChannel,
  options: NativeHostPageOptions = { css: "" },
): HTMLIFrameElement {
  const frameCss = `${scaleFontSizes(options.css)}\n${NATIVE_FRAME_CSS}`
  const doc = win.document
  const frame = doc.createElement("iframe")
  frame.setAttribute("sandbox", "allow-scripts allow-forms")
  frame.setAttribute("referrerpolicy", "no-referrer")
  frame.setAttribute("title", "app")
  frame.src = NATIVE_FRAME_DOCUMENT
  doc.body.appendChild(frame)

  const report = (reason: string) => channel.send(JSON.stringify({ t: "dropped", reason }))
  const relay = (envelope: unknown) => {
    const text = JSON.stringify(envelope)
    if (text.length > MAX_NATIVE_MESSAGE_CHARS) {
      report("oversized")
      return
    }
    channel.send(text)
  }

  win.addEventListener("message", (event: MessageEvent) => {
    // Only the frame itself: a nested iframe, this page or any other window is not it.
    if (event.source === null || event.source !== frame.contentWindow) {
      report("forged-source")
      return
    }
    const data: unknown = event.data
    if (typeof data === "string") {
      if (parseAppUiBridgeMessage(data) || isCloseTab(data)) relay({ t: "legacy", m: data })
      else report("out-of-schema")
      return
    }
    const message = parseFrameMessage(data)
    if (!message) {
      report("out-of-schema")
      return
    }
    if (message.kind === "call" && message.args.some((arg) => arg instanceof Blob)) {
      blobArgs(message.args).then(
        (args) => relay({ t: "frame", m: { ...message, args } }),
        (err: unknown) =>
          frame.contentWindow?.postMessage(
            {
              kind: "result",
              id: message.id,
              ok: false,
              error: err instanceof Error ? err.message : "openBlob: the file could not be read",
            },
            "*",
          ),
      )
      return
    }
    relay({ t: "frame", m: message })
  })

  channel.onReceive((text) => {
    let envelope: { t?: unknown; m?: unknown; id?: unknown; type?: unknown; b64?: unknown }
    try {
      envelope = JSON.parse(text)
    } catch {
      return
    }
    // Native asks before a call that opens another screen: the answer goes out behind every post
    // of the frame this page has already relayed or still holds queued, so native has them all
    // before that screen covers (and on a phone closes) the frame.
    if (envelope.t === "flush" && typeof envelope.id === "number") {
      channel.send(JSON.stringify({ t: "flushed", id: envelope.id }))
      return
    }
    const target = frame.contentWindow
    if (!target) return
    if (envelope.t === "frame" && typeof envelope.m === "object" && envelope.m !== null) {
      const message = envelope.m as { kind?: unknown }
      target.postMessage(message.kind === "init" ? { ...message, css: frameCss } : message, "*")
    } else if (
      envelope.t === "blob" &&
      typeof envelope.id === "number" &&
      typeof envelope.b64 === "string"
    ) {
      const type = typeof envelope.type === "string" ? envelope.type : "application/octet-stream"
      const value = new Blob([base64Bytes(envelope.b64)], { type })
      target.postMessage({ kind: "result", id: envelope.id, ok: true, value }, "*")
    }
  })
  channel.send(JSON.stringify({ t: "hello" }))
  return frame
}

/** The page's entry (app-host.js): relays when a native channel exists, else does nothing. */
export function bootNativeHostPage(
  win: Window & typeof globalThis = window,
  options: NativeHostPageOptions = { css: "" },
): void {
  const channel = nativeChannel(win)
  if (!channel) return
  const start = () => startNativeHostPage(win, channel, options)
  if (win.document.body) start()
  else win.addEventListener("DOMContentLoaded", start, { once: true })
}

/** The page itself: the policy as a meta element, then the relay script. */
export function nativeHostPageDocument(scriptFile = "app-host.js"): string {
  return [
    "<!doctype html>",
    '<html><head><meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${NATIVE_HOST_PAGE_POLICY}" />`,
    '<meta name="referrer" content="no-referrer" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />',
    "<style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;display:block;width:100%;height:100%}</style>",
    `</head><body><script src="${scriptFile}"></script></body></html>`,
    "",
  ].join("\n")
}
