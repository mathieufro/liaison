// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { jsonSchema, simulateReadableStream, stepCountIs, tool } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { z } from "zod"
import {
  indexedToolPart,
  loadedToolPart,
  renderIndexedToolsBlock,
  toolPurpose,
} from "~/modules/agent/context/guide-notes"
import { runAgentStream } from "~/modules/agent/runtime/agent-service"
import { type RunContext, runContextStore } from "~/modules/agent/runtime/run-context"
import { handleCallTool, lostArgumentsNote } from "~/modules/agent/tools/call-tool"
import {
  CALL_TOOL_SDK_NAME,
  callToolArguments,
  callToolInputHasNoArguments,
  describeLoadedTool,
  fixedToolListFrame,
  undeliveredLoadedTools,
  unwrapCallTool,
  validateLoadedToolInput,
  wrapOffListToolCalls,
} from "./fixed-tool-list"

describe("the call through kernel__call_tool", () => {
  const held = ["kernel__call_tool", "kernel__tool_search", "tickets__get"]

  it("becomes a call to the loaded tool it names, with its arguments as the input", () => {
    expect(
      unwrapCallTool(JSON.stringify({ name: "tickets__get", arguments: { ticketId: "t1" } }), held),
    ).toEqual({ toolName: "tickets__get", input: JSON.stringify({ ticketId: "t1" }) })
  })

  it("reads the arguments in the shapes weak models write them", () => {
    expect(callToolArguments({ name: "x", arguments: '{"a":1}' })).toEqual({ a: 1 })
    expect(callToolArguments({ name: "x", args: { a: 1 } })).toEqual({ a: 1 })
    expect(callToolArguments({ name: "x", a: 1 })).toEqual({ a: 1 })
    expect(
      unwrapCallTool(JSON.stringify({ name: "tickets:get", arguments: {} }), held)?.toolName,
    ).toBe("tickets__get")
  })

  it("is left to the entry itself when it names no held tool", () => {
    expect(unwrapCallTool(JSON.stringify({ name: "tickets__nope", arguments: {} }), held)).toBe(
      null,
    )
    expect(unwrapCallTool(JSON.stringify({ name: CALL_TOOL_SDK_NAME }), held)).toBe(null)
    expect(unwrapCallTool("not json", held)).toBe(null)
  })
})

describe("the history the provider is sent", () => {
  it("writes a call to a tool off the list, and its result, as the entry call it was made through", () => {
    const prompt = [
      { role: "user" as const, content: [{ type: "text" as const, text: "hi" }] },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "c1",
            toolName: "tickets__get",
            input: { ticketId: "t1" },
          },
          {
            type: "tool-call" as const,
            toolCallId: "c2",
            toolName: "kernel__tool_search",
            input: { query: "q" },
          },
        ],
      },
      {
        role: "tool" as const,
        content: [
          {
            type: "tool-result" as const,
            toolCallId: "c1",
            toolName: "tickets__get",
            output: { type: "text" as const, value: "ok" },
          },
        ],
      },
    ]
    const out = wrapOffListToolCalls(prompt, new Set(["kernel__tool_search", CALL_TOOL_SDK_NAME]))
    const assistant = out[1] as (typeof prompt)[1]
    expect(assistant.content[0]).toMatchObject({
      toolName: CALL_TOOL_SDK_NAME,
      input: { name: "tickets__get", arguments: { ticketId: "t1" } },
    })
    expect(assistant.content[1]).toBe(prompt[1].content[1])
    expect((out[2] as (typeof prompt)[2]).content[0]).toMatchObject({
      toolName: CALL_TOOL_SDK_NAME,
    })
    // Nothing off the list: the same prompt object, untouched.
    expect(wrapOffListToolCalls(prompt, new Set(["tickets__get", "kernel__tool_search"]))).toBe(
      prompt,
    )
  })
})

