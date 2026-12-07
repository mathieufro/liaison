// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A tool's `cardOnly` keys reach the model as the card's marker (where the rows are, how many),
// live and replayed, while the stored result and an outside MCP client keep the whole result.
// Measured 2026-12: given the team's per-person capacity rows, every model tried re-sorted the
// people by free hours in its text, whatever the tool's order. With the rows on the card only, the
// text has no list to sort. A bare "shown on the card" then read as data that did not come back;
// the marker says the person has the rows with the answer, and only when a card is drawn.

import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test"
import type { ResolvedCard } from "@liaison/shared"
import { z } from "zod"
import type { ActorContext } from "~/db/rls"
import { convertToCoreMessages } from "~/modules/agent/context/context"
import { CARD_ONLY_VALUE, cardOnlyMarker, withoutCardOnly } from "~/modules/agent/tools/card-only"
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
  left: [],
}

const CARD = {
  kind: "groups",
  pill: { label: "Week" },
  title: "{{result.title}}",
  groups: {
    path: "result.groups",
    label: "{{group.label}}",
    rows: { path: "group.rows", id: "row.name", name: "{{row.name}}" },
  },
}
const TOOL = { cardOnly: ["people", "groups", "left"], resultCard: CARD }

/** What the model reads in place of the people: the card is with its answer, and holds 2 rows. */
const MARKER = `${CARD_ONLY_VALUE}: People, 2 rows`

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
      resultCard: CARD,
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

  it("live: each card-only key reads as the card with the answer and its rows, the rest as is", async () => {
    const { output, model } = await live()
    expect(model.type).toBe("json")
    expect(model.value.people).toBe(MARKER)
    expect(model.value.groups).toBe(MARKER)
    expect(model.value.title).toBe("Week 47")
    expect(model.value.totals).toEqual(RESULT.totals)
    // An empty part hides nothing: it reads as it is, never as rows on a card.
    expect(model.value.left).toEqual([])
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
    expect(value?.people).toBe(MARKER)
    expect(value?.groups).toBe(MARKER)
    expect(JSON.stringify(value)).not.toContain("Ana")
  })

  it("replayed: the card the person was shown is what the marker counts", () => {
    const shown = {
      kind: "groups",
      pill: { label: "Week" },
      title: "Week 47",
      groups: [
        { label: "People", rows: [{ id: "a", name: "Ana", cells: {}, links: [] }] },
        { label: "Left", rows: [] },
      ],
    }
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
                card: shown,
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
      content: Array<{ output: { value: Record<string, unknown> } }>
    }
    expect(toolMsg.content[0]?.output.value.people).toBe(
      `${CARD_ONLY_VALUE}: People, 1 row; Left, 0 rows`,
    )
  })

  it("an outside MCP client gets the whole result: it has no card", async () => {
    const { model } = await live("gateway")
    if (model) expect(model.value.people).toEqual(RESULT.people)
  })

  it("leaves a result alone when the tool declares nothing, or it is not an object", () => {
    expect(withoutCardOnly(RESULT, undefined)).toBe(RESULT)
    expect(withoutCardOnly("text", TOOL)).toBe("text")
    expect(withoutCardOnly([1, 2], TOOL)).toEqual([1, 2])
    const none = { title: "x" }
    expect(withoutCardOnly(none, TOOL)).toBe(none)
  })

  it("a result that draws no card reaches the model whole: nothing is on a card", () => {
    // No title, so the template draws no card and the person sees none.
    const { title: _t, ...untitled } = RESULT
    expect(withoutCardOnly(untitled, TOOL)).toBe(untitled)
  })

  it("the marker names what the card holds, and stays bare for a card with no rows", () => {
    const list: ResolvedCard = { kind: "list", pill: { label: "x" }, items: [{ label: "a" }] }
    const number: ResolvedCard = { kind: "number", pill: { label: "x" } }
    expect(cardOnlyMarker(list)).toBe(`${CARD_ONLY_VALUE}: 1 row`)
    expect(cardOnlyMarker(number)).toBe(CARD_ONLY_VALUE)
  })
})
