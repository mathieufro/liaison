// SPDX-License-Identifier: FSL-1.1-ALv2
import { createHash } from "node:crypto"
import type { MiddlewareHandler } from "hono"
import { browserStorageOrigin } from "~/infra/storage/delivery"
import { appFrameHostOf, appFrameSource } from "~/lib/app-frame-host"
import { isManagedEdition } from "~/lib/edition"
import { env } from "~/lib/env"
import { effectiveRequest } from "~/lib/request-context"
import { liveKitConfig } from "~/modules/calls/config"
import { isDemoModeEnabled } from "~/modules/demo/demo-mode"

/** Cloudflare Turnstile's script and challenge frame origin (demo forms only). */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com"

export interface SecurityHeadersOptions {
  /**
   * The object store's origin when browsers talk to it directly (presigned PUT
   * uploads, presigned GET downloads and thumbnails), else null. It joins
   * `connect-src` (the PUT and the download fetch) and `img-src` (thumbnails;
   * already covered by `https:` except for a plain-http dev store). This
   * reaches API responses via the middleware below, and the web page and its
   * HTML assets via `webShellHeaders` (lib/server.ts serves those before Hono
   * runs). Defaults to
   * the deployment's own (infra/storage/delivery.ts), so the policy names the
   * store exactly when the delivery decision sends the browser there.
   */
  storageOrigin?: string | null
  /**
   * Path prefixes of the public client surfaces (the portal API): their
   * responses never leave a referrer, are never indexed, never stored by a
   * cache, and are never framed, whatever the route set.
   */
  publicPrefixes?: readonly string[]
  /**
   * The media server's signalling URL (LIVEKIT_PUBLIC_URL, else LIVEKIT_URL), or
   * null when calls are not configured. Its host joins `connect-src` over both
   * schemes livekit-client uses: the WebSocket and the HTTP region and validate
   * requests (`wss://` + `https://`, or `ws://` + `http://` for a local plain
   * server). Defaults to the deployment's own (modules/calls/config.ts).
   */
  rtcUrl?: string | null
}

/** The `connect-src` sources for the media server, or "" when there is none. */
export function rtcConnectSources(url: string | null): string {
  if (!url) return ""
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return ""
  }
  const secure = parsed.protocol === "wss:" || parsed.protocol === "https:"
  const plain = parsed.protocol === "ws:" || parsed.protocol === "http:"
  if (!secure && !plain) return ""
  return secure
    ? ` https://${parsed.host} wss://${parsed.host}`
    : ` http://${parsed.host} ws://${parsed.host}`
}

/** What every response under a public prefix carries. */
export const PUBLIC_SURFACE_HEADERS: Readonly<Record<string, string>> = {
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store",
}

export interface ContentSecurityPolicyOptions extends SecurityHeadersOptions {
  /**
   * `'sha256-...'` sources for the page's inline scripts (the web shell's
   * pre-paint theme resolver and its import map). Set only for the web shell;
   * it also opens the few extra sources the SPA needs (blob: images for the
   * lightbox, data: fonts the bundler inlines).
   */
  scriptHashes?: string[]
  /**
   * Allow Cloudflare Turnstile (script + challenge frame) on the web shell.
   * Defaults to: demo mode is on AND a Turnstile site key is configured. Off
   * everywhere else, so no other deployment's policy names a third party.
   */
  turnstile?: boolean
  /**
   * The payment frame's origin on the web shell. Defaults to
   * LIAISON_PAY_FRAME_ORIGIN in the managed edition (read per call), else none.
   */
  payFrameOrigin?: string | null
  /**
   * A public page a client opens (the token page `/a`, the portal): nothing may frame it, not
   * even this origin.
   */
  publicPage?: boolean
}

/**
 * The web pages a client outside the organization opens: the token page and the
 * client portal (its sign-in page and shell). They are served by the SPA fallback
 * like any route, with the public surface's headers on top (no referrer, no
 * index, never framed).
 */
export const PUBLIC_PAGE_PATHS: readonly string[] = ["/a", "/portal"]

