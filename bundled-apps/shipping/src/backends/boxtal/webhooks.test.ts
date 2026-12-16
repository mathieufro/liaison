// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Boxtal backend's webhook lifecycle: register posts the two subscriptions with today's
// callback URLs (`/webhooks/{org}/boxtal/{endpoint}`, no /api prefix) and the kernel secret key;
// the upstream health probe runs only for backends that push tracking.
import { afterEach, describe, expect, it } from "bun:test"
import { webhooksRepair } from "../../connection"
import { probeWebhookUpstream } from "../../probe-webhook-upstream"
import { fakeBackend, makeCtx } from "../create-test-kit"
import { BackendsTestAccess } from "../index"
import type { CarrierWebhooks, HostFetch } from "../types"
import { boxtalBackend } from "./index"

afterEach(() => BackendsTestAccess.reset())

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

describe("webhooks_repair (connection.ts)", () => {
  it("re-secrets each stored subscription in place and marks the webhooks active", async () => {
    const { fetch, calls } = subscriptionFetch()
    const { ctx, db } = makeCtx({ fetch })
    const base = "https://kernel.example/webhooks/org-7/boxtal"
    db.__seed("subscription", [
      {
        id: "r1",
        event_type: "TRACKING_CHANGED",
        subscription_id: "sub-t",
        callback_url: `${base}/tracking-changed`,
      },
      {
        id: "r2",
        event_type: "DOCUMENT_CREATED",
        subscription_id: "sub-d",
        callback_url: `${base}/document-created`,
      },
    ])
    const out = await webhooksRepair(ctx)
    expect(out).toEqual({
      repaired: [
        { event_type: "TRACKING_CHANGED", subscription_id: "sub-t" },
        { event_type: "DOCUMENT_CREATED", subscription_id: "sub-d" },
      ],
      failed: [],
      webhook_status: "active",
    })
    // Only the two secret updates: nothing deleted, nothing re-created.
    const subscriptionCalls = calls.filter((c) => c.url.includes("/subscription"))
    expect(subscriptionCalls.map((c) => [c.method, c.url.split("/subscription")[1]])).toEqual([
      ["PUT", "/sub-t/webhook-secret"],
      ["PUT", "/sub-d/webhook-secret"],
    ])
    expect(db.__all("app_config").find((r) => r.key === "webhook_status")?.value).toBe("active")
  })

  it("no stored subscription: nothing sent, the repair says to reconnect", async () => {
    const { fetch, calls } = subscriptionFetch()
    const { ctx } = makeCtx({ fetch })
    const out = await webhooksRepair(ctx)
    expect(out.webhook_status).toBe("degraded")
    expect(out.failed.map((f) => f.reason)).toEqual([
      "no stored subscription; reconnect the app",
      "no stored subscription; reconnect the app",
    ])
    expect(calls.filter((c) => c.url.includes("/subscription"))).toEqual([])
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
    BackendsTestAccess.set([pushing, quiet])
    const { ctx } = makeCtx()
    expect(await probeWebhookUpstream(ctx)).toEqual({
      upstreamActivityAt: "2026-12-01T00:00:00.000Z",
    })
    expect(seen).toEqual(["boxtal"])
  })

  it("no pushing backend reports no live sender", async () => {
    const seen: string[] = []
    BackendsTestAccess.set([
      fakeBackend("dhl_express", [], [], {
        webhooks: healthSpy(seen, "dhl_express", "2026-12-14T00:00:00.000Z"),
      }),
    ])
    const { ctx } = makeCtx()
    expect(await probeWebhookUpstream(ctx)).toEqual({ upstreamActivityAt: null })
    expect(seen).toEqual([])
  })
})
