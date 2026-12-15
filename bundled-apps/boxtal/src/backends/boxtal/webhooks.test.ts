// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Boxtal backend's webhook lifecycle: register posts the two subscriptions with today's
// callback URLs (`/webhooks/{org}/boxtal/{endpoint}`, no /api prefix) and the kernel secret key;
// the upstream health probe runs only for backends that push tracking.
import { afterEach, describe, expect, it } from "bun:test"
import { probeWebhookUpstream } from "../../probe-webhook-upstream"
import { fakeBackend, makeCtx } from "../create-test-kit"
import { resetBackendsForTest, setBackendsForTest } from "../index"
import type { CarrierWebhooks, HostFetch } from "../types"
import { boxtalBackend } from "./index"

afterEach(() => resetBackendsForTest())

interface Call {
  url: string
  method: string
  body?: string
}

function subscriptionFetch(): { fetch: HostFetch; calls: Call[] } {
  const calls: Call[] = []
  const fetch: HostFetch = async (url, o) => {
    calls.push({ url, method: o?.method ?? "GET", body: o?.body })
    const content = url.includes("/subscription") ? { id: `sub-${calls.length}` } : {}
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({ status: 200, timestamp: "t", content }),
    }
  }
  return { fetch, calls }
}

describe("Boxtal webhooks.register", () => {
  it("register posts the two subscriptions with today's callback URLs /webhooks/{org}/boxtal/{endpoint}", async () => {
    const { fetch, calls } = subscriptionFetch()
    const { ctx, db } = makeCtx({ fetch })
    await boxtalBackend.webhooks.register(ctx, {
      orgId: "org-7",
      baseUrl: "https://kernel.example/",
    })
    const posts = calls.filter(
      (c) => c.method === "POST" && c.url.endsWith("/shipping/v3.1/subscription"),
    )
    const tracking = "https://kernel.example/webhooks/org-7/boxtal/tracking-changed"
    const documents = "https://kernel.example/webhooks/org-7/boxtal/document-created"
    expect(
      posts.map((p) => {
        const body: { eventType: string; callbackUrl: string } = JSON.parse(p.body ?? "{}")
        return [body.eventType, body.callbackUrl]
      }),
    ).toEqual([
      ["TRACKING_CHANGED", tracking],
      ["DOCUMENT_CREATED", documents],
    ])
    expect(db.__all("subscription").map((r) => r.callback_url)).toEqual([tracking, documents])
    expect(db.__all("app_config").find((r) => r.key === "webhook_status")?.value).toBe("active")
  })

  it("without a public base URL it degrades and posts nothing", async () => {
    const { fetch, calls } = subscriptionFetch()
    const { ctx, db } = makeCtx({ fetch })
    await boxtalBackend.webhooks.register(ctx, { orgId: "org-7", baseUrl: undefined })
    expect(calls.filter((c) => c.url.includes("/subscription"))).toEqual([])
    expect(db.__all("app_config").find((r) => r.key === "webhook_status")?.value).toBe("degraded")
  })
})

describe("upstream health probe", () => {
  function healthSpy(seen: string[], name: string, at: string): CarrierWebhooks {
    return {
      ...boxtalBackend.webhooks,
      health: async () => {
        seen.push(name)
        return { upstreamActivityAt: at }
      },
    }
  }

  it("health is skipped for a backend without pushTracking", async () => {
    const seen: string[] = []
    const pushing = fakeBackend("boxtal", [], [], {
      capabilities: { ...boxtalBackend.capabilities, pushTracking: true },
      webhooks: healthSpy(seen, "boxtal", "2026-12-01T00:00:00.000Z"),
    })
    const quiet = fakeBackend("dhl_express", [], [], {
      webhooks: healthSpy(seen, "dhl_express", "2026-12-14T00:00:00.000Z"),
    })
    setBackendsForTest([pushing, quiet])
    const { ctx } = makeCtx()
    expect(await probeWebhookUpstream(ctx)).toEqual({
      upstreamActivityAt: "2026-12-01T00:00:00.000Z",
    })
    expect(seen).toEqual(["boxtal"])
  })

  it("no pushing backend reports no live sender", async () => {
    const seen: string[] = []
    setBackendsForTest([
      fakeBackend("dhl_express", [], [], {
        webhooks: healthSpy(seen, "dhl_express", "2026-12-14T00:00:00.000Z"),
      }),
    ])
    const { ctx } = makeCtx()
    expect(await probeWebhookUpstream(ctx)).toEqual({ upstreamActivityAt: null })
    expect(seen).toEqual([])
  })
})
