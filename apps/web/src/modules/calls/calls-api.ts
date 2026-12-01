// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls settings and guest routes as the web calls them (api
// modules/calls/routes.ts). A call's transcript and summary are Knowledge
// documents, opened from the call card in the Knowledge viewer.

import type { ApiClient } from "~/lib/api-client"
import type { CallSettingsView } from "./types"

type CallsApi = Pick<ApiClient, "get" | "patch">

const quiet = { suppressGlobalError: true } as const

export function fetchCallSettings(api: CallsApi): Promise<CallSettingsView> {
  return api.get<CallSettingsView>("/settings/calls", quiet)
}

export function patchCallSettings(
  api: CallsApi,
  patch: { enabled?: boolean; transcriptionDefault?: boolean },
): Promise<CallSettingsView> {
  return api.patch<CallSettingsView>("/settings/calls", patch, quiet)
}

/** A guest link of a call and where it stands (api calls/guest.ts). */
export interface CallGuestLink {
  id: string
  name: string
  email: string
  state: "invited" | "admitted" | "in_call" | "left" | "withdrawn"
  /** The guest will be emailed the summary and transcript after the call (D66). */
  emailAfterCall: boolean
}

type GuestsApi = Pick<ApiClient, "get" | "post" | "delete">

export function listCallGuests(api: GuestsApi, callId: string): Promise<CallGuestLink[]> {
  return api.get<CallGuestLink[]>(`/calls/${callId}/guests`, quiet)
}

export function inviteCallGuest(
  api: GuestsApi,
  callId: string,
  query: string,
  emailAfterCall = false,
): Promise<{
  id: string
  deduped: boolean
  mailed: boolean
  name: string
  email: string
  emailAfterCall: boolean
}> {
  return api.post(`/calls/${callId}/guests`, { query, emailAfterCall }, quiet)
}

/** The guests who will be emailed the summary and transcript: asked for, not withdrawn. */
export function guestsEmailedAfterCall(guests: readonly CallGuestLink[]): string[] {
  if (!Array.isArray(guests)) return []
  return guests.filter((g) => g.emailAfterCall && g.state !== "withdrawn").map((g) => g.name)
}

export function withdrawCallGuest(
  api: GuestsApi,
  callId: string,
  linkId: string,
): Promise<{ withdrawn: boolean }> {
  return api.delete(`/calls/${callId}/guests/${linkId}`, undefined, quiet)
}
