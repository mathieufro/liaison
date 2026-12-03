// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Watched — the posts/videos/threads the poller is actively following. Each row
// shows its title (never its platform id) and a cadence pill (Hot/Warm/Cool/Decayed) derived from
// status + cadence; a decayed watch shows a Resume action that flips it back to active.

import { app } from "@liaison/host"
import { type Component, For, Show } from "solid-js"
import { platformLabel } from "./Findings"
import { Badge, type BadgeTone, Button, EmptyState, PageHeader, stripExternalFence } from "./kit"

export interface WatchedRow {
  id: string
  platform: "facebook" | "instagram" | "youtube"
  external_id: string
  object_type?: "youtube_video" | "instagram_media" | "facebook_post" | string | null
  title?: string | null
  permalink?: string | null
  reason?: "auto_hot" | "auto_own" | "manual" | string | null
  status: "active" | "decayed" | "stopped"
  cadence_seconds: number
  priority?: number | null
}

/** What kind of thing a watch follows, in words ("video", "post"). */
export function objectTypeLabel(objectType: WatchedRow["object_type"]): string {
  return objectType === "youtube_video" ? "video" : "post"
}

/** Why it is watched, in words; an unknown reason says nothing rather than its key. */
export function watchReasonLabel(reason: WatchedRow["reason"]): string | null {
  switch (reason) {
    case "manual":
      return "added by hand"
    case "auto_hot":
      return "busy thread"
    case "auto_own":
      return "your own post"
    default:
      return null
  }
}

/** The row's name: the post's title, else "YouTube video" / "Instagram post", never its id. */
export function watchedTitle(r: Pick<WatchedRow, "title" | "platform" | "object_type">): string {
  const title = stripExternalFence(r.title).trim()
  if (title) return title
  const kind = objectTypeLabel(r.object_type)
  return `${platformLabel(r.platform)} ${kind}`
}

/** The cadence pill's words ("Hot", "Decayed"): the label, read as a word, not a key. */
export function cadenceText(label: ReturnType<typeof cadenceLabel>): string {
  return label.charAt(0) + label.slice(1).toLowerCase()
}

// ── Pure helper (unit-tested) ────────────────────────────────────────────────
/** Map a watch's status + cadence to a human cadence pill. */
export function cadenceLabel(
  status: WatchedRow["status"],
  cadenceSeconds: number,
): "HOT" | "WARM" | "COOL" | "DECAYED" | "STOPPED" {
  if (status === "decayed") return "DECAYED"
  if (status === "stopped") return "STOPPED"
  if (cadenceSeconds <= 300) return "HOT"
  if (cadenceSeconds <= 3600) return "WARM"
  return "COOL"
}

function cadenceTone(label: ReturnType<typeof cadenceLabel>): BadgeTone {
  switch (label) {
    case "HOT":
      return "error"
    case "WARM":
      return "warning"
    case "COOL":
      return "accent"
    case "DECAYED":
      return "muted"
    default:
      return "neutral"
  }
}

async function loadWatched(): Promise<WatchedRow[]> {
  try {
    const res = await app.invokeTool<{ watched?: WatchedRow[] }>("watched_list", {})
    return res?.watched ?? []
  } catch {
    return []
  }
}

export const Watched: Component = () => {
  const [rows, { refetch }] = app.createResource(loadWatched)
  const resume = async (r: WatchedRow) => {
    try {
      await app.invokeTool("watch_object", { platform: r.platform, external_id: r.external_id })
    } finally {
      void refetch()
    }
  }
  return (
    <div class="flex h-full min-h-0 flex-col">
      <PageHeader title="Watched" subtitle="Posts and videos the poller is following" />
      <div class="min-h-0 flex-1 overflow-y-auto" data-testid="social-watched-list">
        <Show
          when={(rows() ?? []).length > 0}
          fallback={
            <EmptyState title="Nothing watched yet">
              Active threads are promoted automatically.
            </EmptyState>
          }
        >
          <For each={rows() ?? []}>
            {(r) => {
              const label = cadenceLabel(r.status, r.cadence_seconds)
              return (
                <div
                  data-testid={`social-watched-row-${r.id}`}
                  class="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-2"
                >
                  <span class="flex min-w-0 flex-col">
                    <Show
                      when={r.permalink}
                      fallback={
                        <span
                          data-testid={`social-watched-title-${r.id}`}
                          class="truncate text-[12.5px] text-text"
                        >
                          {watchedTitle(r)}
                        </span>
                      }
                    >
                      {(href) => (
                        <a
                          data-testid={`social-watched-title-${r.id}`}
                          href={href()}
                          target="_blank"
                          rel="noreferrer"
                          class="truncate text-[12.5px] text-text hover:underline"
                        >
                          {watchedTitle(r)}
                        </a>
                      )}
                    </Show>
                    <span
                      data-testid={`social-watched-meta-${r.id}`}
                      class="truncate text-[11px] text-text-tertiary"
                    >
                      {[
                        `${platformLabel(r.platform)} ${objectTypeLabel(r.object_type)}`,
                        watchReasonLabel(r.reason),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span class="flex shrink-0 items-center gap-2">
                    <Badge tone={cadenceTone(label)} testid={`social-watched-cadence-${r.id}`}>
                      {cadenceText(label)}
                    </Badge>
                    <Show when={r.status === "decayed"}>
                      <Button
                        variant="secondary"
                        testid={`social-watched-resume-${r.id}`}
                        onClick={() => void resume(r)}
                      >
                        Resume
                      </Button>
                    </Show>
                  </span>
                </div>
              )
            }}
          </For>
        </Show>
      </div>
    </div>
  )
}
