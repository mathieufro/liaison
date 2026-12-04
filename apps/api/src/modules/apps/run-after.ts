// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * `run_after`: the reserved argument any tool call may carry to run only after
 * earlier calls the same agent parked for approval in the same conversation,
 * when it needs none of their values (a reply announcing what a write did).
 * An `@ref` token inside a field sequences a call that needs a value; this one
 * only orders it. It is taken off the params before the tool's schema, its
 * handler, its summarizer or the stored payload see them, and places the call
 * as a dependent step of the earlier call's request, under the same rules as
 * an `@ref` step (`resolveBundleForRefs`). No tool declares a param of this
 * name: `after` was taken (a pagination cursor in several apps).
 */
import { type FoundRef, parseRefToken } from "@liaison/shared"
import { runAfterInvalidMessage } from "./ref-messages"

export const RUN_AFTER_ARG = "run_after"
/** How many earlier steps one call may name (they must all be steps of one request). */
const RUN_AFTER_MAX = 10
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * The step a `run_after` entry names: a token from a gated result's `outputs`
 * (`@ref:<approvalRequestId>:<key>`, the key not read) or the bare
 * `approvalRequestId`. A ref with an empty `outputKey`: it carries no value.
 */
function afterRef(entry: unknown): FoundRef | null {
  if (typeof entry !== "string") return null
  const text = entry.trim()
  const token = parseRefToken(text)
  if (token) return { approvalId: token.approvalId, outputKey: "", path: RUN_AFTER_ARG }
  return UUID_RE.test(text)
    ? { approvalId: text.toLowerCase(), outputKey: "", path: RUN_AFTER_ARG }
    : null
}

/**
 * The params without `run_after` and the steps it names; null when the call
 * carries none (or its params are not an object); an error text when an
 * entry is not a token or an approval id.
 */
export function takeRunAfter(
  params: unknown,
): { params: Record<string, unknown>; refs: FoundRef[] } | { error: string } | null {
  if (params === null || typeof params !== "object" || Array.isArray(params)) return null
  const p = params as Record<string, unknown>
  if (!Object.hasOwn(p, RUN_AFTER_ARG)) return null
  const { [RUN_AFTER_ARG]: raw, ...rest } = p
  const entries = Array.isArray(raw) ? raw : [raw]
  if (entries.length === 0 || entries.length > RUN_AFTER_MAX) {
    return { error: runAfterInvalidMessage(JSON.stringify(raw).slice(0, 80)) }
  }
  const refs: FoundRef[] = []
  for (const entry of entries) {
    const ref = afterRef(entry)
    if (!ref) return { error: runAfterInvalidMessage(JSON.stringify(entry).slice(0, 80)) }
    if (!refs.some((r) => r.approvalId === ref.approvalId)) refs.push(ref)
  }
  return { params: rest, refs }
}
