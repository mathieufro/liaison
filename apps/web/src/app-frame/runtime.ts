// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE RUNTIME INSIDE AN ISOLATED APP'S FRAME (`framework/isolated-app.tsx`).
//
// Built into one classic script (`scripts/build-app-frame.ts`,
// `dist/app-frame-runtime.js`) that the desktop shell inlines, under a
// per-response nonce, into the frame document it serves on its own scheme
// (apps/desktop/src-tauri/src/app_frame.rs). It gives the app's UI bundle what an in-page bundle
// had, without the page:
//
// - its own Solid runtime, behind the bare specifiers `solid-js`,
//   `solid-js/web`, `solid-js/store` (an import map onto blob shims, the frame's
//   counterpart of apps/web/public/_app-runtime/);
// - `globalThis.__liaisonHost`, the `@liaison/host` services, each one a
//   message to the page, which answers it for this app only (`protocol.ts`);
// - the component the page asked for, drawn with the props it sent;
// - the page's path (`currentPath`), and in-app links that move the page, not
//   the frame: a plain click on `<a href="/...">` and an app's own
//   `history.pushState("/...")` become the host's `navigate`, so the frame never
//   leaves its document (the page stops a frame that does);
// - host API 1.6: what the sandbox takes away (dialogs, downloads, popups,
//   storage, the clipboard) as host calls, a blob URL the app opens with
//   `window.open` or an `<a download>` turned into the host's `openBlob`, slots
//   and discussions the host draws over an anchor (`anchor` / `anchorHeight`),
//   the tab's label (`tabLabel`, and a view's `resolveLabel` export), and
//   `app.createResource` revalidated when its tab comes back (`activate`);
// - every uncaught error or rejection reported to the page (`frameError`).
//
// The frame has no token, no network of its own (`connect-src 'none'`) and no
// shell bridge: everything goes through the page's answer.

import * as solid from "solid-js"
import { createComponent, createEffect, createResource, createSignal } from "solid-js"
import * as solidStore from "solid-js/store"
import { createStore, reconcile } from "solid-js/store"
import * as solidWeb from "solid-js/web"
import { render } from "solid-js/web"
import type {
  FrameAnchorTarget,
  FrameContext,
  FrameMethod,
  FrameProp,
  FrameRect,
  FrameSlotContribution,
  FrameToHost,
  HostToFrame,
} from "./protocol"

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/** A module that re-exports one namespace from a global, as a blob URL. */
function shimUrl(global: string, namespace: Record<string, unknown>): string {
  const lines = [`const m = globalThis.${global};`]
  for (const key of Object.keys(namespace)) {
    if (key !== "default" && IDENTIFIER.test(key)) lines.push(`export const ${key} = m.${key};`)
  }
  return URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/javascript" }))
}

/** A path on the page's own origin: `/...`, never `//host/...`. */
function isPagePath(url: unknown): url is string {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//")
}

/**
 * The page path a click follows, or null: the nearest link around the click
 * target, opening in this browsing context, not a download, its `href` a page path.
 */
function pageLinkOf(event: MouseEvent): string | null {
  for (const node of event.composedPath()) {
    const el = node as Element
    if (typeof el.getAttribute !== "function" || el.localName !== "a") continue
    if (!el.hasAttribute("href")) return null
    const target = el.getAttribute("target")
    if ((target && target !== "_self") || el.hasAttribute("download")) return null
    const href = el.getAttribute("href")
    return isPagePath(href) ? href : null
  }
  return null
}

/**
 * The outside page a click follows, or null: the nearest link around the click
 * target, not a download, its `href` an https URL off the frame's own origin
 * (`target="_blank"` or not). The frame cannot open it itself (no popups, and
 * the page stops a frame that loads a second document): the host opens it, at
 * once for a host the app declares, after the person's confirm for any other (D31).
 */
function externalLinkOf(event: MouseEvent, base: string, ownOrigin: string): string | null {
  for (const node of event.composedPath()) {
    const el = node as Element
    if (typeof el.getAttribute !== "function" || el.localName !== "a") continue
    const href = el.getAttribute("href")
    if (href === null || el.hasAttribute("download") || isPagePath(href)) return null
    let url: URL
    try {
      url = new URL(href, base)
    } catch {
      return null
    }
    if (url.protocol !== "https:" || url.origin === ownOrigin) return null
    return url.href
  }
  return null
}

