// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHAT AN AGENT TURN FROM THE PHONE APPS SAYS ABOUT PLANS AND CREDITS.
//
// The iOS and Android apps carry no purchase surface for Liaison's own service
// (App Store 3.1.1): no plan, seat or credit top-up, no billing page, no link
// to one. The server knows a turn comes from them by native token mode
// (lib/response.ts isNativeMode: a credential delivery decision, never a
// client header), and for such a turn:
//   - the turn's context says plans and credits are managed by a workspace
//     admin on the web, so the agent never points the person to buying,
//     upgrading or a billing page;
//   - a refused turn (credits spent, renewal unpaid) and a turn stopped by the
//     credits running out say so with "Your workspace admin can manage this on
//     the web", with no link and no price.
// A web or desktop turn keeps its own wording (the web draws the Billing link).

/** The native string the apps show for the same case (native.kernel.capManagedOnWeb). */
export const MANAGED_ON_WEB = "Your workspace admin can manage this on the web."

/** The context line for a turn from the phone apps; null for any other turn. */
export function nativeAppPurchaseLine(nativeApp: boolean): string | null {
  if (!nativeApp) return null
  return "The person is on the Liaison phone app, which has no purchase or billing screen. For a question about the plan, seats, credits or payment, tell them their workspace admin can manage this on the web; never point them to buying, upgrading, topping up or a billing page, and give no price or link for it."
}

/** The system line of a turn refused before it ran (credits spent, renewal unpaid, ...). */
export function refusalContent(
  reason: string | undefined,
  billingRefusal: boolean,
  nativeApp: boolean,
): string {
  const base = reason ?? "Out of agent usage"
  if (!nativeApp || !billingRefusal) return base
  return `${base.replace(/[.\s]+$/, "")}. ${MANAGED_ON_WEB}`
}

/** The note added under a reply the credits stopped mid-way. */
export function creditsDepletedNote(nativeApp: boolean): string {
  return nativeApp
    ? `Credits ran out mid-conversation. ${MANAGED_ON_WEB}`
    : "Credits depleted mid-conversation. Purchase more credits to continue."
}
