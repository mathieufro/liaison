// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A tool's `cardOnly` keys: parts of its result that the card shows and the model is not given.
// The model gets each such key as CARD_ONLY_VALUE, so it knows the part exists and where the
// person sees it, and its answer leaves it to the card. Applied where a result reaches the model:
// live (tool-bridge.ts) and replayed (context.ts). The stored result, the card, the app's own page
// and an outside MCP client keep the whole result.
import { rootLogger } from "~/lib/logger"
import { toolRegistry } from "~/modules/apps/app-registries"

const log = rootLogger.child({ module: "card-only" })

/** What the model reads in place of a part the card shows. */
export const CARD_ONLY_VALUE = "shown on the card"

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

/** The result as the model reads it: each `cardOnly` key it holds reads CARD_ONLY_VALUE. */
export function withoutCardOnly(result: unknown, keys: readonly string[] | undefined): unknown {
  if (!keys || keys.length === 0) return result
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result
  const record = result as Record<string, unknown>
  if (!keys.some((k) => Object.hasOwn(record, k))) return result
  const out: Record<string, unknown> = { ...record }
  for (const k of keys) if (Object.hasOwn(record, k)) out[k] = CARD_ONLY_VALUE
  return out
}

/** A stored call's result as the model reads it, by its tool's current declaration. */
export function cardOnlyResult(
  orgId: string | undefined,
  sdkName: string,
  result: unknown,
): unknown {
  if (!orgId) return result
  return withoutCardOnly(result, registeredTool(orgId, sdkName)?.cardOnly)
}