describe("a loaded tool's schema and an argument error", () => {
  const tool = {
    description: "Get one ticket.",
    inputSchema: jsonSchema(
      { type: "object", properties: { ticketId: { type: "string" } }, required: ["ticketId"] },
      {
        validate: (value) => {
          const r = z.object({ ticketId: z.string() }).safeParse(value)
          return r.success ? { success: true, value: r.data } : { success: false, error: r.error }
        },
      },
    ),
  }

  it("describes the tool as the tool list would", () => {
    expect(describeLoadedTool("tickets__get", tool)).toEqual({
      name: "tickets__get",
      description: "Get one ticket.",
      parameters: {
        type: "object",
        properties: { ticketId: { type: "string" } },
        required: ["ticketId"],
      },
    })
  })

  it("names the tool, what is wrong and the parameters it expects", async () => {
    expect(await validateLoadedToolInput(tool, { ticketId: "t1" })).toEqual({ ok: true })
    const listed = new Set(["kernel__call_tool"])
    const frame = {
      turnToolNames: new Set(["kernel__call_tool", "tickets__get"]),
      fixedToolList: {
        listed,
        isLoaded: () => true,
        describe: (name: string) => describeLoadedTool(name, tool),
        validate: (_name: string, args: unknown) => validateLoadedToolInput(tool, args),
      },
    } as unknown as RunContext
    const error = await runContextStore
      .run(frame, () =>
        handleCallTool({ name: "tickets__get", arguments: { id: "t1" } }, { orgId: "o" }),
      )
      .then(
        () => null,
        (e: Error) => e.message,
      )
    expect(error).toContain("Invalid arguments for tickets__get")
    expect(error).toContain("ticketId")
    expect(error).toContain('"required":["ticketId"]')
    expect(error).toContain('kernel__call_tool with {"name": "tickets__get"')
    // The usual wrong call: a name close to the real one. The answer says which is which.
    expect(error).toContain("It does not take id; it takes ticketId.")
  })

  // The walk read "Tool kernel:call_tool failed (HTTP 500 tool_error)" over the model's wrong
  // arguments, logged at level 50, and told it the call was terminal.
  it("is a refusal the model can correct, not a server fault", async () => {
    const frame = {
      fixedToolList: {
        listed: new Set<string>(),
        isLoaded: () => true,
        describe: (name: string) => describeLoadedTool(name, tool),
        validate: (_name: string, args: unknown) => validateLoadedToolInput(tool, args),
      },
      turnToolNames: new Set(["tickets__get"]),
    } as unknown as RunContext
    const refused = (await runContextStore
      .run(frame, () =>
        handleCallTool({ name: "tickets__get", arguments: { id: "t1" } }, { orgId: "o" }),
      )
      .then(
        () => null,
        (e: unknown) => e,
      )) as { safe?: boolean; code?: string; retryable?: boolean } | null
    expect(refused).toMatchObject({ safe: true, code: "invalid_params", retryable: true })

    const unknownName = (await runContextStore
      .run(frame, () => handleCallTool({ name: "nothing__like_it", arguments: {} }, { orgId: "o" }))
      .then(
        () => null,
        (e: unknown) => e,
      )) as { code?: string } | null
    expect(unknownName).toMatchObject({ code: "invalid_params" })
  })
})

describe("a name that is no tool the turn holds", () => {
  it("points at a search by job, not at selecting the name, and keeps the log marker", async () => {
    const frame = {
      turnToolNames: new Set(["kernel__call_tool", "knowledge__get"]),
      fixedToolList: { listed: new Set(["kernel__call_tool"]), isLoaded: () => true },
    } as unknown as RunContext
    const error = await runContextStore
      .run(frame, () =>
        handleCallTool({ name: "mail__getSyncStatus", arguments: {} }, { orgId: "o" }),
      )
      .then(
        () => null,
        (e: Error) => e.message,
      )
    expect(error).toContain('No tool named "mail__getSyncStatus" is available to you')
    expect(error).toContain("renamed or replaced")
    expect(error).toContain("describe the job in words with kernel__tool_search")
    expect(error).toContain('"select:<exact name>" only works for a name that search has returned')
    expect(error).not.toContain("Did you mean")
  })
})

