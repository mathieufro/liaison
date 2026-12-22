// SPDX-License-Identifier: FSL-1.1-ALv2
//
// ── A HOST THAT LOSES TOOL CALL ARGUMENTS IS LEFT, LIKE A DOWN ONE ─────────
// A thread stays on one OpenRouter upstream host (openrouter-provider-pin.ts).
// A host can serve a model in a way that keeps the tool call but drops what is
// inside it: the call arrives with `arguments: {}` (or nothing at all). Through
// `kernel__call_tool` that is a call naming its tool with no arguments: a
// search runs unfiltered, a read is refused for a missing id, and the agent
// concludes the tool is broken. The pin keeps the thread on that host, turn
// after turn, and the other hosts serve the same model fine.
//
// WHAT COUNTS AS AN EMPTY-ARGUMENT CALL (read from the response itself, before
// any tool runs):
//   - a `kernel__call_tool` call that names no tool, or carries no arguments
//     for the tool it names;
//   - a call to any other tool with no arguments at all, when the request's
//     schema for that tool REQUIRES some.
// A call to `kernel__call_tool` with no arguments can be legitimate (a tool
// that takes none, or only optional filters), so one such call proves
// nothing. A host is judged on the thread's recent calls: at least
// `MIN_EMPTY_CALLS` empty ones, and at least half of all its calls. The
// healthy rate is near zero; the broken host above lost nearly all of them.
//
// WHAT HAPPENS THEN. The host goes on a short instance-wide COOLDOWN for that
// model (`COOLDOWN_SECONDS`): every request for the model treats it as a
// denied host while it lasts (the pin's deny-list path), so this thread and
// every other thread pinned there re-pin where their next request lands, and a
// new thread does not start there. `provider_pin_switched` is logged with
// reason `empty_tool_arguments`. Once the cooldown ends the host is tried
// again, and judged again on its calls.
//
// The counts and the cooldown live in Redis (shared by every api process and
// the worker). Redis trouble never fails a call: nothing is counted and no
// host is cooled.
import { isRecord } from "~/lib/guards"
import {
  CALL_TOOL_SDK_NAME,
  callToolArguments,
  callToolTarget,
} from "~/modules/agent/providers/fixed-tool-list"

/** Empty-argument calls a host must make in a thread before it is judged faulty. */
export const MIN_EMPTY_CALLS = 3
/** How long a thread's counts for a host are kept after its last call. */
export const COUNT_WINDOW_SECONDS = 60 * 60
/** How long a faulty host is left alone for that model, instance-wide. */
export const COOLDOWN_SECONDS = 60 * 60

/** One tool call as a response wrote it: its name and its raw arguments text. */
export interface ResponseToolCall {
  name: string
  arguments: string
}

/**
 * The tool calls of an OpenAI-shaped chat completion, from a JSON body or
 * from an SSE stream fed in pieces. Streamed calls are assembled from their
 * deltas (by choice and call index).
 */
export class ToolCallCollector {
  private readonly byIndex = new Map<string, ResponseToolCall>()
  private buffer = ""

  /** Feed a piece of an SSE stream. */
  pushStream(text: string): void {
    this.buffer += text
    let nl = this.buffer.indexOf("\n")
    while (nl >= 0) {
      this.line(this.buffer.slice(0, nl))
      this.buffer = this.buffer.slice(nl + 1)
      nl = this.buffer.indexOf("\n")
    }
  }

  /** A whole JSON (non-stream) response body. */
  pushJson(text: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }
    this.chunk(parsed, "message")
  }

  /** The calls seen so far (the stream's last line included). */
  calls(): ResponseToolCall[] {
    if (this.buffer) {
      this.line(this.buffer)
      this.buffer = ""
    }
    return [...this.byIndex.values()]
  }

  private line(raw: string): void {
    const line = raw.trim()
    if (!line.startsWith("data:")) return
    const data = line.slice(5).trim()
    if (!data || data === "[DONE]") return
    try {
      this.chunk(JSON.parse(data), "delta")
    } catch {
      // A line that is not JSON carries no call.
    }
  }

  private chunk(parsed: unknown, field: "delta" | "message"): void {
    if (!isRecord(parsed) || !Array.isArray(parsed.choices)) return
    parsed.choices.forEach((choice: unknown, ci: number) => {
      if (!isRecord(choice)) return
      const part = choice[field]
      if (!isRecord(part) || !Array.isArray(part.tool_calls)) return
      const choiceIndex = typeof choice.index === "number" ? choice.index : ci
      part.tool_calls.forEach((call: unknown, ti: number) => {
        if (!isRecord(call)) return
        const index = typeof call.index === "number" ? call.index : ti
        const key = `${choiceIndex}:${index}`
        const fn = isRecord(call.function) ? call.function : {}
        const entry = this.byIndex.get(key) ?? { name: "", arguments: "" }
        if (typeof fn.name === "string" && fn.name) entry.name = fn.name
        if (typeof fn.arguments === "string") entry.arguments += fn.arguments
        this.byIndex.set(key, entry)
      })
    })
  }
}

