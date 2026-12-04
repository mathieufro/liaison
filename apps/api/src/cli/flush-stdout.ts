// SPDX-License-Identifier: FSL-1.1-ALv2
// The CLI's exit drains stdout first. A module of its own, apart from the entry (`cli/index.ts`):
// importing the entry marks the whole process as the CLI (`cli/cli-env.ts`), and a test that took
// flushStdout from it turned off the job workers of every later test file in its batch.

/** How long the exit waits for stdout to drain before giving up (a reader that stopped reading). */
export const STDOUT_FLUSH_TIMEOUT_MS = 120_000

/**
 * Resolves true once every byte written to stdout so far has left the process. `process.exit` drops
 * whatever is still buffered: a large stdout through a pipe (an org transfer bundle read by a slower
 * consumer) arrived cut short, at a different place each run. Resolves false past `timeoutMs` (a
 * reader that stays open but stops reading), so the process exits instead of hanging.
 */
export function flushStdout(
  out: Pick<NodeJS.WriteStream, "end" | "once"> = process.stdout,
  timeoutMs = STDOUT_FLUSH_TIMEOUT_MS,
): Promise<boolean> {
  // `end`'s callback runs once the stream drained (a `write("", cb)` callback does not wait in Bun).
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref?.()
    const done = (ok: boolean) => {
      clearTimeout(timer)
      resolve(ok)
    }
    out.once("error", () => done(false))
    out.end(() => done(true))
  })
}
