// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE ACCESS A TURN WAS TOLD IT LACKS, and the asks that cannot reach it.
//
// An asked agent runs at its own ceiling INTERSECTED with the grants of the
// person the request comes from (effective-scope.ts, `effectiveScopeDelegation`).
// So when a turn has just been told the person lacks some access (a tool search
// flagged the tool locked, or a call was refused for a missing scope), asking a
// colleague whose area covers that access cannot get it: the colleague's turn
// runs without it too. Measured on the bench: a person with no payment access
// asked about card payments, the search showed the payment tools locked, and
// the agent asked the finance agent instead of saying what was missing, every
// run. The ask cost a whole colleague turn to come back with nothing.
//
// The turn records what it was told it lacks; `agents_ask` refuses, before
// anything is posted, an ask to a colleague whose ceiling covers access the
// person lacks.

import { capabilityLabel } from "@liaison/shared"
import { currentRunContext, type RunContext } from "~/modules/agent/runtime/run-context"
import { hasScope } from "~/modules/permissions/permissions"

/**
 * Records scopes this turn was told it lacks. `scopes` may hold the joined
 * form a locked catalog entry carries ("a:read, b:read").
 */
export function noteMissingScopes(
  scopes: readonly string[],
  frame: RunContext | undefined = currentRunContext(),
): void {
  if (!frame) return
  for (const entry of scopes) {
    for (const scope of entry.split(",")) {
      const s = scope.trim()
      if (s === "" || s === "?") continue
      frame.missingScopes ??= new Set<string>()
      frame.missingScopes.add(s)
    }
  }
}

/**
 * The scopes this turn was told it lacks that an ask to a colleague with
 * `calleeCeiling` would be reaching for and cannot get: outside the delegation
 * `bound` (the person's grants, or a routine's own scope) and inside the
 * colleague's ceiling. Empty means the ask is not a way around missing access.
 */
export function accessAnAskCannotReach(params: {
  missing: Iterable<string> | undefined
  bound: readonly string[]
  calleeCeiling: readonly string[]
}): string[] {
  if (!params.missing) return []
  const bound = [...params.bound]
  const ceiling = [...params.calleeCeiling]
  return [...params.missing].filter((s) => !hasScope(s, bound) && hasScope(s, ceiling))
}

/** The refusal reason an ask around missing access returns. */
export const ASKER_LACKS_ACCESS_REASON = "the person asking lacks this access"

/**
 * The words the refused ask carries: what is missing, in labels a person may
 * read (A14, never a scope string), why asking cannot get it, and the way to
 * get it (a workspace admin grants it; the agent can request it).
 */
export function askerLacksAccessNote(handle: string, scopes: readonly string[]): string {
  const labels = [...new Set(scopes.map((s) => capabilityLabel(s)))].sort()
  return `Not asked: this turn found that the person asking has no access to ${labels.join(", ")}. ${handle} answers with that person's access, so it cannot read it either. A workspace admin can grant this access: the person can ask for it, and their agent can request it for them.`
}
