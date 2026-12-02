// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Where a client who just signed (or decided) finds everything else the org shares with them:
// its client space, named with what is in it. Shown only when the server gave the link, which
// it does only for an open client of the org who proved their address.

import type { Component } from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { vetClientSpaceUrl } from "./frames"

export const ClientSpaceLink: Component<{ url: string; org: string }> = (props) => {
  const i18n = useI18n()
  // Vetted again at the sink: whoever renders this link, a script URL never reaches the href.
  const url = () => vetClientSpaceUrl(props.url) ?? undefined
  return (
    <div
      data-testid="client-space"
      class="flex flex-col gap-1 rounded-md border border-border px-3 py-3 text-[13.5px]"
    >
      <p class="text-text">{i18n.t("client-action.page.space.body", { org: props.org })}</p>
      <a
        data-testid="client-space-link"
        href={url()}
        class="font-medium text-accent underline underline-offset-2"
      >
        {i18n.t("client-action.page.space.open", { org: props.org })}
      </a>
    </div>
  )
}
