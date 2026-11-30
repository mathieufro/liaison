// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THIS BROWSER'S CALL DEVICE ID: part of the LiveKit identity
// `<userId>:<deviceId>` (D19), so two devices of one person never kick each
// other, and sent with every chunk (x-call-device, D32). Stable per browser:
// kept in localStorage, shared by its tabs. Where storage is refused, one id
// lives for the page. Matches the server's DEVICE_ID_PATTERN.

const KEY = "liaison.calls.deviceId"
const PATTERN = /^[A-Za-z0-9_-]{1,64}$/

let pageId: string | null = null

function fresh(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return uuid
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

export function callDeviceId(
  storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage(),
): string {
  try {
    const kept = storage?.getItem(KEY)
    if (kept && PATTERN.test(kept)) return kept
  } catch {
    // Storage refused: the page's own id below.
  }
  pageId ??= fresh()
  try {
    storage?.setItem(KEY, pageId)
  } catch {
    // Not kept: this page still answers the same id every time.
  }
  return pageId
}

function safeStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}
