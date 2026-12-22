// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL value-added services decided by the org's settings: DDP per destination (S19, D5: incoterm
// DDP, VAS `DD`, duties and taxes billed to the account) and insurance (S20, D6: VAS `II` with
// the declared value). Paperless Trade (`WY`) is added by `plt.ts`. A `ddp_unavailable` refusal
// is returned to the caller, never retried as DAP.

import type { CarrierLogger, CreateRequest } from "../types"
import type { DhlInsurance } from "./settings"

export type DhlVas = { serviceCode: string; value?: number; currency?: string }

export interface DhlTerms {
  incoterm: "DAP" | "DDP"
  vas: DhlVas[]
  /** Bill duties and taxes to the account (DDP). */
  dutiesAccount: boolean
}

/** The terms of one create: DDP when the destination is a DDP market, cover per the rules. */
export function termsOf(
  req: Pick<CreateRequest, "to" | "insured" | "customs">,
  declared: { value: number; currency: string },
  opts: { ddpMarkets?: readonly string[]; insurance?: DhlInsurance; logger?: CarrierLogger },
): DhlTerms {
  const destination = req.to.location.countryIsoCode.trim().toUpperCase()
  // Duties exist only on a declarable lane: never DDP at home or inside the EU (B3 L2).
  const ddp = req.customs.attach && (opts.ddpMarkets ?? []).includes(destination)
  const vas: DhlVas[] = ddp ? [{ serviceCode: "DD" }] : []
  if (insured(req.insured ?? null, declared, opts.insurance, opts.logger)) {
    vas.push({ serviceCode: "II", value: declared.value, currency: declared.currency })
  }
  return { incoterm: ddp ? "DDP" : "DAP", vas, dutiesAccount: ddp }
}

function insured(
  override: boolean | null,
  declared: { value: number; currency: string },
  setting: DhlInsurance | undefined,
  logger?: CarrierLogger,
): boolean {
  if (override !== null) return override
  if (!setting || setting.mode !== "above_threshold") return false
  if (setting.currency !== declared.currency.toUpperCase()) {
    logger?.info?.("dhl insurance skipped: threshold in another currency", {
      threshold_currency: setting.currency,
      declared_currency: declared.currency,
    })
    return false
  }
  return declared.value >= setting.threshold
}
