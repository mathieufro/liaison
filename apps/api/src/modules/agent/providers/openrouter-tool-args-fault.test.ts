// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A host that returns tool calls with their arguments gone is left, by every
// thread, for a while (openrouter-tool-args-fault.ts, openrouter-provider-pin.ts).
//
// THE MUTATIONS THAT PROVE THESE BITE
//  * Count an empty call to a tool that requires nothing: "a tool that takes none" fails.
//  * Judge on the empty count alone (no ratio): "a healthy thread" fails.
//  * Drop the cooldown from the deny list: "re-pins with reason empty_tool_arguments" fails.
//  * Read only the stream's head for calls: "assembles streamed calls" and the switch tests fail.
import { afterEach, describe, expect, it, spyOn } from "bun:test"
import type { HostRankingSource } from "~/modules/agent/providers/openrouter-host-ranking"
import type { HostSpeedSource } from "~/modules/agent/providers/openrouter-host-speed"
import {
  type ProviderPinStore,
  providerPinFetch,
  providerPinKey,
  providerPinLog,
} from "~/modules/agent/providers/openrouter-provider-pin"
import {
  isEmptyArgumentCall,
  isToolArgsFault,
  MIN_EMPTY_CALLS,
  requiredParamsByTool,
  type ToolArgsCounts,
  type ToolArgsFaultStore,
  ToolCallCollector,
  withCachedCooling,
} from "~/modules/agent/providers/openrouter-tool-args-fault"

const MODEL = "deepseek/deepseek-v4.1-flash"
const THREAD_A = "00000000-0000-4000-8000-00000000000a"
const THREAD_B = "00000000-0000-4000-8000-00000000000b"
const NO_SPEEDS: HostSpeedSource = { record: () => {}, get: async () => new Map() }
const RANKED: HostRankingSource = { get: async () => ({ order: ["HostA", "HostB"], ignore: [] }) }

