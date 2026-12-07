// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A tool's `cardOnly` keys: parts of its result that the card shows and the model is not given.
// The model reads each such key as what the card holds of it ("shown with your answer, on its
// card: People, 10 rows"), so it knows the person has those rows in front of them with its answer.
// Applied where a result reaches the model: live (tool-bridge.ts) and replayed (context.ts). The
// stored result, the card, the app's own page and an outside MCP client keep the whole result.
//
// Measured 2026-12 (team capacity, 8+ samples a variant): the bare "shown on the card" read to the
// model as data it should have had, and some answers told the person the per-person detail "did
// not come back"; naming the card as part of the answer, with its row count, did not.
//
// Only a card the person sees can stand in for a part: a result that draws no card (it does not
// fit the template, or the card is over its bound) reaches the model whole, and an empty part
// (nothing for the card to show) reaches it as it is.
import type { CardTemplate, ResolvedCard } from "@liaison/shared"
import { rootLogger } from "~/lib/logger"
import { uncappedToolResult } from "~/modules/agent/runtime/result-truncation"
import { toolRegistry } from "~/modules/apps/app-registries"
import { resolveToolCard } from "~/modules/apps/result-card"

const log = rootLogger.child({ module: "card-only" })

/** What the model reads in place of a part the card shows, before what the card holds. */
export const CARD_ONLY_VALUE = "shown with your answer, on its card"

/** A tool as far as its card-only parts go: the keys, and the card that shows them. */
export interface CardOnlyTool {
  cardOnly?: readonly string[]
  resultCard?: Record<string, unknown>
}

const rowCount = (n: number) => `${n} ${n === 1 ? "row" : "rows"}`

/** The marker a card-only part reads as: where it is, and what the card holds (its groups' rows). */
export function cardOnlyMarker(card: ResolvedCard): string {
  const held = card.groups?.length
    ? card.groups.map((g) => `${g.label}, ${rowCount(g.rows.length)}`)
    : card.items
      ? [rowCount(card.items.length)]
      : card.rows
        ? [rowCount(card.rows.length)]
        : []
  return held.length > 0 ? `${CARD_ONLY_VALUE}: ${held.join("; ")}` : CARD_ONLY_VALUE
}

const isEmpty = (v: unknown) =>
  v === null ||
  v === undefined ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0)

/** The app of a stored tool name (`app__tool`), or null for a tool of no app. */
export function appOfStoredToolName(toolName: string): string | null {
  const sep = toolName.indexOf("__")
  return sep > 0 ? toolName.slice(0, sep) : null
}

export function sanitizedToolName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_")
}

/** The registered tool a stored or streamed name (`app__tool`) names, or undefined. */
export function registeredTool(orgId: string, sdkName: string) {
  const app = appOfStoredToolName(sdkName)
  if (!app) return undefined
  const name = sdkName.slice(app.length + 2)
  try {
    const direct = toolRegistry.get([orgId, app, name])
    if (direct) return direct
    for (const [key, entry] of toolRegistry.entriesOf(orgId)) {
      if (key[1] === app && sanitizedToolName(key[2]) === name) return entry
    }
  } catch (err) {
    log.warn({ err, orgId, toolName: sdkName }, "The tool could not be looked up")
  }
  return undefined
}

/**
 * The result as the model reads it: each non-empty `cardOnly` key it holds reads as the card's
 * marker. `card` is the card the person was shown (a replay's stored card); left out, it is drawn
 * from the uncut result. No card, nothing stands in: the model gets the result whole.
 */
export function withoutCardOnly(
  result: unknown,
  tool: CardOnlyTool | undefined,
  card?: ResolvedCard | null,
): unknown {
  const keys = tool?.cardOnly
  if (!keys || keys.length === 0) return result
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result
  const record = result as Record<string, unknown>
  const hidden = keys.filter((k) => Object.hasOwn(record, k) && !isEmpty(record[k]))
  if (hidden.length === 0) return result
  // The registry keeps a tool's template as the manifest wrote it (tool-card-store.ts reads it so).
  const template = tool.resultCard as CardTemplate | undefined
  const shown = card ?? (template ? resolveToolCard(template, uncappedToolResult(result)) : null)
  if (!shown) return result
  const marker = cardOnlyMarker(shown)
  const out: Record<string, unknown> = { ...record }
  for (const k of hidden) out[k] = marker
  return out
}

/** A stored call's result as the model reads it, by its tool's current declaration. */
export function cardOnlyResult(
  orgId: string | undefined,
  sdkName: string,
  result: unknown,
  storedCard?: unknown,
): unknown {
  if (!orgId) return result
  const card = isStoredCard(storedCard) ? storedCard : null
  return withoutCardOnly(result, registeredTool(orgId, sdkName), card)
}

/** A stored call's `card`, as the row keeps it: a resolved card has a kind and a pill. */
function isStoredCard(v: unknown): v is ResolvedCard {
  return typeof v === "object" && v !== null && "kind" in v && "pill" in v
}
