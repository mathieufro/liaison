// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Knowledge store — synced-doc live update path (T-7).
 *
 * Verifies:
 *   - WS-driven document update populates documentsById and pulses the doc.
 *   - H-6: incoming externalRev matching local rev short-circuits the refetch.
 *   - M-4: a second event within 3s resets the pulse timer (does not stack).
 */
import { describe, expect, it, vi } from "vitest"
import {
  getPulseUpdated,
  handleKnowledgeDocumentUpdate,
  knowledgePageSaved,
  knowledgeSocketConnected,
  knowledgeStore,
  noteKnowledgePageOpen,
  pulseDocumentUpdated,
  resetKnowledgeStore,
  setKnowledgeStoreDocument,
} from "./knowledge-store"

describe("knowledge-store synced-doc live update (T-7)", () => {
  it("refetches the document and updates the store on a synced-doc update event", async () => {
    resetKnowledgeStore()
    setKnowledgeStoreDocument({
      id: "d1",
      title: "old",
      body: "old body",
      externalRev: "rev-1",
    })
    const fetchDoc = vi.fn(async (_id: string) => ({
      id: "d1",
      title: "new",
      body: "new body",
      externalRev: "rev-2",
    }))
    await handleKnowledgeDocumentUpdate(
      { entityId: "d1", externalRev: "rev-2", lastSyncAt: "2026-05-24T00:01:00Z" },
      fetchDoc,
    )
    expect(fetchDoc).toHaveBeenCalledTimes(1)
    expect(knowledgeStore.documentsById["d1"]?.body).toBe("new body")
    expect(getPulseUpdated("d1")).toBe(true)
  })

  it("H-6: short-circuits when incoming externalRev matches local — no refetch", async () => {
    resetKnowledgeStore()
    setKnowledgeStoreDocument({
      id: "d1",
      title: "x",
      body: "x",
      externalRev: "rev-1",
    })
    const fetchDoc = vi.fn(async (_id: string) => null)
    await handleKnowledgeDocumentUpdate({ entityId: "d1", externalRev: "rev-1" }, fetchDoc)
    expect(fetchDoc).not.toHaveBeenCalled()
  })

  it("ignores events without an entity id", async () => {
    resetKnowledgeStore()
    const fetchDoc = vi.fn(async () => null)
    await handleKnowledgeDocumentUpdate({}, fetchDoc)
    expect(fetchDoc).not.toHaveBeenCalled()
  })

  it("pulse clears after 3s", async () => {
    vi.useFakeTimers()
    try {
      resetKnowledgeStore()
      pulseDocumentUpdated("d1")
      expect(getPulseUpdated("d1")).toBe(true)
      vi.advanceTimersByTime(2999)
      expect(getPulseUpdated("d1")).toBe(true)
      vi.advanceTimersByTime(2)
      expect(getPulseUpdated("d1")).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("M-4: second pulse within 3s resets the timer rather than stacking", async () => {
    vi.useFakeTimers()
    try {
      resetKnowledgeStore()
      pulseDocumentUpdated("d1")
      vi.advanceTimersByTime(2000)
      pulseDocumentUpdated("d1") // reset
      vi.advanceTimersByTime(2000)
      // Originally would have cleared at 3000ms; with reset it pulses until 4000ms from second call.
      expect(getPulseUpdated("d1")).toBe(true)
      vi.advanceTimersByTime(1001)
      expect(getPulseUpdated("d1")).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("knowledge-store: the socket's first connect", () => {
  it("reads each open page again, and no page that was closed", async () => {
    resetKnowledgeStore()
    const get = vi.fn(async (path: string) => ({
      id: path.split("/").pop(),
      title: "Onboarding",
      body: "Typing on. Still typing.",
      revision: 3,
    }))
    const api = { get } as unknown as Parameters<typeof noteKnowledgePageOpen>[1]
    const closeA = noteKnowledgePageOpen("a", api)
    const closeB = noteKnowledgePageOpen("b", api)
    closeB()
    await knowledgeSocketConnected()
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0]?.[0]).toBe("/knowledge/documents/a")
    expect(knowledgeStore.documentsById["a"]?.body).toBe("Typing on. Still typing.")
    expect(knowledgeStore.documentsById["b"]).toBeUndefined()
    closeA()
  })

  it("keeps a page open in two views until both close", async () => {
    resetKnowledgeStore()
    const get = vi.fn(async () => ({ id: "c", title: "t", body: "b", revision: 1 }))
    const api = { get } as unknown as Parameters<typeof noteKnowledgePageOpen>[1]
    const one = noteKnowledgePageOpen("c", api)
    const two = noteKnowledgePageOpen("c", api)
    one()
    await knowledgeSocketConnected()
    expect(get).toHaveBeenCalledTimes(1)
    two()
    await knowledgeSocketConnected()
    expect(get).toHaveBeenCalledTimes(1)
  })

  it("an autosave frame reads again only an open page older than that save", async () => {
    resetKnowledgeStore()
    let revision = 2
    const get = vi.fn(async (path: string) => ({
      id: path.split("/").pop(),
      title: "Onboarding",
      body: `rev ${revision}`,
      revision,
    }))
    const api = { get } as unknown as Parameters<typeof noteKnowledgePageOpen>[1]
    // Not open here: nothing is read.
    await knowledgePageSaved({ id: "p", revision: 2 })
    expect(get).not.toHaveBeenCalled()
    const close = noteKnowledgePageOpen("p", api)
    await knowledgePageSaved({ id: "p", revision: 2 })
    expect(knowledgeStore.documentsById["p"]?.body).toBe("rev 2")
    // The same save again (its update event came too): the page already holds it.
    await knowledgePageSaved({ id: "p", revision: 2 })
    expect(get).toHaveBeenCalledTimes(1)
    revision = 3
    await knowledgePageSaved({ id: "p", revision: 3 })
    expect(knowledgeStore.documentsById["p"]?.body).toBe("rev 3")
    close()
  })
})
