// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A TOOL THE CONVERSATION TOOK AWAY IS NOT ACCESS THE PERSON LACKS (owner rule, 2026-12-01:
// nothing is refused for a reason the person cannot understand).
//
// In a conversation the agent works with what every person in it may see (the room floor,
// effective-scope.ts): a scope the person asking holds but a colleague there lacks is withheld by
// the room (`RunContext.withheld`). Its tools are then not callable in this turn, and every place
// that tells the agent so (tool_search, list_locked_capabilities, call_tool) used to say the tool
// was locked for a scope "you do NOT have" and to offer kernel__request_scope. The person asking
// holds it: requesting it is pointless and the sentence is false. The agent repeated it ("I don't
// have access to the agreements records").
//
// This file decides whether the scopes a tool misses in this turn were taken away by the room
// alone, and builds the hint those results carry instead: the reason (the audience), how many
// people of the conversation lack the access (counted, never named: one member's permissions are
// not told to the others, scope-taint.ts rule 7), and that a private answer is available (the person's direct conversation with their agent, where the turn
// runs with their own access; the card under the reply offers "Continue in a DM").

import { capabilityLabel } from "@liaison/shared"
import type { RunContext } from "~/modules/agent/runtime/run-context"
import { countPeopleLackingScopes } from "~/modules/agent/scopes/taint-approval-audience"
import { hasScope } from "~/modules/permissions/permissions"

/** What a tool result says about a capability the conversation's people took away. */
export interface RoomWithheldHint {
  /** Not usable here because of who is in the conversation, not because of missing access. */
  reason: "audience"
  /** The person asking holds this access: never request it for them. */
  askerHasAccess: true
  /** The capability, in words a person may read (never a scope string). */
  capability: string
  /** How many people of this conversation lack it (never who). */
  lacking: number
  /** The answer can be given privately, with the person's own access. */
  privateAnswer: { available: true; where: "direct_message"; how: string }
}

/** How the person gets the private answer. */
export const PRIVATE_ANSWER_HOW =
  "in the person's direct conversation with their agent, which runs with their own access: the card under this reply offers Continue in a DM, or they ask there"

/**
 * Whether `missing` (the scopes a tool needs that this turn does not hold, possibly joined as
 * "a, b") were all taken away by the room: the person asking holds each of them and the room
 * floor withheld each of them.
 */
export function isWithheldByRoom(
  missing: readonly string[],
  actorScopes: readonly string[],
  frame: Pick<RunContext, "withheld" | "roomPeople"> | undefined,
): boolean {
  const withheld = frame?.withheld ?? []
  if (!frame?.roomPeople || withheld.length === 0) return false
  const scopes = splitScopes(missing)
  if (scopes.length === 0) return false
  const held = [...actorScopes]
  return scopes.every((s) => hasScope(s, withheld) && hasScope(s, held))
}

function splitScopes(entries: readonly string[]): string[] {
  return [
    ...new Set(
      entries.flatMap((e) =>
        e
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "" && s !== "?"),
      ),
    ),
  ]
}

/**
 * The hint for scopes the room withheld: how many of the conversation (the person asking
 * excluded) lack them, and the private answer. Null when they were not withheld by the room.
 */
export async function roomWithheldHint(opts: {
  orgId: string
  requesterId: string | undefined
  actorScopes: readonly string[]
  missing: readonly string[]
  frame: Pick<RunContext, "withheld" | "roomPeople"> | undefined
}): Promise<RoomWithheldHint | null> {
  if (!isWithheldByRoom(opts.missing, opts.actorScopes, opts.frame)) return null
  const scopes = splitScopes(opts.missing)
  const others = (opts.frame?.roomPeople ?? []).filter((id) => id !== opts.requesterId)
  const lacking = await countPeopleLackingScopes(opts.orgId, others, scopes)
  return {
    reason: "audience",
    askerHasAccess: true,
    capability: [...new Set(scopes.map((s) => capabilityLabel(s)))].sort().join(", "),
    lacking,
    privateAnswer: { available: true, where: "direct_message", how: PRIVATE_ANSWER_HOW },
  }
}

/** "1 person", "2 people"; someone when none could be counted. */
function peopleCount(n: number): string {
  if (n <= 0) return "someone"
  return n === 1 ? "1 person" : `${n} people`
}

/** One sentence: why it is not usable here and the private answer. */
export function roomWithheldSentence(hint: RoomWithheldHint): string {
  const who = peopleCount(hint.lacking)
  const verb = hint.lacking === 1 || hint.lacking <= 0 ? "does" : "do"
  return `NOT IN THIS CONVERSATION: the person asking has access to ${hint.capability}, but ${who} in this conversation ${verb} not, and this conversation's answer is seen by everyone in it. Their access is not missing, so there is nothing to request. A private answer is available ${PRIVATE_ANSWER_HOW}.`
}
