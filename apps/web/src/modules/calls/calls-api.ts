// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls content and settings routes as the web calls them (api
// modules/calls/routes.ts). Content reads are for call members only (D16,
// D38): a 403 means the reader was not in the call, a 404 that there is none.

import type { ApiClient } from "~/lib/api-client"
import type {
  CallFollowupResult,
  CallSettingsView,
  CallSummaryView,
  CallTranscriptView,
} from "./types"

type CallsApi = Pick<ApiClient, "get" | "post" | "patch">

const quiet = { suppressGlobalError: true } as const

export function fetchCallSummary(api: CallsApi, callId: string): Promise<CallSummaryView> {
  return api.get<CallSummaryView>(`/calls/${callId}/summary`, quiet)
}

/** D38: the transcript's lines, `{lines: [{speaker, at, text, guest}]}`. */
export function fetchCallTranscript(api: CallsApi, callId: string): Promise<CallTranscriptView> {
  return api.get<CallTranscriptView>(`/calls/${callId}/transcript`, quiet)
}

/** D25, D39: a task follow-up needs the project it goes in (422 without one). */
export function applyCallFollowup(
  api: CallsApi,
  callId: string,
  n: number,
  projectId?: string,
): Promise<CallFollowupResult> {
  return api.post<CallFollowupResult>(
    `/calls/${callId}/followups/${n}/apply`,
    projectId ? { projectId } : {},
    quiet,
  )
}

export function shareCallSummary(api: CallsApi, callId: string): Promise<{ messageId: string }> {
  return api.post<{ messageId: string }>(`/calls/${callId}/summary/share`, {}, quiet)
}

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
}

type GuestsApi = Pick<ApiClient, "get" | "post" | "delete">

export function listCallGuests(api: GuestsApi, callId: string): Promise<CallGuestLink[]> {
  return api.get<CallGuestLink[]>(`/calls/${callId}/guests`, quiet)
}

export function inviteCallGuest(
  api: GuestsApi,
  callId: string,
  query: string,
): Promise<{ id: string; deduped: boolean; mailed: boolean; name: string; email: string }> {
  return api.post(`/calls/${callId}/guests`, { query }, quiet)
}

export function withdrawCallGuest(
  api: GuestsApi,
  callId: string,
  linkId: string,
): Promise<{ withdrawn: boolean }> {
  return api.delete(`/calls/${callId}/guests/${linkId}`, undefined, quiet)
}