/**
 * The page's origin a frame served on an app's own origin was given by its server
 * (`<meta name="liaison-parent-origin">`), or null for an opaque or shell frame.
 */
export function bakedParentOrigin(doc: Document): string | null {
  const content = doc.querySelector('meta[name="liaison-parent-origin"]')?.getAttribute("content")
  if (!content) return null
  try {
    const url = new URL(content)
    return /^https?:$/.test(url.protocol) && url.origin === content ? content : null
  } catch {
    return null
  }
}

/** How long a resource stays fresh before its tab's return refetches it (the page's default). */
const STALE_AFTER_MS = 60_000

/** The name a blob opened with `window.open` is saved under: the type's usual extension. */
function blobFilename(blob: Blob): string {
  const type = blob.type.split(";")[0]?.trim().toLowerCase() ?? ""
  const ext: Record<string, string> = {
    "application/pdf": "pdf",
    "text/csv": "csv",
    "text/plain": "txt",
    "application/json": "json",
    "application/xml": "xml",
    "text/xml": "xml",
    "image/png": "png",
    "image/jpeg": "jpg",
  }
  return ext[type] ? `document.${ext[type]}` : "document"
}

/** `<host>.<slot>.<kind>` -> the registry's `<host>.<slot>` (as the page keys slots). */
function slotKey(slot: string): string {
  const parts = slot.split(".")
  return parts.length === 3 ? `${parts[0]}.${parts[1]}` : slot
}

function isElement(value: unknown): value is HTMLElement {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { getBoundingClientRect?: unknown }).getBoundingClientRect === "function" &&
    typeof (value as { style?: unknown }).style === "object"
  )
}

/** One anchor the host draws over, as the frame keeps it. */
interface Anchor {
  el: HTMLElement
  target: FrameAnchorTarget
  last: string
}

/** The frame root's custom property the native frame stylesheet sizes text by. */
export const FONT_SCALE_PROPERTY = "--liaison-font-scale"
/** The text sizes a frame takes: the system's smallest to its largest accessibility size. */
const FONT_SCALE_MIN = 0.8
const FONT_SCALE_MAX = 3.2

/**
 * The page's theme and text size on the frame's root (`init`, `appearance`). Only the two
 * themes the stylesheet knows are taken; anything else keeps what the root has.
 */
export function applyAppearance(root: HTMLElement, theme: unknown, fontScale?: unknown): void {
  if (theme === "light" || theme === "dark") root.setAttribute("data-theme", theme)
  if (typeof fontScale === "number" && Number.isFinite(fontScale)) {
    const scale = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, fontScale))
    root.style.setProperty(FONT_SCALE_PROPERTY, String(Math.round(scale * 100) / 100))
  }
}

/**
 * Whether the view drew nothing in [root]: no element and no text (a slot panel that shows only
 * when it has something, still empty). The host may then say so instead of a blank screen.
 */
export function contentEmpty(root: Element): boolean {
  return root.firstElementChild === null && (root.textContent ?? "").trim() === ""
}

