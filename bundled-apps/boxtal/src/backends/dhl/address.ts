// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A neutral party in DHL's shape (`customerDetails.*Details`, MyDHL 3.3.1): the postal address
// with its street split into lines of at most 45 characters on word bounds, and the contact.
// `companyName` is required by DHL: a private customer without a company gets their own full
// name there (A14), never a placeholder printed on the label.

import type { CarrierAddress } from "../types"

export const DHL_ADDRESS_LINE_MAX = 45

export interface DhlPostalAddress {
  postalCode: string
  cityName: string
  countryCode: string
  provinceCode?: string
  addressLine1: string
  addressLine2?: string
  addressLine3?: string
}

export interface DhlContact {
  phone: string
  email?: string
  companyName: string
  fullName: string
}

export interface DhlParty {
  postalAddress: DhlPostalAddress
  contactInformation: DhlContact
  typeCode: "business" | "private"
}

function clean(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim()
}

/** Split text into lines of at most `max` characters on word bounds (a longer word stays whole). */
export function splitLines(text: string, max = DHL_ADDRESS_LINE_MAX): string[] {
  const lines: string[] = []
  let current = ""
  for (const word of clean(text).split(" ")) {
    if (word === "") continue
    if (current === "") current = word
    else if (current.length + 1 + word.length <= max) current = `${current} ${word}`
    else {
      lines.push(current)
      current = word
    }
  }
  if (current !== "") lines.push(current)
  return lines
}

/** Every address line of a party (street with its number, then the additional information). */
export function addressLinesOf(addr: CarrierAddress): string[] {
  const loc = addr.location
  const street = clean([loc.number, loc.street].filter((p) => clean(p) !== "").join(" "))
  return [...splitLines(street), ...splitLines(addr.additionalInformation ?? "")]
}

export function fullNameOf(addr: CarrierAddress): string {
  return clean(`${addr.contact.firstName} ${addr.contact.lastName}`)
}

export function companyNameOf(addr: CarrierAddress): string {
  return clean(addr.contact.company) || fullNameOf(addr)
}

/** The party in DHL's shape; the limits are the preflight's (it refuses before this is sent). */
export function dhlParty(addr: CarrierAddress): DhlParty {
  const loc = addr.location
  const lines = addressLinesOf(addr)
  const email = clean(addr.contact.email)
  const state = clean(loc.state)
  return {
    postalAddress: {
      postalCode: clean(loc.postalCode),
      cityName: clean(loc.city),
      countryCode: clean(loc.countryIsoCode).toUpperCase(),
      ...(state ? { provinceCode: state } : {}),
      addressLine1: lines[0] ?? "",
      ...(lines[1] ? { addressLine2: lines[1] } : {}),
      ...(lines[2] ? { addressLine3: lines[2] } : {}),
    },
    contactInformation: {
      phone: clean(addr.contact.phone),
      ...(email ? { email } : {}),
      companyName: companyNameOf(addr),
      fullName: fullNameOf(addr),
    },
    typeCode: addr.type === "BUSINESS" ? "business" : "private",
  }
}