describe("a tool loaded on speculation is listed by name until the model asks for it", () => {
  const schemaOf = (props: Record<string, unknown>, required: string[]) =>
    jsonSchema({ type: "object", properties: props, required })
  const tools: Record<string, unknown> = {
    kernel__call_tool: { description: "Call a loaded tool.", inputSchema: schemaOf({}, []) },
    shop__orders_search: {
      description:
        "Search the shop's orders by customer, status or date. Returns at most 50 orders per page.\nLong usage notes follow.",
      inputSchema: schemaOf({ uniqueOrderFilterParam: { type: "string" } }, []),
    },
    shop__refund: {
      description: "Refund an order.",
      inputSchema: schemaOf({ orderId: { type: "string" } }, ["orderId"]),
    },
  }
  const listed = new Set(["kernel__call_tool"])
  const active = Object.keys(tools)

  it("sends one index line per speculative tool, its schema not at all", () => {
    const delivered = new Set<string>()
    const { loaded, indexed, parts } = undeliveredLoadedTools(
      active,
      listed,
      tools,
      delivered,
      (name) => name === "shop__orders_search",
    )
    expect(loaded.map((t) => t.name)).toEqual(["shop__refund"])
    expect(indexed.map((t) => t.name)).toEqual(["shop__orders_search"])
    expect(parts).toEqual([indexedToolPart("shop__orders_search"), loadedToolPart("shop__refund")])
    const block = renderIndexedToolsBlock(indexed)
    expect(block).toContain(
      "- shop__orders_search: Search the shop's orders by customer, status or date.",
    )
    expect(block).not.toContain("uniqueOrderFilterParam")
    expect(block).not.toContain("Long usage notes")
    expect(block).toContain("kernel__call_tool")
    expect(block).toContain('"select:<its name>"')
  })

  it("sends the index line once, and the schema once the tool is asked for", () => {
    const delivered = new Set([
      indexedToolPart("shop__orders_search"),
      loadedToolPart("shop__refund"),
    ])
    // Still known by name only: nothing new to send.
    const again = undeliveredLoadedTools(active, listed, tools, delivered, () => true)
    expect(again.loaded).toEqual([])
    expect(again.indexed).toEqual([])
    // Asked for (searched or called): the full schema, as its `tool:` part.
    const asked = undeliveredLoadedTools(active, listed, tools, delivered, () => false)
    expect(asked.loaded.map((t) => t.name)).toEqual(["shop__orders_search"])
    expect(asked.parts).toEqual([loadedToolPart("shop__orders_search")])
    expect(JSON.stringify(asked.loaded[0]?.parameters)).toContain("uniqueOrderFilterParam")
    // Delivered in full: never listed by name again.
    delivered.add(loadedToolPart("shop__orders_search"))
    expect(undeliveredLoadedTools(active, listed, tools, delivered, () => true).indexed).toEqual([])
  })

  it("states a tool's purpose in one sentence", () => {
    expect(toolPurpose("Refund an order. Partial refunds take an amount.")).toBe("Refund an order.")
    expect(toolPurpose("\n  Look up v1.2 of a doc\nmore")).toBe("Look up v1.2 of a doc")
    expect(toolPurpose("x".repeat(300))).toHaveLength(160)
  })

  it("a call through the entry asks for the tool, and bad arguments come back with its parameters", async () => {
    const requested: string[] = []
    const frame = {
      turnToolNames: new Set(active),
      fixedToolList: fixedToolListFrame(
        listed,
        {
          ...tools,
          shop__refund: {
            description: "Refund an order.",
            inputSchema: jsonSchema(
              {
                type: "object",
                properties: { orderId: { type: "string" } },
                required: ["orderId"],
              },
              {
                validate: (value) => {
                  const r = z.object({ orderId: z.string() }).safeParse(value)
                  return r.success
                    ? { success: true, value: r.data }
                    : { success: false, error: r.error }
                },
              },
            ),
          },
        },
        () => true,
        (names) => requested.push(...names),
      ),
    } as unknown as RunContext
    const error = await runContextStore
      .run(frame, () =>
        handleCallTool({ name: "shop__refund", arguments: { order: "1" } }, { orgId: "o" }),
      )
      .then(
        () => null,
        (e: Error) => e.message,
      )
    expect(requested).toEqual(["shop__refund"])
    expect(error).toContain("Invalid arguments for shop__refund")
    expect(error).toContain('"required":["orderId"]')
  })
})

// A host can return a call through kernel__call_tool with its arguments gone
// (`{"name": "mail__search", "arguments": {}}`). Run as it came, a search runs
// unfiltered and its result reads as an answer.
/** One step the mock model streams, as its constructor takes it. */
type DoStream = NonNullable<
  NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>["doStream"]
>
type Step = Extract<DoStream, readonly unknown[]>[number]

