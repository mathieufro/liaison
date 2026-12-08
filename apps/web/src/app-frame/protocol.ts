// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE MESSAGES BETWEEN AN ISOLATED APP'S FRAME AND THE PAGE.
//
// A frame served on an app's own origin (LIAISON_APP_FRAME_ORIGIN_TEMPLATE) and its
// page talk with exact target origins both ways: the page posts to the frame's
// origin and hears only it; the frame posts to the parent origin its server
// baked into the document and drops any other.
//
// Inside the desktop shell the page holds the shell's bridge (local sessions,
// files, the node). An installed app's UI bundle that did not ship with the
// client build therefore never runs in the page: it runs in a sandboxed iframe (`sandbox="allow-scripts allow-forms"`, an opaque origin,
// no shell bridge), and reaches Liaison only through these messages, which the
// page answers with the same host services a bundle in the page used
// (`@liaison/host`): the API under the user's session, the app's own tools,
// connection flows, in-app navigation, entity changes, a toast.
//
// Every message is a plain object (structured clone), checked by shape on
// arrival; anything else is dropped. A call to a method this page does not
// offer (a frame built against a newer host) keeps its id and is answered
// `{ ok: false, error: "unsupported", method }`, so the frame never waits.

/** The services an isolated app may call, and nothing else. */
export const FRAME_METHODS = [
  "fetch",
  "invokeTool",
  "openConnect",
  "openConnectDialog",
  "fetchBlob",
  "navigate",
  "openTab",
  "toast",
  "setOpenRecord",
  // Host API 1.3: typed calls answered by the page for this app only
  // (framework/host-app-calls.ts), so the frame never needs a kernel route.
  "openFile",
  "listDocumentTemplates",
  "printDocuments",
  "listMyApprovals",
  "decideApproval",
  "editApproval",
  "openExternal",
  "openRecord",
  "openApprovals",
  // Host API 1.6: what the sandbox takes away from a frame (dialogs, downloads,
  // popups, storage, the clipboard), each drawn or done by the host, and the
  // tab the frame sits in (docs/app-sandbox.md, "Host API 1.6").
  "confirm",
  "openBlob",
  "openPage",
  "storageGet",
  "storageSet",
  "storageRemove",
  "storageKeys",
  "copyText",
  "notify",
  "tabLabel",
  "closeTab",
] as const
export type FrameMethod = (typeof FRAME_METHODS)[number]

/**
 * The global a shell that isolates installed apps publishes before the page
 * loads: the URL of its frame document (the desktop shell's own
 * `liaison-frame:` scheme, src-tauri/src/app_frame.rs). Absent, there is no
 * frame to run an app in, and the page behaves as before.
 */
export const APP_FRAME_URL_GLOBAL = "__LIAISON_APP_FRAME_URL__"

/** The frame document's URL, or null when this shell publishes none. */
export function appFrameUrl(): string | null {
  const raw = (globalThis as Record<string, unknown>)[APP_FRAME_URL_GLOBAL]
  if (typeof raw !== "string") return null
  try {
    const url = new URL(raw)
    // The shell's own frame scheme, never a web origin.
    return url.protocol === "liaison-frame:" || url.hostname === "liaison-frame.localhost"
      ? url.href
      : null
  } catch {
    return null
  }
}

/** Page -> frame. */
export type HostToFrame =
  | {
      kind: "init"
      app: string
      exportName: string
      /** The UI bundle's source, fetched by the page from the bound server. */
      source: string
      props: Record<string, FrameProp>
      locale: string
      theme: string | null
      /** The page's stylesheets, so the app looks like the rest of Liaison. */
      css: string
      /** The page's origin, for an app that posts to it with a concrete
       *  target origin (`@liaison/app-ui` `createIframeBridge`). */
      hostOrigin: string
      /** The page's path and query (`/<app>/orders?status=open`), for an app that
       *  marks where the reader is (host API 1.1). Absent from an older page. */
      path?: string
      /** Org and person, never a token (host API 1.3, `getContext()`). */
      context?: FrameContext | null
      /**
       * The contributions to this app's own slots the page can draw (host API 1.6),
       * by slot key (`<app>.<slot>`): `mountSlot` resolves at once against it.
       */
      slots?: Record<string, FrameSlotContribution[]>
      /**
       * The view's `resolveLabel` export when it is a tab type that names one (host
       * API 1.6): the frame runs it with the tab's `entityId` and posts `tabLabel`.
       */
      labelExport?: string
      /** Whether the tab holding the frame is the active one (host API 1.6). */
      active?: boolean
      /** The page's resync count, which later `activate` messages compare with (1.6). */
      resync?: number
    }
  | { kind: "props"; props: Record<string, FrameProp> }
  /** The page moved to another route (host API 1.1). */
  | { kind: "path"; path: string }
  | { kind: "locale"; locale: string }
  | { kind: "result"; id: number; ok: true; value: unknown }
  /** A refusal: `code` is the server's machine code when it named one (`applies_required`). */
  | { kind: "result"; id: number; ok: false; error: string; method?: string; code?: string }
  | { kind: "entityChange"; subscription: number; events: unknown[] }
  /**
   * The tab holding the frame became active or inactive, or the page resynced
   * after a reconnect (`resync` grew): `app.createResource` revalidates (1.6).
   */
  | { kind: "activate"; active: boolean; resync: number }
  /** The height the host's drawing over an anchor takes; the frame reserves it (1.6). */
  | { kind: "anchorHeight"; id: number; height: number }
  /**
   * The page's look changed, and on the native apps right after `init`: `theme` (`light` or
   * `dark`) becomes the frame root's `data-theme`, `fontScale` (the system text size, native
   * only) its `--liaison-font-scale`, which the native frame stylesheet sizes text by.
   */
  | { kind: "appearance"; theme: string | null; fontScale?: number }

