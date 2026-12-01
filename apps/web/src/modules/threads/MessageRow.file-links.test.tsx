// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A relay download link pasted into a message expires within minutes. The row draws the file
// it names as the normal attachment chip (read through the authorized metadata route) and
// keeps only the link's label in the text, so the file still opens later, older messages too.

import { Route, Router } from "@solidjs/router"
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library"
import { type JSX, Suspense } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { I18nProvider } from "~/modules/i18n/i18n-context"
import { ApiProvider } from "~/modules/shell/ApiContext"
import MessageRow from "~/modules/threads/MessageRow"
import type { Message } from "~/modules/threads/message-store"

const FILE = "0b6f2c1e-3a4d-4c5e-8f90-123456789abc"
const resolvePageFile = vi.fn()
vi.mock("~/modules/knowledge/page-files", () => ({
  resolvePageFile: (...args: unknown[]) => resolvePageFile(...args),
}))

function b64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}
const TOKEN = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ fileId: FILE }))}.sig`

function agentMessage(content: string): Message {
  return {
    id: "a1",
    threadId: "t1",
    authorId: null,
    authorName: "Personal agent",
    authorAvatarUrl: null,
    authorType: "agent",
    authorAgentId: "agent-1",
    content,
    mentions: null,
    metadata: {},
    reactions: [],
    attachments: [],
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2026-11-29T10:00:00Z").toISOString(),
  } as unknown as Message
}

const noop = () => {}
const renderContent = (content: string): JSX.Element => content

function renderRow(
  message: Message,
  wrap: (row: () => JSX.Element) => JSX.Element = (row) => row(),
) {
  return render(() => (
    <Router>
      <Route
        path="/*"
        component={() => (
          <I18nProvider initialLocale="en">
            <ApiProvider>
              {wrap(() => (
                <MessageRow
                  message={message}
                  grouped={false}
                  currentUserId="viewer"
                  onEdit={noop}
                  onDelete={noop}
                  onReaction={noop}
                  onRemoveReaction={noop}
                  renderContent={renderContent}
                />
              ))}
            </ApiProvider>
          </I18nProvider>
        )}
      />
    </Router>
  ))
}

afterEach(() => {
  cleanup()
  resolvePageFile.mockReset()
})

describe("MessageRow: file links in the text", () => {
  it("draws a relay link of this server as the file's chip and keeps its label", async () => {
    resolvePageFile.mockResolvedValue({
      id: FILE,
      filename: "quote.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
    })
    const link = `${window.location.origin}/api/file-relay-dl/${TOKEN}`
    renderRow(agentMessage(`Here is the quote: [quote.pdf](${link})`))
    await waitFor(() => expect(screen.getByTestId("attachment-strip")).toBeTruthy())
    expect(resolvePageFile.mock.calls[0]?.[1]).toBe(FILE)
    expect(screen.getByText("Here is the quote: quote.pdf")).toBeTruthy()
    expect(document.body.innerHTML).not.toContain("file-relay-dl")
  })

  it("still shows a chip under the label when the reader may not read the file", async () => {
    resolvePageFile.mockResolvedValue(null)
    renderRow(agentMessage(`[secret.pdf](kernel:file:${FILE})`))
    await waitFor(() => expect(screen.getByTestId("attachment-strip")).toBeTruthy())
    expect(screen.getAllByText("secret.pdf").length).toBeGreaterThan(0)
  })

  it("leaves a relay link of another host as an ordinary link", () => {
    const foreign = `https://elsewhere.example.test/api/file-relay-dl/${TOKEN}`
    renderRow(agentMessage(`[x](${foreign})`))
    expect(screen.queryByTestId("attachment-strip")).toBeNull()
    expect(resolvePageFile).not.toHaveBeenCalled()
  })

  it("never suspends the page around it while it reads the files its text names", async () => {
    // The tab's Suspense boundary takes the whole conversation, composer and caret included,
    // out of the page while anything under it is pending: a row must not be one of them.
    let release: (v: unknown) => void = () => {}
    resolvePageFile.mockReturnValue(new Promise((r) => (release = r)))
    const fallback = vi.fn(() => <span data-testid="suspended" />)
    const wrap = (row: () => JSX.Element) => <Suspense fallback={fallback()}>{row()}</Suspense>
    renderRow(agentMessage(`Plain words, no file.`), wrap)
    renderRow(agentMessage(`[secret.pdf](kernel:file:${FILE})`), wrap)
    expect(screen.queryByTestId("suspended")).toBeNull()
    await Promise.resolve()
    expect(screen.queryByTestId("suspended")).toBeNull()
    expect(screen.getByText("Plain words, no file.")).toBeTruthy()
    release({ id: FILE, filename: "secret.pdf", mimeType: "application/pdf", sizeBytes: 1 })
    await waitFor(() => expect(screen.getByTestId("attachment-strip")).toBeTruthy())
    expect(screen.queryByTestId("suspended")).toBeNull()
  })
})