/** The required parameter names of each function tool a chat request offers. */
export function requiredParamsByTool(body: Record<string, unknown>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  if (!Array.isArray(body.tools)) return out
  for (const tool of body.tools) {
    if (!isRecord(tool) || !isRecord(tool.function)) continue
    const name = tool.function.name
    if (typeof name !== "string") continue
    const params = tool.function.parameters
    const required =
      isRecord(params) && Array.isArray(params.required)
        ? params.required.filter((r): r is string => typeof r === "string")
        : []
    out.set(name, required)
  }
  return out
}

/** Is this call one whose arguments were lost (see the header)? */
export function isEmptyArgumentCall(
  call: ResponseToolCall,
  required: ReadonlyMap<string, readonly string[]>,
): boolean {
  let args: unknown = {}
  if (call.arguments.trim() !== "") {
    try {
      args = JSON.parse(call.arguments)
    } catch {
      // Malformed arguments are another fault, answered by the tool's own error.
      return false
    }
  }
  if (!isRecord(args)) return false
  if (call.name === CALL_TOOL_SDK_NAME) {
    if (!callToolTarget(args)) return true
    return Object.keys(callToolArguments(args)).length === 0
  }
  return Object.keys(args).length === 0 && (required.get(call.name)?.length ?? 0) > 0
}

/** A thread's recent calls on one host. */
export interface ToolArgsCounts {
  empty: number
  total: number
}

/** Faulty: enough empty-argument calls, and at least half of all the calls. */
export function isToolArgsFault(counts: ToolArgsCounts): boolean {
  return counts.empty >= MIN_EMPTY_CALLS && counts.empty * 2 >= counts.total
}

export interface ToolArgsFaultStore {
  /** Add a response's calls to a thread's counts for a host; the new totals. */
  count(key: string, empty: number, total: number): Promise<ToolArgsCounts>
  /** The hosts cooling down for `model` right now. */
  cooling(model: string): Promise<string[]>
  /** Put `host` on cooldown for `model`, `COOLDOWN_SECONDS` from now. */
  cool(model: string, host: string): Promise<void>
}

export function toolArgsCountKey(threadId: string, model: string, host: string): string {
  return `openrouter:tool-args:${threadId}:${model}:${host}`
}

export function toolArgsCooldownKey(model: string): string {
  return `openrouter:tool-args-cooldown:${model}`
}

function asCount(v: unknown): number {
  const n = typeof v === "string" ? Number.parseInt(v, 10) : typeof v === "number" ? v : 0
  return Number.isFinite(n) ? n : 0
}

/** How long a process reuses a model's cooldown list before reading it again. */
const COOLING_CACHE_MS = 15_000

/**
 * `store` with its cooldown reads cached per model for `COOLING_CACHE_MS`
 * (every chat request reads it); a cooldown set in this process applies at
 * once, one set elsewhere within the cache window.
 */
export function withCachedCooling(store: ToolArgsFaultStore): ToolArgsFaultStore {
  const cache = new Map<string, { at: number; hosts: string[] }>()
  return {
    count: (key, empty, total) => store.count(key, empty, total),
    async cooling(model) {
      const hit = cache.get(model)
      if (hit && Date.now() - hit.at < COOLING_CACHE_MS) return hit.hosts
      const hosts = await store.cooling(model)
      cache.set(model, { at: Date.now(), hosts })
      return hosts
    },
    async cool(model, host) {
      await store.cool(model, host)
      cache.delete(model)
    },
  }
}

/** The Redis store: a counter hash per thread, model and host; a cooldown hash per model. */
const redisStore: ToolArgsFaultStore = {
  async count(key, empty, total) {
    const { redis } = await import("~/lib/redis")
    const res = await redis
      .multi()
      .hincrby(key, "empty", empty)
      .hincrby(key, "total", total)
      .expire(key, COUNT_WINDOW_SECONDS)
      .exec()
    return { empty: asCount(res?.[0]?.[1]), total: asCount(res?.[1]?.[1]) }
  },
  async cooling(model) {
    const { redis } = await import("~/lib/redis")
    const all = await redis.hgetall(toolArgsCooldownKey(model))
    const now = Date.now()
    return Object.entries(all)
      .filter(([, until]) => asCount(until) > now)
      .map(([host]) => host)
  },
  async cool(model, host) {
    const { redis } = await import("~/lib/redis")
    const key = toolArgsCooldownKey(model)
    await redis
      .multi()
      .hset(key, host, String(Date.now() + COOLDOWN_SECONDS * 1000))
      .expire(key, COOLDOWN_SECONDS)
      .exec()
  },
}

export const redisToolArgsFaultStore: ToolArgsFaultStore = withCachedCooling(redisStore)
