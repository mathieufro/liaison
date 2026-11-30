// SPDX-License-Identifier: FSL-1.1-ALv2
//
// S32 (D20): a VoIP push token never reaches an alert sender.
//
// `kernel.push_tokens` holds two kinds of rows since 0365: `alert`, the token
// every notification goes to, and `voip`, an iOS PushKit token that may only
// ever carry a ring (Apple stops delivering VoIP pushes to an app that gets one
// without reporting a call to CallKit). So every statement that READS the
// table has to say which kind it wants. This guard finds every such statement
// in the api's production code, drizzle (`.from(pushTokens)`) and raw SQL
// (`FROM`/`JOIN <schema>.push_tokens`), fails on one that does not filter
// `kind`, and pins the list of reading files so a new reader is a decision.
//
// Writes are not readers: deletes by user or by row id (sign-out, erasure, a
// dead token) and the registration upsert must reach both kinds.

import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const SRC = join(import.meta.dir, "..", "..")

/** Whole-line comments only, as the other source guards read code. */
function withoutComments(source: string): string {
  return source.replace(/^\s*\/\*[\s\S]*?\*\//gm, "").replace(/^\s*\/\/.*$/gm, "")
}

/**
 * The text of the drizzle chain that starts at `.from(pushTokens)`: the rest
 * of its line and every following line that continues it (starts with `.` or
 * sits inside a parenthesis the chain opened), up to where the chain closes.
 */
function drizzleChainAt(source: string, start: number): string {
  let depth = 0
  let out = ""
  let lineStart = true
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (lineStart && depth === 0 && ch !== " " && ch !== "\t" && ch !== "\n") {
      if (ch !== "." && i !== start) break
      lineStart = false
    }
    if (ch === "(") depth++
    if (ch === ")") {
      depth--
      if (depth < 0) break
    }
    if (depth === 0 && ch === ";") break
    out += ch
    if (ch === "\n") lineStart = true
  }
  return out
}

/** The template literal around `index` (from the backtick before to the one after). */
function templateAround(source: string, index: number): string {
  const open = source.lastIndexOf("`", index)
  const close = source.indexOf("`", index)
  return source.slice(open === -1 ? 0 : open, close === -1 ? source.length : close)
}

export interface UnfilteredRead {
  line: number
  statement: string
}

/** Every read of push_tokens in `source` that does not filter `kind`. */
export function unfilteredPushTokenReads(source: string): {
  reads: number
  unfiltered: UnfilteredRead[]
} {
  const code = withoutComments(source)
  const unfiltered: UnfilteredRead[] = []
  let reads = 0
  const lineOf = (index: number) => code.slice(0, index).split("\n").length

  for (const match of code.matchAll(/\.from\(\s*pushTokens\s*\)/g)) {
    reads++
    const chain = drizzleChainAt(code, match.index)
    if (!/\bpushTokens\.kind\b/.test(chain)) {
      unfiltered.push({ line: lineOf(match.index), statement: chain.trim().split("\n")[0] })
    }
  }
  for (const match of code.matchAll(
    /\b(DELETE\s+)?(FROM|JOIN)\s+(\$\{\s*\w+\s*\}|"?kernel"?)\.(push_tokens)\b/gi,
  )) {
    if (match[1]) continue
    reads++
    const statement = templateAround(code, match.index)
    if (!/\bkind\s*(=|IN\b)/i.test(statement)) {
      unfiltered.push({ line: lineOf(match.index), statement: statement.trim().split("\n")[0] })
    }
  }
  return { reads, unfiltered }
}

function productionFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      if (!["node_modules", "__fixtures__", "migrations", "tests"].includes(entry))
        productionFiles(path, out)
    } else if (
      entry.endsWith(".ts") &&
      !entry.endsWith(".test.ts") &&
      !entry.includes("test-fixtures") &&
      !entry.includes("test-helpers")
    ) {
      out.push(path)
    }
  }
  return out
}