describe("a call through the entry whose arguments were lost", () => {
  const USAGE = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 5, text: 5, reasoning: 0 },
  }
  const finish = (unified: "stop" | "tool-calls") => ({
    type: "finish" as const,
    finishReason: { unified, raw: unified },
    usage: USAGE,
  })
  const callStep = (calls: Array<{ name: string; arguments: Record<string, unknown> }>): Step => ({
    stream: simulateReadableStream({
      chunks: [
        { type: "stream-start" as const, warnings: [] },
        ...calls.map((c, i) => ({
          type: "tool-call" as const,
          toolCallId: `c${i}-${Math.random()}`,
          toolName: CALL_TOOL_SDK_NAME,
          input: JSON.stringify(c),
        })),
        finish("tool-calls"),
      ],
    }),
  })
  // A fresh stream per use: a stream is read once.
  const textStep = (): Step => ({
    stream: simulateReadableStream({
      chunks: [
        { type: "stream-start" as const, warnings: [] },
        { type: "text-start" as const, id: "t1" },
        { type: "text-delta" as const, id: "t1", delta: "done" },
        { type: "text-end" as const, id: "t1" },
        finish("stop"),
      ],
    }),
  })

  async function run(steps: Array<Step>) {
    const ran: Array<{ tool: string; input: unknown }> = []
    const record = (name: string) => async (input: unknown) => {
      ran.push({ tool: name, input })
      return { ok: true }
    }
    const model = new MockLanguageModelV4({ doStream: steps })
    const result = runAgentStream({
      model,
      stepTokenCap: null,
      system: "sys",
      messages: [{ role: "user", content: "mail from Ada?" }],
      fixedToolList: new Set([CALL_TOOL_SDK_NAME]),
      tools: {
        [CALL_TOOL_SDK_NAME]: tool({
          description: "call a loaded tool",
          inputSchema: z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) }),
          execute: record(CALL_TOOL_SDK_NAME),
        }),
        mail__search: tool({
          description: "search mail",
          inputSchema: z.object({ query: z.string().optional() }),
          execute: record("mail__search"),
        }),
        mail__listAccounts: tool({
          description: "list accounts",
          inputSchema: z.object({}),
          execute: record("mail__listAccounts"),
        }),
      },
      stopWhen: stepCountIs(steps.length),
    })
    await result.text
    return ran
  }

  it("is answered by the entry, not run, for a tool that takes arguments; a later step's repeat runs", async () => {
    const empty = { name: "mail__search", arguments: {} }
    const ran = await run([callStep([empty, empty]), callStep([empty]), textStep()])
    // Step 1: both empty calls go to the entry (which answers that the arguments were lost).
    expect(ran.slice(0, 2).map((r) => r.tool)).toEqual([CALL_TOOL_SDK_NAME, CALL_TOOL_SDK_NAME])
    // Step 2: the model repeated it after that answer: it meant no arguments, so it runs.
    expect(ran[2]).toEqual({ tool: "mail__search", input: {} })
    expect(ran).toHaveLength(3)
  })

  it("never holds back a call with arguments, or an empty call to a tool that takes none", async () => {
    const ran = await run([
      callStep([
        { name: "mail__search", arguments: { query: "from:ada" } },
        { name: "mail__listAccounts", arguments: {} },
      ]),
      textStep(),
    ])
    expect(ran).toEqual([
      { tool: "mail__search", input: { query: "from:ada" } },
      { tool: "mail__listAccounts", input: {} },
    ])
  })

  it("the entry's answer says the arguments were lost and how to resend them", async () => {
    const params = { type: "object", properties: { conversationId: { type: "string" } } }
    expect(lostArgumentsNote("mail__read", {}, params)).toContain("lost on the way")
    expect(lostArgumentsNote("mail__read", {}, params)).toContain(
      'kernel__call_tool with {"name": "mail__read"',
    )
    expect(lostArgumentsNote("mail__read", { conversationId: "c1" }, params)).toBeNull()
    expect(
      lostArgumentsNote("mail__listAccounts", {}, { type: "object", properties: {} }),
    ).toBeNull()

    const tool = {
      description: "Read one conversation.",
      inputSchema: jsonSchema(params),
    }
    const frame: RunContext = {
      runId: "r1",
      parentRunId: null,
      rootRunId: "r1",
      nestingDepth: 0,
      turnToolNames: new Set(["mail__read"]),
      fixedToolList: {
        listed: new Set([CALL_TOOL_SDK_NAME]),
        isLoaded: () => true,
        describe: (name: string) => describeLoadedTool(name, tool),
        validate: (_name: string, args: unknown) => validateLoadedToolInput(tool, args),
      },
    }
    const answer = await runContextStore.run(frame, () =>
      handleCallTool({ name: "mail__read", arguments: {} }, { orgId: "o" }),
    )
    expect(answer).toMatchObject({ ran: false })
    expect(JSON.stringify(answer)).toContain("lost on the way")
  })

  it("reads an input with no arguments in any of the shapes", () => {
    expect(callToolInputHasNoArguments('{"name":"x","arguments":{}}')).toBe(true)
    expect(callToolInputHasNoArguments('{"name":"x"}')).toBe(true)
    expect(callToolInputHasNoArguments('{"name":"x","arguments":"{}"}')).toBe(true)
    expect(callToolInputHasNoArguments('{"name":"x","arguments":{"a":1}}')).toBe(false)
    expect(callToolInputHasNoArguments('{"name":"x","a":1}')).toBe(false)
    expect(callToolInputHasNoArguments("nope")).toBe(false)
  })
})
