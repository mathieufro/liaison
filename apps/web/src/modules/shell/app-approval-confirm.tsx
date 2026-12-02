// SPDX-License-Identifier: FSL-1.1-ALv2
// The host's own confirmation before an app's screen decides an approval
// (`decideApproval`, framework/host-app-calls.ts). An app's Approve button only
// asks: the person decides here, in a dialog the app cannot draw, style or click.
// Mounted once in the Shell (`<AppApprovalConfirmHost/>`), like the connect dialog.
//
// The dialog cannot be swapped under the person's finger: while one is open a new
// request is refused ("busy"), a tap counts only for the content the dialog was
// drawn with (its fingerprint), and Confirm does nothing for the first half second.

import { type Component, createSignal, For, onCleanup, Show } from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { Button } from "~/ui/Button"
import { Dialog } from "~/ui/Dialog"

export interface AppApprovalConfirmRequest {
  app: string
  decision: "approve" | "deny"
  title: string
  lines: string[]
}

/** What the dialog shows (capped) and the fingerprint a tap is bound to. */
export interface AppApprovalConfirmShown extends AppApprovalConfirmRequest {
  fingerprint: string
}

interface Pending extends AppApprovalConfirmShown {
  shownAt: number
  resolve: (confirmed: boolean) => void
}

/** Confirm does nothing for this long after the dialog appears. */
export const APPROVAL_CONFIRM_ARM_MS = 500

/** The web's caps; the native hosts use the same or tighter. */
const MAX_TITLE = 200
const MAX_LINES = 12
const MAX_LINE = 300

/** Thrown to the asking frame while another confirmation is open. */
export class AppApprovalConfirmBusyError extends Error {
  constructor() {
    super("decideApproval: busy")
  }
}

const [pending, setPending] = createSignal<Pending | null>(null)
let sequence = 0

function fingerprintOf(request: AppApprovalConfirmRequest, nonce: number): string {
  return JSON.stringify([nonce, request.app, request.decision, request.title, request.lines])
}

/** The open request, or null. */
export function appApprovalConfirmRequest(): AppApprovalConfirmShown | null {
  const current = pending()
  if (!current) return null
  const { resolve: _resolve, shownAt: _shownAt, ...shown } = current
  return shown
}

/**
 * The person tapped Confirm (`true`) or Cancel on the dialog drawn for `fingerprint`.
 * A tap for other content, or a confirm in the first half second, does nothing;
 * a cancel without a fingerprint (the dialog closed) always cancels.
 */
export function settleAppApprovalConfirm(
  confirmed: boolean,
  fingerprint?: string,
  now: number = Date.now(),
): void {
  const current = pending()
  if (!current) return
  if (fingerprint !== undefined && fingerprint !== current.fingerprint) return
  if (confirmed) {
    if (fingerprint === undefined) return
    if (now - current.shownAt < APPROVAL_CONFIRM_ARM_MS) return
  }
  setPending(null)
  current.resolve(confirmed)
}

/**
 * Ask the person to confirm an app's approval decision. Resolves false when
 * cancelled; rejects with `AppApprovalConfirmBusyError` while another one is open
 * (the open dialog never changes under the person's finger).
 */
export function confirmAppApproval(
  request: AppApprovalConfirmRequest,
  now: number = Date.now(),
): Promise<boolean> {
  if (pending()) return Promise.reject(new AppApprovalConfirmBusyError())
  const shown: AppApprovalConfirmRequest = {
    app: request.app,
    decision: request.decision,
    title: request.title.slice(0, MAX_TITLE),
    lines: request.lines.slice(0, MAX_LINES).map((line) => line.slice(0, MAX_LINE)),
  }
  sequence += 1
  return new Promise((resolve) => {
    setPending({ ...shown, fingerprint: fingerprintOf(shown, sequence), shownAt: now, resolve })
  })
}

export const AppApprovalConfirmHost: Component = () => {
  const i18n = useI18n()
  onCleanup(() => settleAppApprovalConfirm(false))
  return (
    <Dialog
      open={pending() !== null}
      onOpenChange={(open) => !open && settleAppApprovalConfirm(false)}
    >
      <Dialog.Content>
        <Show when={pending()} keyed>
          {(request) => {
            // Confirm comes alive half a second after this dialog appeared.
            const [armed, setArmed] = createSignal(false)
            const timer = setTimeout(
              () => setArmed(true),
              Math.max(0, request.shownAt + APPROVAL_CONFIRM_ARM_MS - Date.now()),
            )
            onCleanup(() => clearTimeout(timer))
            return (
              <div
                data-testid="app-approval-confirm"
                data-app={request.app}
                data-fingerprint={request.fingerprint}
              >
                <Dialog.Title>
                  {request.decision === "approve"
                    ? i18n.t("app-frame.approvalConfirm.approveTitle")
                    : i18n.t("app-frame.approvalConfirm.denyTitle")}
                </Dialog.Title>
                <p class="mt-2 text-xs text-text-tertiary">
                  {i18n.t("app-frame.approvalConfirm.askedBy", { app: request.app })}
                </p>
                <p
                  class="mt-3 text-sm font-medium text-text"
                  data-testid="app-approval-confirm-title"
                >
                  {request.title}
                </p>
                <Show when={request.lines.length > 0}>
                  <ul class="mt-2 space-y-1 text-sm text-text-secondary">
                    <For each={request.lines}>{(line) => <li>{line}</li>}</For>
                  </ul>
                </Show>
                <div class="mt-5 flex justify-end gap-2">
                  <Button
                    variant="ghost"
                    data-testid="app-approval-confirm-cancel"
                    onClick={() => settleAppApprovalConfirm(false, request.fingerprint)}
                  >
                    {i18n.t("app-frame.approvalConfirm.cancel")}
                  </Button>
                  <Button
                    variant={request.decision === "approve" ? "primary" : "danger"}
                    data-testid="app-approval-confirm-ok"
                    disabled={!armed()}
                    onClick={() => settleAppApprovalConfirm(true, request.fingerprint)}
                  >
                    {request.decision === "approve"
                      ? i18n.t("app-frame.approvalConfirm.approve")
                      : i18n.t("app-frame.approvalConfirm.deny")}
                  </Button>
                </div>
              </div>
            )
          }}
        </Show>
      </Dialog.Content>
    </Dialog>
  )
}