const TOOLS = [
  {
    type: "function",
    function: {
      name: "kernel__call_tool",
      parameters: {
        type: "object",
        properties: { name: { type: "string" }, arguments: { type: "object" } },
        required: ["name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "tickets__get",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
  },
  {
    type: "function",
    function: { name: "kernel__setup_state", parameters: { type: "object", properties: {} } },
  },
]

class MemoryPins implements ProviderPinStore {
  map = new Map<string, string>()
  async get(key: string) {
    return this.map.get(key) ?? null
  }
  async set(key: string, host: string, onlyIfAbsent: boolean) {
    if (onlyIfAbsent && this.map.has(key)) return
    this.map.set(key, host)
  }
}

class MemoryFaults implements ToolArgsFaultStore {
  counts = new Map<string, ToolArgsCounts>()
  cooled = new Map<string, Set<string>>()
  async count(key: string, empty: number, total: number) {
    const c = this.counts.get(key) ?? { empty: 0, total: 0 }
    const next = { empty: c.empty + empty, total: c.total + total }
    this.counts.set(key, next)
    return next
  }
  async cooling(model: string) {
    return [...(this.cooled.get(model) ?? [])]
  }
  async cool(model: string, host: string) {
    const set = this.cooled.get(model) ?? new Set<string>()
    set.add(host)
    this.cooled.set(model, set)
  }
}

type Call = { name: string; arguments: string }
const callTool = (inner: Record<string, unknown>): Call => ({
  name: "kernel__call_tool",
  arguments: JSON.stringify(inner),
})

/** An SSE response from `host` whose calls stream their arguments in two pieces each. */
function sseCalls(host: string, calls: Call[]): Response {
  const chunk = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`
  let body = chunk({ provider: host, choices: [{ index: 0, delta: { role: "assistant" } }] })
  calls.forEach((c, i) => {
    const half = Math.floor(c.arguments.length / 2)
    body += chunk({
      provider: host,
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: i,
                id: `call_${i}`,
                type: "function",
                function: { name: c.name, arguments: c.arguments.slice(0, half) },
              },
            ],
          },
        },
      ],
    })
    body += chunk({
      provider: host,
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: i, function: { arguments: c.arguments.slice(half) } }] },
        },
      ],
    })
  })
  body += chunk({ provider: host, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
  body += "data: [DONE]\n\n"
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
}

function upstream(host: string, calls: Call[]) {
  const bodies: Array<Record<string, unknown>> = []
  const f = async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return sseCalls(host, calls)
  }
  return { bodies, fetch: Object.assign(f, { preconnect: fetch.preconnect }) as typeof fetch }
}

async function call(f: typeof fetch): Promise<void> {
  const res = await f("https://openrouter.test/api/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: "user", content: "hi" }],
      tools: TOOLS,
      stream: true,
    }),
  })
  await res.text()
  await new Promise((r) => setTimeout(r, 5))
}

const providerOf = (body: Record<string, unknown> | undefined) =>
  (body?.provider ?? {}) as Record<string, unknown>

let spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  for (const s of spies) s.mockRestore()
  spies = []
})

describe("reading a response's tool calls", () => {
  it("assembles streamed calls from their deltas, and reads a JSON body", () => {
    const c = new ToolCallCollector()
    const res =
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"a","arguments":"{\\"x\\""}}]}}]}\n\n' +
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":":1}"}}]}}]}\n\ndata: [DONE]\n\n'
    // Split mid-line: a piece boundary never loses a line.
    c.pushStream(res.slice(0, 50))
    c.pushStream(res.slice(50))
    expect(c.calls()).toEqual([{ name: "a", arguments: '{"x":1}' }])

    const j = new ToolCallCollector()
    j.pushJson(
      JSON.stringify({
        choices: [{ message: { tool_calls: [{ function: { name: "b", arguments: "{}" } }] } }],
      }),
    )
    expect(j.calls()).toEqual([{ name: "b", arguments: "{}" }])
  })

  it("an empty-argument call: an entry call with no tool or no arguments, or a bare call to a tool that requires some", () => {
    const required = requiredParamsByTool({ tools: TOOLS })
    expect(required.get("tickets__get")).toEqual(["id"])
    expect(isEmptyArgumentCall(callTool({ name: "mail__search", arguments: {} }), required)).toBe(
      true,
    )
    expect(isEmptyArgumentCall(callTool({ name: "mail__search" }), required)).toBe(true)
    expect(isEmptyArgumentCall(callTool({ arguments: {} }), required)).toBe(true)
    expect(isEmptyArgumentCall({ name: "kernel__call_tool", arguments: "" }, required)).toBe(true)
    expect(isEmptyArgumentCall({ name: "tickets__get", arguments: "{}" }, required)).toBe(true)
    expect(
      isEmptyArgumentCall(callTool({ name: "mail__search", arguments: { q: "x" } }), required),
    ).toBe(false)
    expect(isEmptyArgumentCall({ name: "tickets__get", arguments: '{"id":"t"}' }, required)).toBe(
      false,
    )
    // A tool that takes none.
    expect(isEmptyArgumentCall({ name: "kernel__setup_state", arguments: "{}" }, required)).toBe(
      false,
    )
    // Malformed arguments are another fault.
    expect(isEmptyArgumentCall({ name: "tickets__get", arguments: "{" }, required)).toBe(false)
  })

  it("a healthy thread: a few empty calls among many are no fault", () => {
    expect(isToolArgsFault({ empty: MIN_EMPTY_CALLS - 1, total: MIN_EMPTY_CALLS - 1 })).toBe(false)
    expect(isToolArgsFault({ empty: MIN_EMPTY_CALLS, total: MIN_EMPTY_CALLS * 3 })).toBe(false)
    expect(isToolArgsFault({ empty: MIN_EMPTY_CALLS, total: MIN_EMPTY_CALLS * 2 })).toBe(true)
    expect(isToolArgsFault({ empty: 26, total: 31 })).toBe(true)
  })

  it("the cooldown read is cached per process, and a local cooldown applies at once", async () => {
    const inner = new MemoryFaults()
    let reads = 0
    const counting: ToolArgsFaultStore = {
      count: (k, e, t) => inner.count(k, e, t),
      cooling: (m) => {
        reads++
        return inner.cooling(m)
      },
      cool: (m, h) => inner.cool(m, h),
    }
    const store = withCachedCooling(counting)
    expect(await store.cooling(MODEL)).toEqual([])
    expect(await store.cooling(MODEL)).toEqual([])
    expect(reads).toBe(1)
    await store.cool(MODEL, "HostA")
    expect(await store.cooling(MODEL)).toEqual(["HostA"])
  })
})

describe("a pinned host that loses tool arguments", () => {
  it("cools down once the thread's calls prove it, and the thread re-pins with reason empty_tool_arguments", async () => {
    const pins = new MemoryPins()
    const faults = new MemoryFaults()
    pins.map.set(providerPinKey(THREAD_A, MODEL), "HostA")
    const warn = spyOn(providerPinLog, "warn")
    spies.push(warn)
    const broken = upstream("HostA", [
      callTool({ name: "mail__search", arguments: {} }),
      callTool({ name: "mail__read", arguments: {} }),
    ])
    const f = providerPinFetch(broken.fetch, THREAD_A, pins, RANKED, {
      deniedHosts: [],
      toolArgsFaults: faults,
      speeds: NO_SPEEDS,
    })
    await call(f)
    // Two empty calls: not proof yet.
    expect(faults.cooled.size).toBe(0)
    await call(f)
    expect([...(faults.cooled.get(MODEL) ?? [])]).toEqual(["HostA"])
    expect(
      warn.mock.calls.some(
        (c) => (c[0] as { event?: string }).event === "provider_tool_arguments_lost",
      ),
    ).toBe(true)

    // The next request leaves HostA and re-pins where it lands.
    const healthy = upstream("HostB", [callTool({ name: "mail__search", arguments: { q: "x" } })])
    const g = providerPinFetch(healthy.fetch, THREAD_A, pins, RANKED, {
      deniedHosts: [],
      toolArgsFaults: faults,
      speeds: NO_SPEEDS,
    })
    await call(g)
    expect(providerOf(healthy.bodies[0]).ignore).toContain("HostA")
    expect(providerOf(healthy.bodies[0]).order).toEqual(["HostB"])
    expect(pins.map.get(providerPinKey(THREAD_A, MODEL))).toBe("HostB")
    const switched = warn.mock.calls.find(
      (c) => (c[0] as { event?: string }).event === "provider_pin_switched",
    )
    expect(switched?.[0]).toMatchObject({
      from: "HostA",
      to: "HostB",
      reason: "empty_tool_arguments",
    })
  })

  it("another thread pinned there leaves it too, without burning its own turns", async () => {
    const pins = new MemoryPins()
    const faults = new MemoryFaults()
    await faults.cool(MODEL, "HostA")
    pins.map.set(providerPinKey(THREAD_B, MODEL), "HostA")
    const up = upstream("HostB", [])
    const f = providerPinFetch(up.fetch, THREAD_B, pins, RANKED, {
      deniedHosts: [],
      toolArgsFaults: faults,
      speeds: NO_SPEEDS,
    })
    await call(f)
    expect(providerOf(up.bodies[0]).ignore).toContain("HostA")
    expect(pins.map.get(providerPinKey(THREAD_B, MODEL))).toBe("HostB")
  })

  it("a thread whose calls carry their arguments counts no fault", async () => {
    const pins = new MemoryPins()
    const faults = new MemoryFaults()
    pins.map.set(providerPinKey(THREAD_A, MODEL), "HostA")
    const up = upstream("HostA", [
      callTool({ name: "mail__search", arguments: { q: "x" } }),
      { name: "kernel__setup_state", arguments: "{}" },
    ])
    const f = providerPinFetch(up.fetch, THREAD_A, pins, RANKED, {
      deniedHosts: [],
      toolArgsFaults: faults,
      speeds: NO_SPEEDS,
    })
    for (let i = 0; i < 4; i++) await call(f)
    expect(faults.cooled.size).toBe(0)
    expect([...faults.counts.values()]).toEqual([{ empty: 0, total: 8 }])
    expect(providerOf(up.bodies[3]).order).toEqual(["HostA", "HostB"])
  })
})
