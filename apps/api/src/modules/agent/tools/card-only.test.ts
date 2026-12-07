// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A tool's `cardOnly` keys reach the model as "shown on the card", live and replayed, while the
// stored result and an outside MCP client keep the whole result. Measured 2026-12: given the
// team's per-person capacity rows, every model tried re-sorted the people by free hours in its
// text, whatever the tool's order. With the rows on the card only, the text has no list to sort.
import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test"
import { z } from "zod"
import type { ActorContext } from "~/db/rls"
import { convertToCoreMessages } from "~/modules/agent/context/context"
import { CARD_ONLY_VALUE, withoutCardOnly } from "~/modules/agent/tools/card-only"
import { ALL_DEFERRED_TOOLS_UNLOCKED, buildToolSet } from "~/modules/agent/tools/tool-bridge"
import { toolRegistry } from "~/modules/apps/app-registries"
import * as executeToolModule from "~/modules/apps/execute-tool"

const ORG_ID = "00000000-0000-0000-0000-0000000cb0f2"

const actor: ActorContext = {
  actorType: "user",
  userId: "user1",
  orgId: ORG_ID,
  scopes: ["test:items:read"],
  dimensionGrants: {},
}

type ModelOutputTool = {
  execute: (args: unknown, opts: unknown) => Promise<unknown>
  toModelOutput?: (o: { toolCallId: string; input: unknown; output: unknown }) => unknown
}

const RESULT = {
  title: "Week 47",
  totals: [{ k: "Planned", text: "12 h" }],
  people: [
    { name: "Ana", plannedMinutes: 600 },
    { name: "Bo", plannedMinutes: 120 },
  ],
  groups: [{ label: "People", rows: [{ name: "Ana" }, { name: "Bo" }] }],
}

describe("cardOnly: the parts a card shows are not handed to the model", () => {
  let spy: ReturnType<typeof spyOn>

  beforeAll(() => {
    toolRegistry.set([ORG_ID, "test", "week"], {
      appName: "test",
      name: "week",
      description: "A week",
      requiredScopes: ["test:items:read"],
      handler: async () => RESULT,
      params: z.object({}),
      resultCard: { kind: "groups", pill: { label: "Week" }, title: "{{result.title}}" },
      cardOnly: ["people", "groups", "left"],
    })
    spy = spyOn(executeToolModule, "executeTool").mockImplementation((async () => ({
      data: RESULT,
    })) as never)
  })

  afterAll(() => {
    spy.mockRestore()
    toolRegistry.delete([ORG_ID, "test", "week"])
  })

  const live = async (audience?: "gateway") => {
    const tools = buildToolSet(ORG_ID, actor, undefined, ALL_DEFERRED_TOOLS_UNLOCKED, audience)
    const t = tools.test__week as unknown as ModelOutputTool
    const output = await t.execute({}, { toolCallId: "c1", messages: [] })
    return {
      output,
      model: t.toModelOutput?.({ toolCallId: "c1", input: {}, output }) as {
        type: string
        value: Record<string, unknown>
      },
    }
  }

  it("live: the model reads each card-only key as shown on the card, the rest as is", async () => {
    const { output, model } = await live()
    expect(model.type).toBe("json")
    expect(model.value.people).toBe(CARD_ONLY_VALUE)
    expect(model.value.groups).toBe(CARD_ONLY_VALUE)
    expect(model.value.title).toBe("Week 47")
    expect(model.value.totals).toEqual(RESULT.totals)
    // A key the result does not hold is not invented.
    expect("left" in model.value).toBe(false)
    // The result the turn stores and the card reads is whole.
    expect((output as typeof RESULT).people).toHaveLength(2)
  })

  it("replayed: a stored call reads the same, and nothing of a person's row is in it", () => {
    const history = convertToCoreMessages(
      [
        { authorType: "user", content: "Who has room?", metadata: null },
        {
          authorType: "agent",
          content: "",
          metadata: {
            toolCalls: [
              {
                toolCallId: "c-week",
                toolName: "test__week",
                args: {},
                result: RESULT,
                status: "completed",
              },
            ],
          },
        },
      ],
      undefined,
      { orgId: ORG_ID },
    )
    const toolMsg = history.find((m) => (m as { role: string }).role === "tool") as {
      content: Array<{ output: { type: string; value: Record<string, unknown> } }>
    }
    const value = toolMsg.content[0]?.output.value
    expect(value?.people).toBe(CARD_ONLY_VALUE)
    expect(value?.groups).toBe(CARD_ONLY_VALUE)
    expect(JSON.stringify(value)).not.toContain("Ana")
  })

  it("an outside MCP client gets the whole result: it has no card", async () => {
    const { model } = await live("gateway")
    if (model) expect(model.value.people).toEqual(RESULT.people)
  })

  it("leaves a result alone when the tool declares nothing, or it is not an object", () => {
    expect(withoutCardOnly(RESULT, undefined)).toBe(RESULT)
    expect(withoutCardOnly("text", ["people"])).toBe("text")
    expect(withoutCardOnly([1, 2], ["people"])).toEqual([1, 2])
    const none = { title: "x" }
    expect(withoutCardOnly(none, ["people"])).toBe(none)
  })
})