/** Frame -> page. */
export type FrameToHost =
  | { kind: "ready" }
  | { kind: "call"; id: number; method: FrameMethod; args: unknown[] }
  /** A call to a method outside `FRAME_METHODS`: answered as unsupported, never run. */
  | { kind: "unsupported"; id: number; method: string }
  | { kind: "subscribe"; subscription: number; keys: string[]; debounceMs?: number }
  | { kind: "unsubscribe"; subscription: number }
  /**
   * The frame's content height; [empty]: its view drew nothing (a slot panel with nothing to
   * show), so a host that gives the view a whole screen can say so instead of a blank page.
   */
  | { kind: "height"; height: number; empty?: boolean }
  /** The bundle has no such export: the page shows its own notice instead of the frame. */
  | { kind: "missingExport" }
  /** An uncaught error or rejection in the frame (1.6): counted and logged by the page. */
  | { kind: "frameError"; message: string }
  /**
   * A place in the frame where the host draws something the frame cannot (1.6):
   * another app's slot contribution or the record's discussion. `rect` is in
   * frame document coordinates (the frame never scrolls: it reports its height).
   */
  | ({ kind: "anchor"; id: number; rect: FrameRect; visible: boolean } & FrameAnchorTarget)
  /** The anchor is gone (its component unmounted). */
  | { kind: "anchorRemove"; id: number }

/** Who and where the frame's app is (host API 1.3): ids, names, locale; never a token. */
export interface FrameContext {
  orgId: string
  orgName: string
  locale: string
  user: { id: string; name: string; locale: string }
}

/** A contribution to one of the frame app's own slots (host API 1.6). */
export interface FrameSlotContribution {
  app: string
  id: string
}

/** A rectangle in the frame's document, in CSS pixels. */
export interface FrameRect {
  top: number
  left: number
  width: number
  height: number
}

/** What the host draws over an anchor. */
export type FrameAnchorTarget =
  | { target: "slot"; slot: string; app: string; contribution: string; entityId?: string }
  | {
      target: "discussion"
      entityType: string
      entityId: string
      testId?: string
      emptyText?: string
      placeholder?: string
      sendLabel?: string
      prefill?: string
    }

/**
 * A prop that crosses the frame (host API 1.6): structured-clone data, so
 * strings, numbers, booleans, null, and arrays and plain objects of them.
 * Functions (and anything a structured clone cannot carry) are dropped.
 */
export type FrameProp =
  | string
  | number
  | boolean
  | null
  | FrameProp[]
  | { [key: string]: FrameProp }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The frame's message, or null when it is not one of ours. */
