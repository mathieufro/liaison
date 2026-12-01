// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "Invite a guest" in the call panel (D22, S15): a name or an email; the
// server mints a join link for that person and mails it (a name must match
// one contact with an address). The guests of the call are listed with where
// each stands, and each can be withdrawn: their link dies and they are taken
// out of the room within seconds (S26).

import { UserPlus } from "lucide-solid"
import { type Component, createResource, createSignal, For, Show } from "solid-js"
import type { ApiClient } from "~/lib/api-client"
import { ApiError } from "~/lib/api-error"
import { useI18n } from "~/modules/i18n/i18n-context"
import { useOptionalApi } from "~/modules/shell/ApiContext"
import { FloatingPanel } from "~/ui/FloatingPanel"
import { type CallGuestLink, inviteCallGuest, listCallGuests, withdrawCallGuest } from "./calls-api"

/** Shown where the member session's API client is (the shell); nothing without it. */
export const GuestInvite: Component<{ callId: string }> = (props) => {
  const api = useOptionalApi()
  return <Show when={api}>{(a) => <GuestInviteWith api={a()} callId={props.callId} />}</Show>
}

const GuestInviteWith: Component<{ api: ApiClient; callId: string }> = (props) => {
  const i18n = useI18n()
  const api = props.api
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [note, setNote] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  // D66: off by default, and off again after each invite.
  const [emailAfterCall, setEmailAfterCall] = createSignal(false)
  const [guests, { refetch }] = createResource(
    () => (open() ? props.callId : null),
    (id) => listCallGuests(api, id).catch((): CallGuestLink[] => []),
  )

  const invite = async () => {
    const q = query().trim()
    if (!q || busy()) return
    setBusy(true)
    setNote(null)
    try {
      const made = await inviteCallGuest(api, props.callId, q, emailAfterCall())
      setNote(
        i18n.t(made.deduped ? "calls.guest.inviteAlready" : "calls.guest.inviteSent", {
          email: made.email,
        }),
      )
      setQuery("")
      setEmailAfterCall(false)
      void refetch()
    } catch (err) {
      setNote(err instanceof ApiError ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const withdraw = async (id: string) => {
    try {
      await withdrawCallGuest(api, props.callId, id)
    } catch (err) {
      setNote(err instanceof ApiError ? err.message : String(err))
    }
    void refetch()
  }

  return (
    <FloatingPanel open={open()} onOpenChange={setOpen}>
      <FloatingPanel.Trigger
        data-testid="call-guest-invite-trigger"
        class="flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-text-secondary transition-colors hover:bg-surface-hover"
      >
        <UserPlus size={13} />
        {i18n.t("calls.guest.invite")}
      </FloatingPanel.Trigger>
      <FloatingPanel.Content class="w-72 p-2">
        <div data-testid="call-guest-invite" class="flex flex-col gap-1.5">
          <form
            class="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              void invite()
            }}
          >
            <input
              type="text"
              data-testid="call-guest-invite-input"
              placeholder={i18n.t("calls.guest.invitePlaceholder")}
              aria-label={i18n.t("calls.guest.invitePlaceholder")}
              class="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1.5 text-[12px] text-text outline-none"
              value={query()}
              maxLength={320}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <button
              type="submit"
              data-testid="call-guest-invite-send"
              disabled={busy() || query().trim() === ""}
              class="rounded-md bg-accent px-2 py-1 text-[12px] text-accent-foreground disabled:opacity-50"
            >
              {i18n.t("calls.guest.inviteSend")}
            </button>
          </form>
          <label
            data-testid="call-guest-email-after-call"
            class="flex items-start gap-1.5 px-1 text-[11.5px] text-text-secondary"
          >
            <input
              type="checkbox"
              data-testid="call-guest-email-after-call-input"
              class="mt-0.5"
              checked={emailAfterCall()}
              onChange={(e) => setEmailAfterCall(e.currentTarget.checked)}
            />
            <span>{i18n.t("calls.guest.emailAfterCall")}</span>
          </label>
          <Show when={note()}>
            <p data-testid="call-guest-invite-note" class="px-1 text-[11.5px] text-text-secondary">
              {note()}
            </p>
          </Show>
          <Show when={(guests() ?? []).length > 0}>
            <p class="px-1 pt-1 text-[11.5px] font-medium text-text-secondary">
              {i18n.t("calls.guest.guestsTitle")}
            </p>
            <For each={guests()}>
              {(g) => (
                <div
                  data-testid={`call-guest-row-${g.id}`}
                  class="flex items-center gap-2 rounded-md px-1 py-1 text-[12px]"
                >
                  <span class="min-w-0 flex-1 truncate text-text" title={g.email}>
                    {g.name}
                  </span>
                  <span class="shrink-0 text-text-tertiary">
                    {i18n.t(`calls.guest.state.${g.state}`)}
                  </span>
                  <Show when={g.state !== "withdrawn"}>
                    <button
                      type="button"
                      data-testid={`call-guest-withdraw-${g.id}`}
                      class="shrink-0 rounded px-1.5 py-0.5 text-[11.5px] text-danger hover:bg-surface-hover"
                      onClick={() => void withdraw(g.id)}
                    >
                      {i18n.t("calls.guest.withdraw")}
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </Show>
        </div>
      </FloatingPanel.Content>
    </FloatingPanel>
  )
}
