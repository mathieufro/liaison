// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A ring nobody answered and a declined ring (calls service `postRingLine`,
// S2): the platform's muted centered line in the reader's language, never a
// post by the caller or the callee.
import { Route, Router } from "@solidjs/router"
import { cleanup, render, screen } from "@solidjs/testing-library"
import type { JSX } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { I18nProvider } from "~/modules/i18n/i18n-context"
import MessageRow from "~/modules/threads/MessageRow"
import type { Message } from "~/modules/threads/message-store"

const apiMocks = {
  get: vi.fn().mockResolvedValue(undefined),
  post: vi.fn(),
  getEnvelope: vi.fn().mockResolvedValue({ data: [] }),
}

vi.mock("~/modules/shell/ApiContext", () => ({
  useApi: () => apiMocks,
  useOptionalApi: () => apiMocks,
  ApiProvider: (p: { children: JSX.Element }) => p.children,
}))

vi.mock("~/modules/auth/auth-store", () => ({
  hasScope: () => true,
  userFromToken: () => ({ userId: "me", name: "Me", scopes: ["*"] }),
  onAuthCleared: () => () => {},
}))

const noop = () => {}

function line(type: "call_missed" | "call_declined", authorName: string): Message {
  return {
    id: `m-${type}`,
    threadId: "t-1",
    authorId: "ana",
    authorName,
    authorAvatarUrl: null,
    authorType: "system",
    content: "server copy",
    mentions: null,
    metadata: { type, callId: "call-1", callerId: "ana", calleeId: "me" } as Message["metadata"],
    reactions: [],
    attachments: [],
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2026-11-29T10:00:00Z").toISOString(),
  } as unknown as Message
}

function renderRow(msg: Message, locale: "en" | "fr" = "en") {
  return render(() => (
    <Router>
      <Route
        path="/*"
        component={() => (
          <I18nProvider initialLocale={locale}>
            <MessageRow
              message={msg}
              grouped={false}
              currentUserId="me"
              onEdit={noop}
              onDelete={noop}
              onReaction={noop}
              onRemoveReaction={noop}
              renderContent={(c: string) => c}
            />
          </I18nProvider>
        )}
      />
    </Router>
  ))
}

afterEach(() => cleanup())

describe("call system lines", () => {
  it("draws a missed ring as the platform's line naming the caller", () => {
    renderRow(line("call_missed", "Ana Lopez"))
    const row = screen.getByTestId("message-row-system-line")
    expect(row.dataset.systemLine).toBe("call-missed")
    expect(row.textContent).toBe("Missed call from Ana Lopez")
    expect(screen.queryByTestId("message-row")).toBeNull()
  })

  it("draws a declined ring naming the callee, in French for a French reader", () => {
    renderRow(line("call_declined", "Ben Ito"), "fr")
    const row = screen.getByTestId("message-row-system-line")
    expect(row.dataset.systemLine).toBe("call-declined")
    expect(row.textContent).toBe("Ben Ito a refusé l'appel")
  })
})