/**
 * Every production file that reads push_tokens, and what it reads them for.
 * Adding a reader means adding it here, with its kind filter in place.
 */
const READERS: Record<string, string> = {
  "modules/attention/translator.ts": "who holds a phone, for the push channel (alert)",
  "modules/notifications/router.ts": "does the recipient have a phone to push to (alert)",
  "modules/notifications/test-send.ts": "the test notification's devices (alert)",
  "modules/notifications/devices.ts": "receipt device ownership and the devices list (alert)",
  "modules/push/fanout-consumer.ts":
    "the notification fanout, node sessions, badge sync and read sync (alert)",
  "modules/push/ring.ts": "the ring: iOS voip tokens and Android tokens",
  "modules/push/routes.ts": "a voip token's pair: the caller's own iPhone alert row (alert)",
}

describe("push_tokens kind guard (S32)", () => {
  const files = productionFiles(SRC).map((path) => ({
    file: relative(SRC, path),
    source: readFileSync(path, "utf8"),
  }))

  it("every read of push_tokens filters kind", () => {
    const offenders = files.flatMap(({ file, source }) =>
      unfilteredPushTokenReads(source).unfiltered.map(
        (u) =>
          `${file}:${u.line} reads push_tokens without a kind filter (${u.statement}): add kind = 'alert' (or the ring's kinds)`,
      ),
    )
    expect(offenders).toEqual([])
  })

  it("the files that read push_tokens are exactly the known readers", () => {
    const found = files
      .filter(({ source }) => unfilteredPushTokenReads(source).reads > 0)
      .map(({ file }) => file)
      .sort()
    expect(found).toEqual(Object.keys(READERS).sort())
  })

  it("flags an unfiltered drizzle read and an unfiltered SQL read, passes filtered ones", () => {
    const drizzleBad = `const rows = await tx
  .select({ id: pushTokens.id })
  .from(pushTokens)
  .where(eq(pushTokens.userId, userId))
const other = 1`
    const drizzleGood = `const rows = await tx
  .select({ id: pushTokens.id })
  .from(pushTokens)
  .where(and(eq(pushTokens.userId, userId), eq(pushTokens.kind, "alert")))`
    const sqlBad = `sql\`SELECT 1 FROM \${K}.push_tokens WHERE user_id = \${id} LIMIT 1\``
    const sqlGood = `sql\`SELECT 1 FROM \${K}.push_tokens WHERE user_id = \${id} AND kind = 'alert' LIMIT 1\``
    const sqlJoin = "sql`SELECT u.id FROM users u JOIN kernel.push_tokens p ON p.user_id = u.id`"
    const deletes = `sql\`DELETE FROM \${K}.push_tokens WHERE user_id = \${userId}\``

    expect(unfilteredPushTokenReads(drizzleBad).unfiltered).toHaveLength(1)
    expect(unfilteredPushTokenReads(drizzleGood)).toEqual({ reads: 1, unfiltered: [] })
    expect(unfilteredPushTokenReads(sqlBad).unfiltered).toHaveLength(1)
    expect(unfilteredPushTokenReads(sqlGood)).toEqual({ reads: 1, unfiltered: [] })
    expect(unfilteredPushTokenReads(sqlJoin).unfiltered).toHaveLength(1)
    expect(unfilteredPushTokenReads(deletes)).toEqual({ reads: 0, unfiltered: [] })
  })

  it("a kind filter in the NEXT statement does not cover an unfiltered one", () => {
    const two = `const a = await tx.select().from(pushTokens).where(eq(pushTokens.userId, u))
const b = await tx.select().from(pushTokens).where(eq(pushTokens.kind, "alert"))`
    const { reads, unfiltered } = unfilteredPushTokenReads(two)
    expect(reads).toBe(2)
    expect(unfiltered.map((u) => u.line)).toEqual([1])
  })
})
