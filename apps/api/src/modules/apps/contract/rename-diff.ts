// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The only edits an app-id rename may make to a recorded contract fixture.
//
// A fixture is a recording: what the app asked the kernel and what came back. Renaming the
// app changes the few places a recording names the app's id (its scopes, its tool names, the
// record types it owns, the files it imports for itself, the recorder that made it) and
// nothing else: the carrier's hosts, the connection's name, the columns and the replies stay
// byte for byte. Each rule is an exact text substitution with the JSON around the id, so it
// cannot reach a value that merely contains the id (a host, a column, a connection name).
// Rules run FORWARD on the old recording; an inverse rule could not tell the app's id from an
// outside API path that happens to spell the new one.

export interface RenameRule {
  /** The exact text in the old recording, id included. */
  from: string
  /** The same text naming the new id. */
  to: string
}

/** The substitutions an app-id rename `from` -> `to` makes in a recorded fixture. */
export function renameRules(from: string, to: string): RenameRule[] {
  return [
    // The recorder named in a fixture's `recordedFrom` note.
    { from: `record-${from}.recorder.test.ts`, to: `record-${to}.recorder.test.ts` },
    // A record type the app owns, inside a JSON-encoded tool argument or reply.
    { from: `\\"recordType\\":\\"${from}:`, to: `\\"recordType\\":\\"${to}:` },
    // A file the app imports for itself, inside a JSON-encoded tool argument.
    { from: `\\"targetApp\\":\\"${from}\\"`, to: `\\"targetApp\\":\\"${to}\\"` },
    // A scope or a tool name as a JSON string of the recording (hasScope, executeTool,
    // approval_recordStarted arguments).
    { from: `"${from}:`, to: `"${to}:` },
    // The kernel's refusal naming a tool of the app.
    { from: `tool ${from}:`, to: `tool ${to}:` },
  ]
}

/** The old recording with every rename rule applied, in order. */
export function applyRenameRules(text: string, rules: readonly RenameRule[]): string {
  let out = text
  for (const r of rules) out = out.split(r.from).join(r.to)
  return out
}

/** How many times each rule matched as `applyRenameRules` applies them in order (for the change summary). */
export function ruleCounts(text: string, rules: readonly RenameRule[]): number[] {
  let out = text
  return rules.map((r) => {
    const parts = out.split(r.from)
    out = parts.join(r.to)
    return parts.length - 1
  })
}
