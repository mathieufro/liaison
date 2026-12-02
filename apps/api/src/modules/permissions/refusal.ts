// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * THE ONE SHAPE OF EVERY REFUSAL (owner rule, 2026-12-01: no tool-call refusal for a reason the
 * person cannot understand).
 *
 * A person who holds a tool's scopes gets the call run, at worst as an approval card. When a call
 * is still refused, the refusal says in plain words what blocks it and the concrete way forward:
 * who can do it, the access to request, a direct conversation, a hosted account. Never a bare
 * code or "forbidden".
 *
 * - Missing access (a scope the person lacks) is phrased by `missing-access.ts`: it names the
 *   scopes and the request route.
 * - Every other refusal (what a conversation read, who is in a room, who owns a record, a demo
 *   limit) ends with one `Way forward:` sentence, built here, and carries `details.refusal`.
 * - `explainRefusal` is applied where every refusal leaves the server (the tool exit in
 *   `executeTool`, the REST exit in `errorHandler`, the agent's rewrite in `tool-bridge`). It
 *   routes missing access, keeps a refusal that already explains itself, and gives one that does
 *   not the default way forward, so no 403 leaves without it: said in a tool result, carried in
 *   `details.refusal` of a REST answer, whose words a client may read as a code.
 *
 * The guard `refusal.guard.test.ts` fails when an exit stops applying `explainRefusal`, or when a
 * taint, room or ownership refusal in the source is phrased without this helper.
 */
import {
  isAccessRefusal,
  REQUEST_ACCESS_TOOL,
  withAccessRoute,
} from "~/modules/permissions/missing-access"

/** What a refusal is about, for the agent and the web. */
export type RefusalKind = "access" | "taint" | "room" | "owner" | "demo" | "other"

/** The marker every explained refusal carries in its words. */
export const WAY_FORWARD = "Way forward:"

/** `details.refusal` of an explained refusal. */
export type RefusalExplanation = { kind: RefusalKind; wayForward: string }

/** The way forward of a refusal that names nothing more precise. */
export const DEFAULT_WAY_FORWARD =
  "an administrator of your organization can tell you who may do this, or do it themselves."

/** One `Way forward:` sentence. */
export function wayForwardSentence(wayForward: string): string {
  const text = wayForward.trim()
  return `${WAY_FORWARD} ${text}${/[.!?]$/.test(text) ? "" : "."}`
}

/** A refusal's words: what blocks it, then the way forward. */
export function refusalText(reason: string, wayForward: string): string {
  return `${reason.trimEnd()} ${wayForwardSentence(wayForward)}`
}

/**
 * A refusal that is not about missing access: what blocks it and the way forward (always last),
 * with the details the agent and the web read.
 */
export function explainedRefusal(opts: {
  kind: Exclude<RefusalKind, "access">
  code: string
  reason: string
  wayForward: string
  status?: number
}): {
  code: string
  message: string
  retryable: false
  status: number
  details: { refusal: RefusalExplanation }
} {
  return {
    code: opts.code,
    message: refusalText(opts.reason, opts.wayForward),
    retryable: false,
    status: opts.status ?? 403,
    details: { refusal: { kind: opts.kind, wayForward: opts.wayForward.trim() } },
  }
}

/**
 * A record only its owner may act on. `what` says what was refused ("deleting this table"),
 * `owner` who may ("its owner", "the person who asked for it"), `alternative` any other route.
 */
export function ownerOnlyText(opts: { refused: string; owner: string; alternative?: string }) {
  const reason = `Only ${opts.owner} can do this: ${opts.refused}.`
  const way = `ask ${opts.owner} to do it${opts.alternative ? `, or ${opts.alternative}` : ""}`
  return refusalText(reason, way)
}

/** The way forward a demo workspace's limit offers: an account of one's own. */
export const DEMO_WAY_FORWARD =
  "create a hosted Liaison account, which has no demo limits, and carry on there"

interface RefusalLike {
  message: string
  code?: string
  status?: number
  details?: Record<string, unknown>
}

/** A refusal code the source gives a refusal of its own kind (never an access refusal). */
const OWN_REFUSAL_CODES = /^(E_SCOPE_TAINT|E_ROOM_|E_DISCLOSURE_|E_NOT_A_PARTICIPANT|demo_)/

function isRefusal(err: RefusalLike): boolean {
  if (err.status === 403) return true
  if (err.status !== undefined) return false
  if (isAccessRefusal(err)) return err.code !== undefined
  return err.code !== undefined && OWN_REFUSAL_CODES.test(err.code)
}

function explanationIn(err: RefusalLike): RefusalExplanation | null {
  const refusal = err.details?.refusal as Partial<RefusalExplanation> | undefined
  if (refusal && typeof refusal.wayForward === "string" && typeof refusal.kind === "string") {
    return refusal as RefusalExplanation
  }
  return null
}

function kindOf(code: string | undefined): RefusalKind {
  if (code === undefined) return "other"
  if (code.startsWith("E_SCOPE_TAINT")) return "taint"
  if (code.startsWith("E_ROOM_") || code.startsWith("E_DISCLOSURE_")) return "room"
  if (code.startsWith("demo_")) return "demo"
  return "other"
}

/**
 * A refusal as it leaves the server: missing access is routed (missing-access.ts); a refusal
 * that already says its way forward gains `details.refusal`; any other refusal is given the
 * default way forward. Anything that is not a refusal is returned as it is.
 */
export function explainRefusal<E extends RefusalLike>(
  err: E,
  opts: { say?: boolean } = {},
): E & { details?: Record<string, unknown> } {
  return keepMarks(err, explained(err, opts))
}

/**
 * The refusal's own marks travel with its explained copy: a non-enumerable symbol (the
 * platform's taint refusal, a call refused before its handler ran) is lost by a spread, and
 * without it the MCP gateway recorded a refused read's scopes as read (scope-taint.ts).
 */
function keepMarks<T extends object>(from: object, to: T): T {
  if (to === from) return to
  for (const key of Object.getOwnPropertySymbols(from)) {
    if (Object.getOwnPropertyDescriptor(to, key)) continue
    Object.defineProperty(to, key, Object.getOwnPropertyDescriptor(from, key) as PropertyDescriptor)
  }
  return to
}

function explained<E extends RefusalLike>(
  err: E,
  opts: { say?: boolean },
): E & { details?: Record<string, unknown> } {
  if (!isRefusal(err)) return err
  const routed = withAccessRoute(err)
  if (explanationIn(routed)) return routed
  if (Array.isArray(routed.details?.missingScopes)) {
    const scopes = (routed.details.missingScopes as unknown[]).filter(
      (s): s is string => typeof s === "string",
    )
    return {
      ...routed,
      details: {
        ...routed.details,
        refusal: {
          kind: "access",
          wayForward: `ask for ${scopes.join(", ")} with ${REQUEST_ACCESS_TOOL}`,
        },
      },
    }
  }
  const said = routed.message.indexOf(WAY_FORWARD)
  if (said !== -1) {
    // The way forward closes the refusal: everything after its marker.
    const wayForward = routed.message.slice(said + WAY_FORWARD.length).trim()
    return {
      ...routed,
      details: { ...routed.details, refusal: { kind: kindOf(routed.code), wayForward } },
    }
  }
  return {
    ...routed,
    // A REST answer keeps its words (a client may read them as a code): its way forward rides
    // in the details. A tool result is read by the agent, so it says it.
    message: opts.say === false ? routed.message : refusalText(routed.message, DEFAULT_WAY_FORWARD),
    details: {
      ...routed.details,
      refusal: { kind: kindOf(routed.code), wayForward: DEFAULT_WAY_FORWARD },
    },
  }
}
