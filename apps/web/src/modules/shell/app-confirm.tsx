// SPDX-License-Identifier: FSL-1.1-ALv2
// The host's own yes/no question for an app's screen (`app.confirm`, host API
// 1.6). A sandboxed frame has no `window.confirm` (no `allow-modals`), and a
// dialog drawn by the host reads the same in a browser, the desktop shell and
// the native apps. The app chooses the words; the host draws the dialog, names
// the app that asks and answers true only when the person confirms.
// Mounted once in the Shell (`<AppConfirmHost/>`), like the approval confirm.

import { type Component, createSignal, onCleanup, Show } from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { Button } from "~/ui/Button"
import { Dialog } from "~/ui/Dialog"

export interface AppConfirmRequest {
  app: string
  message: string
  /** The confirm button reads as a destructive action (a delete). */
  destructive?: boolean
  /** The confirm button's own words ("Delete"); the host's "Confirm" when absent. */
  confirmLabel?: string
}

interface Pending extends AppConfirmRequest {
  resolve: (confirmed: boolean) => void
}

const [pending, setPending] = createSignal<Pending | null>(null)

/** The open question, or null. */
export function appConfirmRequest(): AppConfirmRequest | null {
  return pending()
}

/** Close the dialog and answer its caller. No-op when none is open. */
export function settleAppConfirm(confirmed: boolean): void {
  const current = pending()
  if (!current) return
  setPending(null)
  current.resolve(confirmed)
}

/** Ask the person an app's question. Resolves false when they cancel or dismiss it. */
export function confirmForApp(request: AppConfirmRequest): Promise<boolean> {
  // A newer question replaces one still open: the older caller gets false.
  settleAppConfirm(false)
  const label = request.confirmLabel?.trim()
  return new Promise((resolve) => {
    setPending({
      app: request.app,
      message: request.message.slice(0, 1_000),
      ...(request.destructive === true ? { destructive: true } : {}),
      ...(label ? { confirmLabel: label.slice(0, 40) } : {}),
      resolve,
    })
  })
}

export const AppConfirmHost: Component = () => {
  const i18n = useI18n()
  onCleanup(() => settleAppConfirm(false))
  return (
    <Dialog open={pending() !== null} onOpenChange={(open) => !open && settleAppConfirm(false)}>
      <Dialog.Content>
        <Show when={pending()} keyed>
          {(request) => (
            <div data-testid="app-confirm" data-app={request.app}>
              <Dialog.Title>{i18n.t("app-frame.confirm.title")}</Dialog.Title>
              <p
                class="mt-3 whitespace-pre-line text-sm text-text"
                data-testid="app-confirm-message"
              >
                {request.message}
              </p>
              <p class="mt-3 text-xs text-text-tertiary">
                {i18n.t("app-frame.confirm.askedBy", { app: request.app })}
              </p>
              <div class="mt-5 flex justify-end gap-2">
                <Button
                  variant="ghost"
                  data-testid="app-confirm-cancel"
                  onClick={() => settleAppConfirm(false)}
                >
                  {i18n.t("app-frame.confirm.cancel")}
                </Button>
                <Button
                  variant={request.destructive ? "danger" : "primary"}
                  data-testid="app-confirm-ok"
                  onClick={() => settleAppConfirm(true)}
                >
                  {request.confirmLabel ?? i18n.t("app-frame.confirm.ok")}
                </Button>
              </div>
            </div>
          )}
        </Show>
      </Dialog.Content>
    </Dialog>
  )
}
