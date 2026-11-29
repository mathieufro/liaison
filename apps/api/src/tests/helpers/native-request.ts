// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A request as the native iOS and Android apps send it, for route tests that
// check a contract route's REAL answer (lib/native-contract.ts validates it in
// tests): the native marker, the client's platform and version, a request id,
// a bearer, and NO browser signal (no Origin, no Sec-Fetch-*, no cookie), so
// the server answers the native shape (refresh token in the body, never a
// cookie) and its native-only rules (426 below the minimum) apply.
//
// Use it instead of a bare `app.request` wherever a test is about what the
// apps read. The server side of native mode is T1.1's; until it lands these
// headers are simply ignored, which keeps every answer the web shape.

/** The marker the server reads to choose native mode (never in CORS allowHeaders). */
export const NATIVE_MARKER_HEADER = "X-Liaison-Native"
export const NATIVE_CLIENT_HEADER = "X-Liaison-Client"

/** A native client identity: `<platform>/<semver>`. */
export type NativeClient = `${"ios" | "android"}/${string}`

export interface NativeRequestInit extends Omit<RequestInit, "headers"> {
  /** The access token, sent as `Authorization: Bearer`. */
  token?: string
  /** Default `ios/2.0.0`. */
  client?: NativeClient
  /** JSON-serialised into the body (with its content type) when set. */
  json?: unknown
  headers?: Record<string, string>
}

const BROWSER_SIGNALS = ["origin", "cookie", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"]

/** The headers of a native request, checked to carry no browser signal. */
export function nativeHeaders(init: NativeRequestInit = {}): Record<string, string> {
  const headers: Record<string, string> = {
    [NATIVE_MARKER_HEADER]: "1",
    [NATIVE_CLIENT_HEADER]: init.client ?? "ios/2.0.0",
    "X-Request-Id": `native-test-${crypto.randomUUID()}`,
    ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
    ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}),
    ...init.headers,
  }
  const signal = Object.keys(headers).find((h) => BROWSER_SIGNALS.includes(h.toLowerCase()))
  if (signal) throw new Error(`nativeHeaders: a native request carries no ${signal} header`)
  return headers
}

/** The request half of `app.request(path, init)` for a native client. */
export function nativeRequestInit(init: NativeRequestInit = {}): RequestInit {
  const { token: _t, client: _c, json, headers: _h, ...rest } = init
  return {
    ...rest,
    headers: nativeHeaders(init),
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  }
}

/** `app.request` as a native app: `nativeRequest(app, "/api/threads", { token })`. */
export function nativeRequest(
  app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> },
  path: string,
  init: NativeRequestInit = {},
): Promise<Response> {
  return Promise.resolve(app.request(path, nativeRequestInit(init)))
}
