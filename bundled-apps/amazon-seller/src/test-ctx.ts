// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A fake `ctx` for the app's unit tests: an SP-API answering from a route table
// keyed by path (the query is recorded, not matched), the connection's readable
// settings, the limiter's pauses, and every ctx.fetch call with its auth.

import type { FetchAnswer, SpApiAuth } from "./client"
import type { AmazonCtx } from "./connection"

export interface FakeCall {
  url: string
  path: string
  query: Record<string, string>
  headers: Record<string, string>
  auth?: SpApiAuth
}

export type Route = FetchAnswer | ((call: FakeCall) => FetchAnswer)

export function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): FetchAnswer {
  return {
    status,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  }
}

export const SETTINGS = {
  values: {
    region: "eu",
    marketplaceIds: "A13V1IB3VIYZZH, A1PA6795UKMFR9",
    environment: "sandbox",
    sellerId: "A2SELLERTEST",
  },
  missing: [] as string[],
}

export interface FakeOptions {
  routes?: Record<string, Route>
  settings?: { values: Record<string, string>; missing: string[] } | "throws"
}

export function fakeCtx(opts: FakeOptions = {}) {
  const calls: FakeCall[] = []
  const pauses: number[] = []
  const routes = opts.routes ?? {}
  const settings = opts.settings ?? SETTINGS
  const ctx = {
    calls,
    pauses,
    async fetch(
      url: string,
      init?: { headers?: Record<string, string>; auth?: SpApiAuth },
    ): Promise<FetchAnswer> {
      const u = new URL(url)
      const call: FakeCall = {
        url,
        path: u.pathname,
        query: Object.fromEntries(u.searchParams),
        headers: init?.headers ?? {},
        ...(init?.auth ? { auth: init.auth } : {}),
      }
      calls.push(call)
      const route = routes[u.pathname]
      if (!route)
        return json({ errors: [{ code: "NotFound", message: `no route ${u.pathname}` }] }, 404)
      return typeof route === "function" ? route(call) : route
    },
    connections: {
      async getSettings(name: string) {
        if (name !== "amazon") throw new Error(`unknown connection ${name}`)
        if (settings === "throws") throw new Error("No connected account")
        return JSON.stringify(settings)
      },
    },
    limiter: {
      async pause(connection: string, ms: number) {
        if (connection !== "amazon") throw new Error(`pause of ${connection}`)
        pauses.push(ms)
        return ms
      },
    },
  }
  const asCtx: AmazonCtx = ctx
  return { ...ctx, ctx: asCtx }
}