export function parseFrameMessage(data: unknown): FrameToHost | null {
  if (!isRecord(data) || typeof data.kind !== "string") return null
  switch (data.kind) {
    case "ready":
      return { kind: "ready" }
    case "missingExport":
      return { kind: "missingExport" }
    case "call": {
      if (
        typeof data.id !== "number" ||
        !Number.isSafeInteger(data.id) ||
        typeof data.method !== "string" ||
        !Array.isArray(data.args)
      ) {
        return null
      }
      if (!(FRAME_METHODS as readonly string[]).includes(data.method)) {
        return { kind: "unsupported", id: data.id, method: data.method.slice(0, 100) }
      }
      return { kind: "call", id: data.id, method: data.method as FrameMethod, args: data.args }
    }
    case "subscribe":
      if (
        typeof data.subscription === "number" &&
        Array.isArray(data.keys) &&
        data.keys.every((k) => typeof k === "string")
      ) {
        return {
          kind: "subscribe",
          subscription: data.subscription,
          keys: data.keys as string[],
          ...(typeof data.debounceMs === "number" ? { debounceMs: data.debounceMs } : {}),
        }
      }
      return null
    case "unsubscribe":
      return typeof data.subscription === "number"
        ? { kind: "unsubscribe", subscription: data.subscription }
        : null
    case "height":
      if (typeof data.height !== "number" || !Number.isFinite(data.height)) return null
      return typeof data.empty === "boolean"
        ? { kind: "height", height: data.height, empty: data.empty }
        : { kind: "height", height: data.height }
    case "frameError":
      return {
        kind: "frameError",
        message: typeof data.message === "string" ? data.message.slice(0, 500) : "",
      }
    case "anchor":
      return parseAnchor(data)
    case "anchorRemove":
      return typeof data.id === "number" && Number.isSafeInteger(data.id)
        ? { kind: "anchorRemove", id: data.id }
        : null
    default:
      return null
  }
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function optionalText(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined
}

const ANCHOR_NAME = /^[A-Za-z0-9][\w.:-]{0,199}$/

function parseAnchor(data: Record<string, unknown>): FrameToHost | null {
  const { id, rect, visible } = data
  if (typeof id !== "number" || !Number.isSafeInteger(id) || !isRecord(rect)) return null
  if (![rect.top, rect.left, rect.width, rect.height].every(finite)) return null
  const base = {
    kind: "anchor" as const,
    id,
    rect: {
      top: rect.top as number,
      left: rect.left as number,
      width: Math.max(0, rect.width as number),
      height: Math.max(0, rect.height as number),
    },
    visible: visible === true,
  }
  if (data.target === "slot") {
    const { slot, app, contribution, entityId } = data
    if (
      typeof slot !== "string" ||
      !ANCHOR_NAME.test(slot) ||
      typeof app !== "string" ||
      !ANCHOR_NAME.test(app) ||
      typeof contribution !== "string" ||
      !ANCHOR_NAME.test(contribution)
    ) {
      return null
    }
    return {
      ...base,
      target: "slot",
      slot,
      app,
      contribution,
      ...(typeof entityId === "string" ? { entityId: entityId.slice(0, 200) } : {}),
    }
  }
  if (data.target === "discussion") {
    const { entityType, entityId } = data
    if (
      typeof entityType !== "string" ||
      !ANCHOR_NAME.test(entityType) ||
      typeof entityId !== "string" ||
      entityId.length === 0 ||
      entityId.length > 200
    ) {
      return null
    }
    const extra: Record<string, string> = {}
    for (const key of ["testId", "emptyText", "placeholder", "sendLabel"] as const) {
      const text = optionalText(data[key], 200)
      if (text !== undefined) extra[key] = text
    }
    const prefill = optionalText(data.prefill, 4_000)
    if (prefill !== undefined) extra.prefill = prefill
    return { ...base, target: "discussion", entityType, entityId, ...extra }
  }
  return null
}

/**
 * The `@liaison/app-ui` iframe bridge's own message (`ctx-iframe.ts`): a JSON
 * string `{ type, payload }`, answered by nothing. Read as the matching call.
 */
export function parseAppUiBridgeMessage(
  data: unknown,
): { method: FrameMethod; args: unknown[] } | null {
  if (typeof data !== "string" || data.length > 10_000) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !isRecord(parsed.payload)) return null
  const payload = parsed.payload
  if (parsed.type === "toast") return { method: "toast", args: [payload.message, payload.variant] }
  if (parsed.type === "openTab") {
    return { method: "openTab", args: [payload.tabType, payload.entityId, payload.label] }
  }
  // Host API 1.6: the tab the frame sits in closes.
  if (parsed.type === "closeTab") return { method: "closeTab", args: [] }
  return null
}

const MAX_PROP_DEPTH = 8
const MAX_PROP_ENTRIES = 1_000

/**
 * One prop as structured-clone data, or undefined when it cannot cross: a
 * function, a symbol, a class instance (a Date, a Map, a DOM node), a cycle or
 * anything deeper than 8 levels. Arrays keep their crossable items, plain
 * objects their crossable keys.
 */
function frameProp(value: unknown, depth: number, seen: Set<object>): FrameProp | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value !== "object" || depth >= MAX_PROP_DEPTH || seen.has(value)) return undefined
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const out: FrameProp[] = []
      for (const item of value.slice(0, MAX_PROP_ENTRIES)) {
        const crossed = frameProp(item, depth + 1, seen)
        if (crossed !== undefined) out.push(crossed)
      }
      return out
    }
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return undefined
    const out: { [key: string]: FrameProp } = {}
    for (const key of Object.keys(value).slice(0, MAX_PROP_ENTRIES)) {
      const crossed = frameProp((value as Record<string, unknown>)[key], depth + 1, seen)
      if (crossed !== undefined) out[key] = crossed
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/**
 * The props of a component, for the frame: structured-clone data (host API
 * 1.6; before it, primitives only). Functions and class instances are dropped.
 */
export function frameProps(props: Record<string, unknown>): Record<string, FrameProp> {
  const out: Record<string, FrameProp> = {}
  for (const key of Object.keys(props)) {
    const crossed = frameProp(props[key], 0, new Set())
    if (crossed !== undefined) out[key] = crossed
  }
  return out
}

/** The machine code a refused call carries to the frame (`error.code` of a refused tool), or none. */
export function refusalCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(code) ? code : undefined
}
