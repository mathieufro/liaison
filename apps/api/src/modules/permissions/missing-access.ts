// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * THE ONE SHAPE OF A REFUSAL FOR MISSING ACCESS (owner rule, 2026-12-01: no tool-call refusal for
 * a reason the person cannot understand).
 *
 * A person who holds a tool's scopes gets the call run, at worst as an approval card. A person
 * who lacks one gets a refusal that names the access missing and the way to ask for it, so the
 * agent can say "you can't access X, want me to request access for you?", and the web can show a
 * Request access action. This file builds that refusal, and nothing else may phrase the route.
 *
 * - `missingAccessError` builds a refusal from the scopes missing.
 * - `withAccessRoute` adds the route and `details` to a 403 that names a scope, whichever handler
 *   wrote it. It is applied through `explainRefusal` (refusal.ts), which every exit calls: where a
 *   tool call leaves the dispatch (`executeTool`), where a REST error is serialized
 *   (`errorHandler`) and the agent's rewrite (`tool-bridge`). A 403 naming no scope (a record only
 *   its owner may change) keeps its own words: there is no scope to ask for.
 *
 * The guard `missing-access.guard.test.ts` fails when a refusal phrases the route itself or when
 * an exit stops applying `explainRefusal`.
 */
import { knownScopeUniverse } from "~/modules/permissions/scope-registry"

/** The tool an agent asks for access with. */
export const REQUEST_ACCESS_TOOL = "kernel__request_scope"

/** What a missing-access refusal carries for the agent and the web's Request access action. */
export type MissingAccessDetails = {
  /** The first scope missing (the web's Request access action asks for it). */
  missingScope: string
  missingScopes: string[]
  requestable: true
  requestWith: typeof REQUEST_ACCESS_TOOL
}

/** The sentence that names the route, said once per refusal. */
export function accessRouteSentence(scopes: readonly string[]): string {
  const named = scopes.join(", ")
  return `An administrator can grant ${scopes.length > 1 ? "them" : "it"}: ask for ${named} with ${REQUEST_ACCESS_TOOL}.`
}

function detailsFor(scopes: readonly string[]): MissingAccessDetails {
  return {
    missingScope: scopes[0] ?? "",
    missingScopes: [...scopes],
    requestable: true,
    requestWith: REQUEST_ACCESS_TOOL,
  }
}

/**
 * A refusal for missing scopes. `lead` says what was refused and why, in the caller's words;
 * without one the refusal says the action needs the scopes. The route follows.
 */
export function missingAccessError(opts: {
  scopes: readonly string[]
  lead?: string
  code?: string
}): {
  code: string
  message: string
  retryable: false
  status: 403
  details: MissingAccessDetails
} {
  const scopes = [...new Set(opts.scopes)].filter((s) => s !== "")
  const lead = opts.lead ?? `This action needs ${scopes.join(" and ")}, which you do not hold.`
  return {
    code: opts.code ?? "forbidden",
    message: `${lead.trimEnd()} ${accessRouteSentence(scopes)}`,
    retryable: false,
    status: 403,
    details: detailsFor(scopes),
  }
}

/** "missing scope: a:b, c:d" / "missing scope(s): ..." / "missing scope a:b": the scopes listed. */
const MARKER =
  /missing scope(?:\(s\)|s)?:?\s+([a-z0-9_*.-]+(?::[a-z0-9_*.-]+)+(?:\s*,\s*[a-z0-9_*.-]+(?::[a-z0-9_*.-]+)+)*)/i
/** A scope-shaped word anywhere in a refusal: `app:resource[:action]`. */
const SCOPE_WORD = /(?<![\w:/.-])([a-z][a-z0-9_-]*(?::[a-z0-9_*-]+){1,3})(?![\w:/-])/g

/** The scopes a refusal's text names: a "missing scope" list as written, else known scopes. */
export function scopesNamedInRefusal(message: string): string[] {
  const marked = MARKER.exec(message)
  if (marked?.[1]) {
    return [
      ...new Set(
        marked[1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ]
  }
  const known = knownScopeUniverse()
  const out: string[] = []
  for (const m of message.matchAll(SCOPE_WORD)) {
    const word = m[1] ?? ""
    if (known.has(word) && !out.includes(word)) out.push(word)
  }
  return out
}

const REFUSAL_CODES: ReadonlySet<string> = new Set([
  "forbidden",
  "not_allowed",
  "PERMISSION_DENIED",
  "permission_denied",
])

interface RefusalLike {
  message: string
  code?: string
  status?: number
  details?: Record<string, unknown>
}

/**
 * Whether an error is a refusal for access: a refusal code (or none, on a bare 403) and no other
 * status. A 403 with a code of its own (a turn's taint, a room, a demo) is another refusal, whose
 * own words say what to do; it is not access anyone can ask for.
 */
export function isAccessRefusal(err: RefusalLike): boolean {
  if (err.status !== undefined && err.status !== 403) return false
  if (err.code === undefined) return err.status === 403
  return REFUSAL_CODES.has(err.code)
}

/**
 * A refusal as it leaves the server: when it names the scopes missing (in its details or its
 * words), it carries them in `details` and says once how to ask for them. Anything else is
 * returned as it is.
 */
export function withAccessRoute<E extends RefusalLike>(
  err: E,
): E & { details?: Record<string, unknown> } {
  if (!isAccessRefusal(err)) return err
  const fromDetails = Array.isArray(err.details?.missingScopes)
    ? (err.details.missingScopes as unknown[]).filter((s): s is string => typeof s === "string")
    : typeof err.details?.missingScope === "string"
      ? [err.details.missingScope]
      : []
  const scopes = fromDetails.length > 0 ? fromDetails : scopesNamedInRefusal(err.message)
  if (scopes.length === 0) return err
  const message = err.message.includes(REQUEST_ACCESS_TOOL)
    ? err.message
    : `${err.message.trimEnd()} ${accessRouteSentence(scopes)}`
  return { ...err, message, details: { ...err.details, ...detailsFor(scopes) } }
}