export function startFrameRuntime(win: Window & typeof globalThis = window): void {
  const parent = win.parent
  // On its own origin the frame speaks to its org's page only: posts carry that
  // exact target, and a message from any other origin is dropped.
  const parentOrigin = bakedParentOrigin(win.document)
  const send = (message: FrameToHost) => parent.postMessage(message, parentOrigin ?? "*")
  const pending = new Map<number, Pending>()
  const changeListeners = new Map<number, (events: unknown[]) => void>()
  let nextId = 1
  const [locale, setLocale] = createSignal("en")
  // The page's path and query, which the page sends on init and on each route change.
  const [path, setPath] = createSignal("")
  const [props, setProps] = createStore<Record<string, FrameProp>>({})
  let context: FrameContext | null = null
  // Whether this frame's tab is the active one, and the page's resync count (1.6).
  const [active, setActive] = createSignal(true)
  const [resync, setResync] = createSignal(0)
  // The contributions to this app's own slots the page can draw, by slot key (1.6).
  let slotContributions: Record<string, FrameSlotContribution[]> = {}

  const call = (method: FrameMethod, args: unknown[]): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      send({ kind: "call", id, method, args })
    })

  const postTabLabel = (label: string | null | undefined) => {
    const next = typeof label === "string" ? label.trim() : ""
    if (next) void call("tabLabel", [next.slice(0, 200)]).catch(() => {})
  }

  // Anchors the host draws over (1.6). Each reports where it sits, at most once
  // a frame, whenever the layout may have moved it; the host answers the height
  // its drawing takes, which the anchor reserves.
  const anchors = new Map<number, Anchor>()
  let layoutQueued = false
  const reportAnchors = () => {
    layoutQueued = false
    const scrollX = win.scrollX || 0
    const scrollY = win.scrollY || 0
    for (const [id, anchor] of anchors) {
      const box = anchor.el.getBoundingClientRect()
      const rect: FrameRect = {
        top: Math.round(box.top + scrollY),
        left: Math.round(box.left + scrollX),
        width: Math.round(box.width),
        height: Math.round(box.height),
      }
      // An anchor in a hidden part of the screen (`display: none`) has no box.
      const visible = anchor.el.isConnected && box.width > 0
      const key = JSON.stringify([rect, visible])
      if (key === anchor.last) continue
      anchor.last = key
      send({ kind: "anchor", id, rect, visible, ...anchor.target })
    }
  }
  const queueLayout = () => {
    if (layoutQueued || anchors.size === 0) return
    layoutQueued = true
    const raf = win.requestAnimationFrame?.bind(win)
    if (raf) raf(reportAnchors)
    else setTimeout(reportAnchors, 16)
  }
  let layoutWatch: { disconnect: () => void } | null = null
  const watchLayout = () => {
    if (layoutWatch) return
    const resize =
      typeof win.ResizeObserver === "function" ? new win.ResizeObserver(queueLayout) : null
    resize?.observe(win.document.documentElement)
    const mutate =
      typeof win.MutationObserver === "function" ? new win.MutationObserver(queueLayout) : null
    mutate?.observe(win.document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    win.addEventListener("resize", queueLayout)
    layoutWatch = {
      disconnect: () => {
        resize?.disconnect()
        mutate?.disconnect()
        win.removeEventListener("resize", queueLayout)
      },
    }
  }
  const mountAnchor = (el: HTMLElement, target: FrameAnchorTarget) => {
    const id = nextId++
    anchors.set(id, { el, target, last: "" })
    watchLayout()
    queueLayout()
    return {
      resolved: true,
      dispose: () => {
        if (!anchors.delete(id)) return
        el.style.minHeight = ""
        send({ kind: "anchorRemove", id })
        if (anchors.size === 0) {
          layoutWatch?.disconnect()
          layoutWatch = null
        }
      },
    }
  }

  const host = {
    fetch: (path: string, init?: { method?: string; body?: unknown }) =>
      call("fetch", [
        path,
        init
          ? {
              ...(init.method ? { method: init.method } : {}),
              ...(typeof init.body === "string" ? { body: init.body } : {}),
            }
          : undefined,
      ]),
    invokeTool: (_app: string, tool: string, args: Record<string, unknown>) =>
      call("invokeTool", [tool, args]),
    openConnect: async (
      _app: string,
      opts?: { connectionName?: string; params?: Record<string, string> },
    ) => {
      await call("openConnect", [opts ?? {}])
    },
    openConnectDialog: (
      _app: string,
      opts?: { connectionName?: string; identifier?: string; fields?: string[] },
    ) => call("openConnectDialog", [opts ?? {}]),
    // The frame never holds the user's token.
    accessToken: () => null,
    fetchBlob: (path: string) => call("fetchBlob", [path]),
    navigate: (target: string) => {
      void call("navigate", [target]).catch(() => {})
    },
    currentPath: () => path(),
    locale: () => locale(),
    // The page keeps the record for the tab this frame sits in, and drops it when
    // the frame goes away with its tab.
    trackOpenRecord: (_app: string, entityType: string, id: () => string | null | undefined) => {
      createEffect(() => {
        void call("setOpenRecord", [entityType, id() ?? null]).catch(() => {})
      })
    },
    // The page's stale-on-activation and resync revalidation (1.6): refetched when the
    // tab comes back after `staleAfterMs`, and after every resync, keeping the value meanwhile.
    createResource: <T>(fetcher: () => T | Promise<T>, opts?: { staleAfterMs?: number }) => {
      const staleAfterMs = opts?.staleAfterMs ?? STALE_AFTER_MS
      let fetchedAt = 0
      let resolvedOnce = false
      let wasActive = active()
      let seenResync = resync()
      const made = createResource(async () => {
        const value = await fetcher()
        fetchedAt = Date.now()
        resolvedOnce = true
        return value
      })
      const refetch = made[1].refetch
      createEffect(() => {
        const isActive = active()
        const version = resync()
        if (!resolvedOnce) {
          wasActive = isActive
          seenResync = version
          return
        }
        const activated = isActive && !wasActive
        wasActive = isActive
        if (version !== seenResync) {
          seenResync = version
          void refetch()
          return
        }
        if (activated && Date.now() - fetchedAt > staleAfterMs) void refetch()
      })
      return made
    },
    // Another app's contribution to one of this app's own slots, drawn by the host
    // over the anchor (1.6). Resolved when the page listed that contribution at init.
    mountSlot: (
      _app: string,
      anchor: unknown,
      descriptor: { slot: string; app: string; id: string; entityId?: string },
    ) => {
      const key = slotKey(descriptor.slot)
      const known = (slotContributions[key] ?? []).some(
        (c) => c.app === descriptor.app && c.id === descriptor.id,
      )
      if (!known || !isElement(anchor)) return { resolved: false, dispose: () => {} }
      return mountAnchor(anchor, {
        target: "slot",
        slot: key,
        app: descriptor.app,
        contribution: descriptor.id,
        ...(typeof descriptor.entityId === "string" ? { entityId: descriptor.entityId } : {}),
      })
    },
    // The record's discussion, the kernel's panel drawn by the host over the anchor (1.6).
    mountEntityDiscussion: (
      _app: string,
      anchor: unknown,
      descriptor: {
        entityType: string
        entityId: string
        testId?: string
        emptyText?: string
        placeholder?: string
        sendLabel?: string
        prefill?: string
      },
    ) => {
      if (!isElement(anchor) || !descriptor?.entityType || !descriptor.entityId) {
        return { resolved: false, dispose: () => {} }
      }
      const extra: Record<string, string> = {}
      for (const key of ["testId", "emptyText", "placeholder", "sendLabel", "prefill"] as const) {
        const value = descriptor[key]
        if (typeof value === "string") extra[key] = value
      }
      return mountAnchor(anchor, {
        target: "discussion",
        entityType: descriptor.entityType,
        entityId: descriptor.entityId,
        ...extra,
      })
    },
    // Bytes the app holds, opened or saved by the host (1.6); true once handed over.
    openFile: async (file: Blob, filename: string) => {
      await call("openBlob", [file, filename, { disposition: "open" }])
      return true
    },
    openBlob: async (
      _app: string,
      file: Blob,
      filename: string,
      opts?: { disposition?: "open" | "download" },
    ) => {
      await call("openBlob", [
        file,
        filename,
        { disposition: opts?.disposition === "download" ? "download" : "open" },
      ])
    },
    // Host API 1.6, each one answered by the page for this app only.
    confirm: async (
      _app: string,
      message: string,
      opts?: { destructive?: boolean; confirmLabel?: string },
    ) =>
      (await call("confirm", [
        message,
        {
          ...(opts?.destructive === true ? { destructive: true } : {}),
          ...(typeof opts?.confirmLabel === "string" ? { confirmLabel: opts.confirmLabel } : {}),
        },
      ])) === true,
    openPage: async (_app: string, handle: string) => {
      await call("openPage", [handle])
    },
    storage: {
      get: async (_app: string, key: string) => (await call("storageGet", [key])) as string | null,
      set: async (_app: string, key: string, value: string) => {
        await call("storageSet", [key, value])
      },
      remove: async (_app: string, key: string) => {
        await call("storageRemove", [key])
      },
      keys: async (_app: string) => (await call("storageKeys", [])) as string[],
    },
    copyText: async (_app: string, text: string) => (await call("copyText", [text])) === true,
    notify: (_app: string, message: string) => {
      void call("notify", [message]).catch(() => {})
    },
    tabLabel: (_app: string, label: () => string | null | undefined) => {
      createEffect(() => postTabLabel(label()))
    },
    closeTab: () => {
      void call("closeTab", []).catch(() => {})
    },
    // Host API 1.3: answered by the page for this app only (host-app-calls.ts).
    framed: true,
    context: () => context,
    openFileById: async (_app: string, fileId: string, filename: string) => {
      await call("openFile", [fileId, filename])
    },
    listDocumentTemplates: (_app: string, entity: string) =>
      call("listDocumentTemplates", [entity]),
    printDocuments: (_app: string, request: Record<string, unknown>) =>
      call("printDocuments", [request]),
    listMyApprovals: (_app: string) => call("listMyApprovals", []),
    decideApproval: (_app: string, id: string, decision: string, payloadHash?: string) =>
      call("decideApproval", [id, decision, payloadHash ?? null]),
    editApproval: (_app: string, id: string, fields: Record<string, unknown>) =>
      call("editApproval", [id, fields]) as Promise<{
        currentPayload?: Record<string, unknown>
        payloadHash?: string
      }>,
    openExternal: async (_app: string, url: string) => {
      await call("openExternal", [url])
    },
    openRecord: (_app: string, app: string, entity: string, id: string) => {
      void call("openRecord", [app, entity, id]).catch(() => {})
    },
    openApprovals: () => {
      void call("openApprovals", []).catch(() => {})
    },
    onEntityChange: (
      _app: string,
      keys: string | string[],
      cb: (events: unknown[]) => void,
      opts?: { debounceMs?: number },
    ) => {
      const subscription = nextId++
      changeListeners.set(subscription, cb)
      send({
        kind: "subscribe",
        subscription,
        keys: Array.isArray(keys) ? keys : [keys],
        ...(opts?.debounceMs !== undefined ? { debounceMs: opts.debounceMs } : {}),
      })
      return () => {
        changeListeners.delete(subscription)
        send({ kind: "unsubscribe", subscription })
      }
    },
  }

  // An in-app link moves the page. Followed in the frame it would load the
  // frame's own origin at that path (not this app's document), and the page
  // stops a frame that loads a second document. Heard on the window, after the
  // app's own handlers (delegated on the document): a click the app handled
  // itself is left to it, and so is anything a plain left click on a page path is not.
  win.addEventListener("click", (event: Event) => {
    const click = event as MouseEvent
    if (click.defaultPrevented || click.button !== 0) return
    if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return
    const href = pageLinkOf(click)
    if (href !== null) {
      click.preventDefault()
      host.navigate(href)
      return
    }
    // The frame's own document URL (an opaque frame's origin is "null": every https link is off it).
    const here = (win as { location?: Location }).location
    const outside = externalLinkOf(click, here?.href ?? "about:blank", here?.origin ?? "null")
    if (outside === null) return
    click.preventDefault()
    void call("openExternal", [outside]).catch(() => {})
  })

  // An app that moves the URL itself (`history.pushState(state, "", "/<app>/...")`,
  // as a filter does in the page) moves the page too; the frame's own document URL
  // never changes. Anything but a page path is the frame's own history.
  const history = win.history as History | undefined
  if (history) {
    for (const name of ["pushState", "replaceState"] as const) {
      const original = history[name].bind(history)
      history[name] = (...args: Parameters<History["pushState"]>) => {
        const url = args[2]
        if (isPagePath(url)) {
          host.navigate(url)
          return
        }
        original(...args)
      }
    }
  }

  // A blob URL the app made (`URL.createObjectURL`), so that opening it in a new
  // window or saving it through `<a download>`, which the sandbox refuses, goes
  // to the host's `openBlob` with the bytes instead (1.6).
  const blobs = new Map<string, Blob>()
  const urlApi = win.URL as typeof URL | undefined
  if (urlApi && typeof urlApi.createObjectURL === "function") {
    const create = urlApi.createObjectURL.bind(urlApi)
    const revoke = urlApi.revokeObjectURL.bind(urlApi)
    urlApi.createObjectURL = (object: Blob | MediaSource) => {
      const url = create(object)
      if (object instanceof win.Blob) {
        blobs.set(url, object)
        // Bounded: the oldest URL forgets its bytes first.
        if (blobs.size > 50) blobs.delete(blobs.keys().next().value as string)
      }
      return url
    }
    urlApi.revokeObjectURL = (url: string) => {
      blobs.delete(url)
      revoke(url)
    }
  }
  const openBlobUrl = (url: string, disposition: "open" | "download", filename?: string) => {
    const blob = blobs.get(url)
    if (!blob) return false
    void call("openBlob", [blob, filename || blobFilename(blob), { disposition }]).catch(() => {})
    return true
  }
  const nativeOpen = typeof win.open === "function" ? win.open.bind(win) : null
  win.open = ((url?: string | URL, target?: string, features?: string) => {
    if (url !== undefined && openBlobUrl(String(url), "open")) return null
    return nativeOpen ? nativeOpen(url, target, features) : null
  }) as typeof win.open
  const blobDownloadOf = (el: Element | null): { url: string; filename: string } | null => {
    if (!el || el.localName !== "a" || !el.hasAttribute("download")) return null
    const href = el.getAttribute("href") ?? ""
    if (!blobs.has(href)) return null
    return { url: href, filename: el.getAttribute("download") || "" }
  }
  const anchorProto = (win as unknown as { HTMLAnchorElement?: { prototype: HTMLAnchorElement } })
    .HTMLAnchorElement?.prototype
  if (anchorProto) {
    // `a.click()` on an anchor never put in the document dispatches no event the
    // window hears: the download is caught at the call.
    const nativeClick = anchorProto.click
    anchorProto.click = function click(this: HTMLAnchorElement) {
      const download = blobDownloadOf(this)
      if (download && openBlobUrl(download.url, "download", download.filename)) return
      nativeClick.call(this)
    }
  }
  win.addEventListener(
    "click",
    (event: Event) => {
      for (const node of (event as MouseEvent).composedPath()) {
        const download = blobDownloadOf(node as Element)
        if (!download) continue
        event.preventDefault()
        openBlobUrl(download.url, "download", download.filename)
        return
      }
    },
    true,
  )

  // Every uncaught error or rejection, for the page to count and log (1.6).
  const reportError = (message: unknown) =>
    send({ kind: "frameError", message: String(message ?? "").slice(0, 500) })
  win.addEventListener("error", (event: Event) => {
    const e = event as ErrorEvent
    reportError(e.error instanceof Error ? e.error.message : e.message)
  })
  win.addEventListener("unhandledrejection", (event: Event) => {
    const reason = (event as PromiseRejectionEvent).reason
    reportError(reason instanceof Error ? reason.message : reason)
  })

  const g = win as unknown as Record<string, unknown>
  g.__liaisonSolid = solid
  g.__liaisonSolidWeb = solidWeb
  g.__liaisonSolidStore = solidStore
  g.__liaisonHost = host

  // The import map goes in before any module is imported, under the nonce the
  // server gave this document's own script.
  const nonce = (win.document.currentScript as HTMLScriptElement | null)?.nonce ?? ""
  const map = win.document.createElement("script")
  map.type = "importmap"
  if (nonce) map.nonce = nonce
  map.textContent = JSON.stringify({
    imports: {
      "solid-js": shimUrl("__liaisonSolid", solid as unknown as Record<string, unknown>),
      "solid-js/web": shimUrl("__liaisonSolidWeb", solidWeb as unknown as Record<string, unknown>),
      "solid-js/store": shimUrl(
        "__liaisonSolidStore",
        solidStore as unknown as Record<string, unknown>,
      ),
    },
  })
  win.document.head.appendChild(map)

  let started = false
  const start = async (message: Extract<HostToFrame, { kind: "init" }>) => {
    if (started) return
    started = true
    g.__LIAISON_HOST_ORIGIN__ = message.hostOrigin
    context = message.context ?? null
    slotContributions = message.slots ?? {}
    if (typeof message.active === "boolean") setActive(message.active)
    if (typeof message.resync === "number") setResync(message.resync)
    setLocale(message.locale)
    if (typeof message.path === "string") setPath(message.path)
    setProps(reconcile(message.props))
    applyAppearance(win.document.documentElement, message.theme)
    const style = win.document.createElement("style")
    style.textContent = message.css
    win.document.head.appendChild(style)
    const url = URL.createObjectURL(new Blob([message.source], { type: "text/javascript" }))
    const exports = (await import(/* @vite-ignore */ url)) as Record<string, unknown>
    const component = exports[message.exportName]
    const root = win.document.getElementById("app") ?? win.document.body
    if (typeof component !== "function") {
      root.textContent = `This app does not provide ${message.exportName}.`
      send({ kind: "missingExport" })
      return
    }
    render(() => {
      // A tab type's `resolveLabel` export names its tab from inside the frame (1.6).
      const resolveLabel = message.labelExport ? exports[message.labelExport] : undefined
      if (typeof resolveLabel === "function") {
        createEffect(() => {
          const entityId = props.entityId
          if (typeof entityId !== "string" || !entityId) return
          try {
            postTabLabel((resolveLabel as (id: string) => string | null | undefined)(entityId))
          } catch {
            // A resolver that throws keeps the view's label.
          }
        })
      }
      return createComponent(component as solid.Component<Record<string, FrameProp>>, props)
    }, root)
    let lastEmpty: boolean | null = null
    const report = () => {
      lastEmpty = contentEmpty(root)
      send({ kind: "height", height: win.document.documentElement.scrollHeight, empty: lastEmpty })
    }
    new win.ResizeObserver(report).observe(win.document.documentElement)
    // A view that draws its first element (or removes its last) may not change the page's
    // height (a full-screen frame): the host still hears that it is no longer empty.
    if (typeof win.MutationObserver === "function") {
      new win.MutationObserver(() => {
        if (contentEmpty(root) !== lastEmpty) report()
      }).observe(root, { childList: true, characterData: true, subtree: true })
    }
    report()
  }

  win.addEventListener("message", (event: MessageEvent) => {
    // Only the page that holds this frame speaks to it, from the origin it was given.
    if (event.source !== parent) return
    if (parentOrigin !== null && event.origin !== parentOrigin) return
    const message = event.data as HostToFrame | null
    if (!message || typeof message !== "object" || typeof message.kind !== "string") return
    switch (message.kind) {
      case "init":
        void start(message).catch((error: unknown) => {
          const root = win.document.getElementById("app") ?? win.document.body
          root.textContent = "This app could not be shown."
          console.error(error)
        })
        return
      case "props":
        setProps(reconcile(message.props))
        return
      case "locale":
        setLocale(message.locale)
        return
      case "path":
        if (typeof message.path !== "string") return
        setPath(message.path)
        // Apps follow the URL on popstate (a sidebar's active row): tell them.
        if (typeof win.dispatchEvent === "function" && typeof win.PopStateEvent === "function") {
          win.dispatchEvent(new win.PopStateEvent("popstate", { state: null }))
        }
        return
      case "result": {
        const waiting = pending.get(message.id)
        if (!waiting) return
        pending.delete(message.id)
        if (message.ok) waiting.resolve(message.value)
        else {
          // An unsupported method names itself, for an app that falls back.
          const error = new Error(message.error) as Error & { method?: string; code?: string }
          if (message.method !== undefined) error.method = message.method
          // A refused call's machine code, for an app to tell the person what happened.
          if (typeof message.code === "string") error.code = message.code
          waiting.reject(error)
        }
        return
      }
      case "entityChange":
        changeListeners.get(message.subscription)?.(message.events)
        return
      case "activate":
        if (typeof message.active === "boolean") setActive(message.active)
        if (typeof message.resync === "number") setResync(message.resync)
        return
      case "appearance":
        applyAppearance(win.document.documentElement, message.theme, message.fontScale)
        return
      case "anchorHeight": {
        const anchor = anchors.get(message.id)
        if (!anchor || typeof message.height !== "number" || !Number.isFinite(message.height)) {
          return
        }
        anchor.el.style.minHeight = `${Math.max(0, Math.min(message.height, 20_000))}px`
        return
      }
    }
  })
  send({ kind: "ready" })
}

if (typeof window !== "undefined" && window.parent !== window) startFrameRuntime()
