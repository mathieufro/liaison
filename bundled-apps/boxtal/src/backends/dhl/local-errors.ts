// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL refusals Liaison decides itself, before or after a call, with nothing bought: a field DHL
// would refuse, too many parcels for one answer, or a rates answer with no account price.
// Classified by `errors.ts` (validation, release).

export type DhlFieldErrorCode = "dhl_field_invalid" | "dhl_too_many_pieces"

/** A field breaks a DHL limit (named by party and field); nothing was sent. */
export class DhlFieldError extends Error {
  readonly code: DhlFieldErrorCode
  readonly field: string
  constructor(field: string, message: string, code: DhlFieldErrorCode = "dhl_field_invalid") {
    super(message)
    this.name = "DhlFieldError"
    this.code = code
    this.field = field
  }
}

/** DHL answered the rates call but priced no product for the shipper account. */
export class DhlNoAccountPriceError extends Error {
  readonly products: string[]
  constructor(products: string[]) {
    super(
      `DHL Express: DHL returned no account price for ${products.length > 0 ? products.join(", ") : "this route"}`,
    )
    this.name = "DhlNoAccountPriceError"
    this.products = products
  }
}

/** Too little of the create's time budget is left to send another create: nothing more was sent
 *  (the first attempt was refused, so nothing was bought either). */
export class DhlCreateBudgetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DhlCreateBudgetError"
  }
}
