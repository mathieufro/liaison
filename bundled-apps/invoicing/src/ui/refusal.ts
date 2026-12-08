// SPDX-License-Identifier: FSL-1.1-ALv2
//
// What a person reads when a tool refuses. A tool's refusal is written for the agent that called
// it (`code: Draft <id> ... Pass if_unchanged_since ...`): a screen never shows that text. The
// refusals a person can meet from a screen read as a sentence about what they did; any other one
// shows its message without the code in front.
import { tr } from "./i18n"

/** A tool's error as the bridge hands it: `{ code, message }`, the code often only in front of the message. */
export interface ToolRefusal {
  code?: string
  message?: string
}

const CODE_PREFIX = /^([a-z][a-z0-9_]*):\s*/

function codeOf(err: ToolRefusal): string | null {
  if (err.code && err.code !== "tool_error") return err.code
  return CODE_PREFIX.exec(err.message ?? "")?.[1] ?? null
}

function knownRefusal(code: string | null): string | null {
  switch (code) {
    case "draft_changed":
    case "if_unchanged_since_required":
      return tr(
        "This draft changed since you opened it, so nothing was saved. Open it again to see the change, then make yours.",
      )
    case "applies_required":
      return tr(
        "This draft comes from a schedule, so a change to its customer, lines or due date says whether it is for this month only or from now on. Change it from its row in the month-end run.",
      )
    case "run_item_draft":
      return tr(
        "This invoice belongs to a month-end run and issues with it. Open the run to approve and issue it.",
      )
    case "issuing_begun":
      return tr(
        "This invoice of the month-end run is being issued, so nothing was changed. Once it is issued, correct it with a credit note.",
      )
    case "already_issued":
      return tr(
        "This invoice is already issued, so nothing was changed. Correct it with a credit note.",
      )
    default:
      return null
  }
}

/** The sentence a person reads for a tool's refusal. */
export function refusalText(err: ToolRefusal | null | undefined): string {
  if (!err) return tr("The request failed.")
  const known = knownRefusal(codeOf(err))
  if (known) return known
  const message = (err.message ?? "").replace(CODE_PREFIX, "").trim()
  return message || tr("The request failed.")
}

/** The same for a thrown error (a tool that refused by throwing): the host hands the server's
 *  code on the error (`code`), the message is the text written for an agent. */
export function thrownText(e: unknown): string {
  if (!(e instanceof Error)) return tr("The request failed.")
  const code = (e as Error & { code?: unknown }).code
  return refusalText({ message: e.message, ...(typeof code === "string" ? { code } : {}) })
}
