// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call guest's own routes (/api/public/calls/:id/{join,leave,chunks}): the
// room-bound session cookie the link page received after the emailed code is
// the only credential, so every request goes with `credentials: "include"`
// and no Authorization header. Nothing here can reach a member route.

import { ApiError } from "~/lib/api-error"
import { apiBase } from "~/lib/env"

export interface GuestGrant {
  call: { id: string; status: string; transcription: boolean; transcriptionOffAt: string | null }
  token: string
  url: string
  identity: string
  name: string
  serverNowMs: number
}

const guestUrl = (callId: string, route: "join" | "leave" | "chunks") =>
  `${apiBase()}/public/calls/${encodeURIComponent(callId)}/${route}`

async function failure(res: Response): Promise<ApiError> {
  let code: string | undefined
  let message = res.statusText || "Request failed"
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } }
    code = body.error?.code
    message = body.error?.message ?? message
  } catch {
    // An answer with no JSON body: the status says enough.
  }
  return new ApiError(message, res.status, code)
}

async function post(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { method: "POST", credentials: "include", cache: "no-store", ...init })
  } catch {
    throw new ApiError("Network error", 0)
  }
}

export async function guestJoin(callId: string): Promise<GuestGrant> {
  const res = await post(guestUrl(callId, "join"), {})
  if (!res.ok) throw await failure(res)
  return ((await res.json()) as { data: GuestGrant }).data
}

export async function guestLeave(callId: string, finalSeq: number): Promise<void> {
  const res = await post(guestUrl(callId, "leave"), {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(finalSeq >= 0 ? { finalSeq } : {}),
  })
  if (!res.ok) throw await failure(res)
}

/** The closing beacon at page close: the cookie goes with it (same origin). */
export function guestLeaveBeacon(callId: string, finalSeq: number): void {
  try {
    navigator.sendBeacon?.(
      guestUrl(callId, "leave"),
      new Blob([JSON.stringify(finalSeq >= 0 ? { finalSeq } : {})], { type: "text/plain" }),
    )
  } catch {
    // The media server's own leave event closes the guest's window anyway.
  }
}

/**
 * The call recorder's API for a guest: it posts `/calls/:id/chunks` as for a
 * member; here that goes to the guest route with the cookie, and a refusal is
 * an ApiError the recorder reads as it reads a member's.
 */
export function guestChunkApi(callId: string) {
  return {
    post: async (
      _path: string,
      body: unknown,
      init: { headers?: Record<string, string> } = {},
    ): Promise<unknown> => {
      const res = await post(guestUrl(callId, "chunks"), {
        headers: init.headers,
        body: body as BodyInit,
      })
      if (!res.ok) throw await failure(res)
      return null
    },
  }
}
