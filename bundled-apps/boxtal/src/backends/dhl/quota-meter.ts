// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express daily API quota, as the DHL client sees it: asked before every request, told
// when DHL answers 429. The implementation over the app's rows comes with quota accounting.

/** `rates` for POST /rates (kept to 60 percent of the quota), `other` for everything else. */
export type DhlCallKind = "rates" | "other"

export type QuotaDecision = { allowed: true } | { allowed: false; message: string }

export interface QuotaMeter {
  /** Count one call of `kind`, or refuse it. A throw (the row could not be read) means unknown. */
  before(kind: DhlCallKind): Promise<QuotaDecision>
  /** DHL answered 429: refuse every call until the quota resets. */
  exhausted(): Promise<void>
}