export function isPublicPagePath(pathname: string): boolean {
  return PUBLIC_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

function payFrameOrigin(explicit: string | null | undefined): string | null {
  if (explicit !== undefined) return explicit
  return isManagedEdition() ? (env.LIAISON_PAY_FRAME_ORIGIN ?? null) : null
}

export function contentSecurityPolicy(options: ContentSecurityPolicyOptions = {}): string {
  const storageOrigin =
    options.storageOrigin === undefined ? browserStorageOrigin() : options.storageOrigin
  const storageSource = storageOrigin ? ` ${storageOrigin}` : ""
  const rtcSource = rtcConnectSources(
    options.rtcUrl === undefined ? (liveKitConfig()?.publicUrl ?? null) : options.rtcUrl,
  )
  const shell = options.scriptHashes !== undefined
  const scriptHashes = (options.scriptHashes ?? []).map((h) => ` ${h}`).join("")
  const turnstile =
    shell && (options.turnstile ?? (isDemoModeEnabled() && Boolean(env.TURNSTILE_SITE_KEY)))
  const turnstileSource = turnstile ? ` ${TURNSTILE_ORIGIN}` : ""
  const payFrame = shell ? payFrameOrigin(options.payFrameOrigin) : null
  // App screens on origins of their own (LIAISON_APP_FRAME_ORIGIN_TEMPLATE): the page frames
  // `<app>--<org>` hosts of that one domain (lib/app-frame-host.ts).
  const appFrames = shell ? appFrameSource() : null
  const frameSources = `${turnstileSource}${payFrame ? ` ${payFrame}` : ""}${appFrames ? ` ${appFrames}` : ""}`
  return [
    "default-src 'self'",
    // The web shell compiles one WebAssembly module: the Argon2id that opens a
    // LEGACY mailbox password row (packages/mailbox-crypto,
    // legacy-passphrase-kdf.ts; new rows use PBKDF2 through WebCrypto). Without
    // it such a row could not be unlocked in the browser. 'wasm-unsafe-eval'
    // allows WASM compilation only; JavaScript eval stays blocked.
    `script-src 'self'${shell ? " 'wasm-unsafe-eval'" : ""}${scriptHashes}${turnstileSource}`,
    // The mailbox crypto worker (spec section 3.3). No browser can SRI-pin a
    // worker, so the page fetches its source, hashes it against a hash baked in
    // at build time and boots it from a blob URL on a match. That boot needs
    // `blob:` here: without an explicit worker-src it falls back to
    // `default-src 'self'` and the browser blocks it. `blob:` is scoped to
    // workers only, so it widens nothing for scripts on the page.
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data:${shell ? " blob:" : ""} https:${storageSource}`,
    `connect-src 'self' wss:${storageSource}${rtcSource}`,
    `font-src 'self'${shell ? " data:" : ""}`,
    // Web shell only: a document PDF shows in a frame from a blob: URL this page
    // made from bytes it fetched (object-src stays 'none'). Such a frame inherits
    // this policy, so no script of its own runs, and markup cannot make a blob.
    // 'self' is here because frame-src replaces default-src for frames, as it
    // did before. The demo door's invisible Turnstile challenge also runs in a
    // frame from its own origin: only a demo deployment with a site key names it.
    // The managed edition's Billing page embeds its payment frame
    // (LIAISON_PAY_FRAME_ORIGIN); no other edition names it.
    ...(shell ? [`frame-src 'self' blob:${frameSources}`] : []),
    // The blob frame above inherits this directive too, and WebKit applies it to the blob
    // itself: under 'none' the frame stayed empty there. So the web shell says 'self': another
    // origin still cannot frame it, an app's frame is a sandbox with an opaque origin, and the
    // file routes never serve HTML inline. Everything else keeps 'none'.
    `frame-ancestors ${shell && !options.publicPage ? "'self'" : "'none'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ")
}

/** The header set every response carries, whatever its content type. */
export const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // Microphone for the app's own origin only: dictation records through
  // getUserMedia in the composer. Embedded frames get nothing. With calls
  // configured the camera and screen capture join it (`permissionsPolicy`).
  "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
}

/**
 * The Permissions-Policy for this deployment. Calls configured (LIVEKIT_*,
 * modules/calls/config.ts): a call publishes the mic, the camera and a shared
 * screen (getDisplayMedia), for the app's own origin only. Not configured: the
 * policy stays the base one, so a deployment without calls grants no camera.
 * `rtcUrl` as for `contentSecurityPolicy` (undefined: the deployment's own).
 */
export function permissionsPolicy(rtcUrl?: string | null): string {
  const configured = rtcUrl === undefined ? liveKitConfig() !== null : rtcUrl !== null
  return configured
    ? "camera=(self), microphone=(self), display-capture=(self), geolocation=()"
    : (BASE_SECURITY_HEADERS["Permissions-Policy"] as string)
}

/** CSP hash sources for each inline (src-less) `<script>` of an HTML document. */
export function inlineScriptHashes(html: string | Uint8Array): string[] {
  const text = typeof html === "string" ? html : new TextDecoder().decode(html)
  const hashes: string[] = []
  for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
    if (/\bsrc\s*=/i.test(m[1] ?? "")) continue
    hashes.push(
      `'sha256-${createHash("sha256")
        .update(m[2] ?? "")
        .digest("base64")}'`,
    )
  }
  return hashes
}

