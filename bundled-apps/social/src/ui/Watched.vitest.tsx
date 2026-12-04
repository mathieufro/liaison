// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Watched list names what it follows in words (P8-F29): the post's title, else
// "YouTube video", its platform and why it is watched, never the platform's object id or a
// raw enum ("youtube", "auto_hot", "WARM").
import { cleanup, render, screen } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"

let rows: Array<Record<string, unknown>> = []

vi.mock("@liaison/host", () => ({
  app: {
    invokeTool: (name: string) =>
      name === "watched_list"
        ? Promise.resolve({ watched: rows })
        : Promise.reject(new Error(`no ${name}`)),
    createResource: (fetcher: () => unknown) => createResource(fetcher),
    trackOpenRecord: () => {},
  },
  fetch: () => Promise.resolve([]),
  navigate: () => {},
}))

afterEach(() => cleanup())

describe("Watched rows", () => {
  it("shows the title, the platform and the reason in words, never the object id", async () => {
    rows = [
      {
        id: "w1",
        platform: "youtube",
        object_type: "youtube_video",
        external_id: "yt-object-123",
        title: "The full walkthrough",
        permalink: "https://www.youtube.com/watch?v=abc",
        reason: "auto_hot",
        status: "active",
        cadence_seconds: 3600,
      },
      {
        id: "w2",
        platform: "instagram",
        object_type: "instagram_media",
        external_id: "17890000000000001",
        title: null,
        reason: "manual",
        status: "decayed",
        cadence_seconds: 86400,
      },
    ]
    const { Watched } = await import("./Watched")
    render(() => <Watched />)
    const title = await screen.findByTestId("social-watched-title-w1")
    expect(title.textContent).toBe("The full walkthrough")
    expect(title.getAttribute("href")).toBe("https://www.youtube.com/watch?v=abc")
    expect(screen.getByTestId("social-watched-meta-w1").textContent).toBe(
      "YouTube video · busy thread",
    )
    expect(screen.getByTestId("social-watched-cadence-w1").textContent).toBe("Warm")
    expect(screen.getByTestId("social-watched-title-w2").textContent).toBe("Instagram post")
    expect(screen.getByTestId("social-watched-meta-w2").textContent).toBe(
      "Instagram post · added by hand",
    )
    expect(screen.getByTestId("social-watched-cadence-w2").textContent).toBe("Decayed")
    const text = screen.getByTestId("social-watched-list").textContent ?? ""
    expect(text).not.toContain("yt-object-123")
    expect(text).not.toContain("17890000000000001")
  })
})
