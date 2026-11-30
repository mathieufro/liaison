// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE DESKTOP RING (calls, S19, spec C6). Beside the page's own ring toast,
// the server sends every desktop app of the person rung a `notify_action`
// frame (api calls/frames.ts). The page hands it to the shell, which raises a
// system notification with Answer and Decline buttons (src-tauri
// desktop_notifications.rs); a button press comes back through
// `onNotificationAction` and calls the store's answer or decline, as the toast
// does. The ring's stop (`call_ring_cancel`: answered elsewhere, declined, hung
// up, expired) takes the notification down. In a browser, or under a shell
// without these methods, nothing here does anything: the toast is the ring.

import { getDesktopBridge } from "~/lib/desktop-shell-contract"
import { tNow } from "~/modules/i18n/i18n-context"

/** The server's frame (api infra/websocket.ts `NotifyActionFrame`). */
export interface NotifyActionFrame {
  type: "notify_action"
  notifyId: string
  title: string
  body: string
  route: string
  actions: Array<{ id: "answer" | "decline" }>
  callId: string
}

/** What a press does: the store's answer and decline (installed by the shell). */
export interface DesktopRingActions {
  answer: (callId: string, threadId: string | null, callerName: string) => Promise<void> | void
  decline: (callId: string) => Promise<void> | void
}

/** The rings raised here and not stopped yet: the thread and caller of each. */
const raised = new Map<string, { threadId: string | null; callerName: string }>()

function threadOf(route: string): string | null {
  const match = /^\/?threads?\/([^/?#]+)/.exec(route)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

/** Raise the frame's ring through the shell. True when the shell showed it. Never throws. */
export async function handleNotifyActionFrame(msg: unknown): Promise<boolean> {
  const frame = msg as Partial<NotifyActionFrame> | null
  if (frame?.type !== "notify_action") return false
  if (typeof frame.callId !== "string" || frame.callId.length === 0) return false
  if (typeof frame.title !== "string") return false
  const shell = getDesktopBridge()
  if (typeof shell?.raiseCallNotification !== "function") return false
  const route = typeof frame.route === "string" && frame.route.length > 0 ? frame.route : undefined
  raised.set(frame.callId, {
    threadId: route ? threadOf(route) : null,
    callerName: frame.title,
  })
  try {
    return await shell.raiseCallNotification({
      title: tNow("calls.ui.incomingFrom", { name: frame.title }),
      body: tNow("calls.ui.desktopRingBody"),
      callId: frame.callId,
      ...(route ? { route } : {}),
      answerLabel: tNow("calls.ui.answer"),
      declineLabel: tNow("calls.ui.decline"),
    })
  } catch {
    return false
  }
}

/** The ring stopped: take its notification down. Never throws. */
export function withdrawDesktopRing(callId: string): void {
  if (!raised.delete(callId)) return
  const shell = getDesktopBridge()
  if (typeof shell?.withdrawCallNotification !== "function") return
  void shell.withdrawCallNotification(callId).catch(() => undefined)
}

/** Listen for ring buttons (Shell, once). Returns the unsubscribe. */
export function installDesktopRingActions(actions: DesktopRingActions): () => void {
  const shell = getDesktopBridge()
  if (typeof shell?.onNotificationAction !== "function") return () => {}
  return shell.onNotificationAction(({ callId, action }) => {
    const ring = raised.get(callId)
    raised.delete(callId)
    if (action === "answer") {
      void Promise.resolve(
        actions.answer(callId, ring?.threadId ?? null, ring?.callerName ?? ""),
      ).catch(() => undefined)
    } else {
      void Promise.resolve(actions.decline(callId)).catch(() => undefined)
    }
  })
}

/** Test access to the module's private state. Production code never calls it. */
export const DesktopRingTestAccess = {
  reset(): void {
    raised.clear()
  },
}