/**
 * Headers for the web shell and static assets, which lib/server.ts answers
 * before Hono (and so before the middleware below) runs. An HTML document
 * also gets the CSP, with its own inline scripts pinned by hash; other assets
 * (js, css, images) carry the base set only, since a CSP governs documents.
 */
export function webShellHeaders(options: {
  html: string | Uint8Array | null
  storageOrigin?: string | null
  rtcUrl?: string | null
  /** The document answers a public page's path (`isPublicPagePath`). */
  publicPage?: boolean
}): Record<string, string> {
  const headers: Record<string, string> = {
    ...BASE_SECURITY_HEADERS,
    "Permissions-Policy": permissionsPolicy(options.rtcUrl),
  }
  if (options.html !== null) {
    headers["Content-Security-Policy"] = contentSecurityPolicy({
      storageOrigin: options.storageOrigin,
      rtcUrl: options.rtcUrl,
      scriptHashes: inlineScriptHashes(options.html),
      publicPage: options.publicPage,
    })
  }
  if (options.publicPage) {
    headers["Referrer-Policy"] = PUBLIC_SURFACE_HEADERS["Referrer-Policy"] as string
    headers["X-Robots-Tag"] = PUBLIC_SURFACE_HEADERS["X-Robots-Tag"] as string
  }
  return headers
}

export function securityHeaders(options: SecurityHeadersOptions = {}): MiddlewareHandler {
  const { publicPrefixes = [], ...cspOptions } = options
  return async (c, next) => {
    await next()
    if (publicPrefixes.some((p) => c.req.path.startsWith(p))) {
      for (const [name, value] of Object.entries(PUBLIC_SURFACE_HEADERS)) c.header(name, value)
      c.header("X-Frame-Options", BASE_SECURITY_HEADERS["X-Frame-Options"] as string)
      c.header("Content-Security-Policy", contentSecurityPolicy(cspOptions))
    }
    c.header("X-Content-Type-Options", BASE_SECURITY_HEADERS["X-Content-Type-Options"] as string)
    c.header(
      "Strict-Transport-Security",
      BASE_SECURITY_HEADERS["Strict-Transport-Security"] as string,
    )
    // A route that set its OWN policy or referrer rule set a stricter one on
    // purpose (a served upload is sandboxed, the desktop sign-in handoff page
    // allows exactly one hashed stylesheet), and the default below is looser
    // than either. Overwriting them silently undid that hardening. A route's own
    // framing rule is kept too: the app frame document (modules/apps/app-frame.ts)
    // is framed by this origin's pages, and pins that in its policy.
    const own = c.res.headers
    // The frame document on an app frame host is framed by its org's page on another
    // origin: its policy's `frame-ancestors` names exactly that page, and an
    // X-Frame-Options (which cannot name another origin) would forbid it.
    const frameDocument =
      own.get("Content-Security-Policy")?.includes("frame-ancestors http") === true &&
      appFrameHostOf(effectiveRequest(c).host) !== null
    if (!own.has("X-Frame-Options") && !frameDocument)
      c.header("X-Frame-Options", BASE_SECURITY_HEADERS["X-Frame-Options"] as string)
    if (!own.has("Referrer-Policy"))
      c.header("Referrer-Policy", BASE_SECURITY_HEADERS["Referrer-Policy"] as string)
    c.header("Permissions-Policy", permissionsPolicy())
    if (own.has("Content-Security-Policy")) return
    c.header("Content-Security-Policy", contentSecurityPolicy(cspOptions))
  }
}
