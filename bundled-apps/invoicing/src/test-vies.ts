// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The tests' VIES: it confirms every VAT number (the test world's business buyers are
// registered), so a test that is not about VIES issues the reverse charge on its buyer's number.
// Any other host answers as if offline, as a ctx with no egress did. A test about VIES passes
// its own `fetch`.
import type { ReadsFetch } from "./reads"

export const viesConfirms: ReadsFetch = async (url) => {
  if (!url.startsWith("https://ec.europa.eu/taxation_customs/vies/"))
    throw new Error("no network in tests")
  return {
    status: 200,
    headers: {},
    body: JSON.stringify({ isValid: true, userError: "VALID", name: "---", address: "---" }),
  }
}
