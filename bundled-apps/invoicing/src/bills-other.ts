// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A person's statement of what else an invoice bills when its customer pays a live Stripe
// subscription (issuer-guard.ts). The ONE rule for its text, shared by the server
// (`bills_other_statement_create`) and the editors that ask for it, so a field never accepts what
// the server then refuses. Only a person writes it: the text is never taken from an agent's call.

export const BILLS_OTHER_MIN = 5
export const BILLS_OTHER_MAX = 500

/** Answers that say nothing about what else is billed: a flag's value or an empty word. */
const NOT_A_STATEMENT = new Set([
  "false",
  "true",
  "yes",
  "no",
  "none",
  "null",
  "nil",
  "undefined",
  "n/a",
  "na",
  "nothing",
  "unknown",
])

/** Why this text is no statement, or null when it is one. */
export function statementProblem(text: string | null | undefined): string | null {
  const t = (text ?? "").trim()
  // Fixed words (no figures spliced in), so the editors show them translated.
  if (t.length < BILLS_OTHER_MIN) return "Say what it bills in at least 5 characters."
  if (t.length > BILLS_OTHER_MAX) return "Say what it bills in at most 500 characters."
  if (NOT_A_STATEMENT.has(t.toLowerCase().replace(/[\s.!;,"'`]+/g, "")))
    return "Say what it bills, not yes or no."
  return null
}
