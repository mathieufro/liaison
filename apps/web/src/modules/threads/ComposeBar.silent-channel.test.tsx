// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The silent channel: a conversation no agent takes part in. An agent answers
// in a thread only when one is seated there or the message mentions one, so a
// question written into a room of people alone reaches no agent. The composer
// says so, in one calm line, and its affordance opens the mention picker on
// the org's agents.
import { Route, Router } from "@solidjs/router"
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"
import { editorOf, typeInto } from "~/modules/editor/test-helpers"
import { ApiProvider } from "~/modules/shell/ApiContext"
import ComposeBar from "~/modules/threads/ComposeBar"
import { addThread, resetThreadStore } from "~/modules/threads/thread-store"

const personalDm = vi.hoisted(() => ({ id: undefined as string | undefined }))
vi.mock("~/modules/threads/personal-dm-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/modules/threads/personal-dm-store")>()),
  knownPersonalAgentDmId: () => personalDm.id,
}))

// The picker's search is not under test: the stub says what it was opened
// with (trigger, query, the kinds it is narrowed to) and offers one agent.
const FINANCE = { type: "agent", id: "a1", label: "Finance", secondaryLabel: "@finance" }
vi.mock("~/modules/threads/MentionAutocomplete", () => ({
  MentionAutocomplete: (props: {
    query: string
    trigger: string
    only?: string
    onSelect: (item: unknown) => void
  }) => (
    <button
      type="button"
      data-testid="mention-picker"
      data-query={`${props.trigger}${props.query}`}
      data-only={props.only ?? ""}
      onClick={() => props.onSelect(FINANCE)}
    />
  ),
}))

vi.stubGlobal(
  "fetch",
  vi.fn(() =>
    Promise.resolve({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null),
      },
      text: () => Promise.resolve(JSON.stringify({ data: [] })),
    }),
  ),
)

const PERSON = { id: "u-1", name: "Person One", participantType: "user" }
const COLLEAGUE = { id: "u-2", name: "Person Two", participantType: "user" }
const AGENT_SEAT = { id: "a-seat", name: "Support", participantType: "agent", agentId: "a2" }

function seedThread(id: string, overrides: Record<string, unknown> = {}) {
  addThread({
    id,
    type: "thread",
    title: "Launch",
    discoverable: true,
    participants: [PERSON, COLLEAGUE],
    ...overrides,
  })
}

async function renderCompose(threadId?: string, opts: { disabled?: boolean } = {}) {
  render(() => (
    <Router>
      <Route
        path="/*"
        component={() => (
          <ApiProvider>
            <ComposeBar onSend={vi.fn()} threadId={threadId} disabled={opts.disabled} />
          </ApiProvider>
        )}
      />
    </Router>
  ))
  return screen.findByRole("textbox", { name: "Write a message" })
}

const HINT = "compose-silent-channel-hint"

afterEach(() => {
  cleanup()
  resetThreadStore()
  personalDm.id = undefined
})

describe("the silent channel hint", () => {
  it("shows in a conversation of people only, with an empty draft", async () => {
    seedThread("t-people")
    await renderCompose("t-people")
    const hint = await screen.findByTestId(HINT)
    expect(hint.textContent).toContain("No agent reads this conversation.")
    expect(screen.getByTestId("compose-silent-channel-ask").textContent).toBe(
      "Mention an agent to ask one",
    )
  })

  it("is not shown when an agent takes part in the conversation", async () => {
    seedThread("t-seated", { participants: [PERSON, COLLEAGUE, AGENT_SEAT] })
    await renderCompose("t-seated")
    expect(screen.queryByTestId(HINT)).toBeNull()
  })

  it("is not shown in a conversation with an agent, nor in the personal agent DM", async () => {
    seedThread("t-agent-chat", { type: "agent_chat", participants: [PERSON] })
    await renderCompose("t-agent-chat")
    expect(screen.queryByTestId(HINT)).toBeNull()
    cleanup()

    seedThread("t-dm", { participants: [PERSON] })
    personalDm.id = "t-dm"
    await renderCompose("t-dm")
    expect(screen.queryByTestId(HINT)).toBeNull()
  })

  it("is not shown before the conversation is known, nor on a disabled composer", async () => {
    await renderCompose("t-unknown")
    expect(screen.queryByTestId(HINT)).toBeNull()
    cleanup()

    seedThread("t-disabled")
    await renderCompose("t-disabled", { disabled: true })
    expect(screen.queryByTestId(HINT)).toBeNull()
  })

  it("stays while the draft mentions only people, and goes once it mentions an agent", async () => {
    seedThread("t-draft")
    const editor = await renderCompose("t-draft")
    const ed = editorOf(editor)
    ed.commands.insertContent({ type: "mention", attrs: { label: "Person Two", ref: "user:u-2" } })
    expect(screen.getByTestId(HINT)).toBeTruthy()
    ed.commands.insertContent({ type: "mention", attrs: { label: "finance", ref: "agent:a1" } })
    await waitFor(() => expect(screen.queryByTestId(HINT)).toBeNull())
    // Taking the agent out of the draft brings the line back.
    ed.commands.clearContent(true)
    await waitFor(() => expect(screen.getByTestId(HINT)).toBeTruthy())
  })

  it("its affordance opens the mention picker on the agents, and a pick hides it", async () => {
    seedThread("t-ask")
    const editor = await renderCompose("t-ask")
    typeInto(editorOf(editor), "can someone check")
    fireEvent.click(screen.getByTestId("compose-silent-channel-ask"))
    const picker = await screen.findByTestId("mention-picker")
    expect(picker.dataset.query).toBe("@")
    expect(picker.dataset.only).toBe("agent")
    fireEvent.click(picker)
    expect(editor.querySelector(".mention-pill")?.textContent).toBe("@finance")
    await waitFor(() => expect(screen.queryByTestId(HINT)).toBeNull())
  })

  it("a picker the writer opens by typing @ is not narrowed to agents", async () => {
    seedThread("t-typed")
    const editor = await renderCompose("t-typed")
    typeInto(editorOf(editor), "@")
    const picker = await screen.findByTestId("mention-picker")
    expect(picker.dataset.only).toBe("")
  })
})
