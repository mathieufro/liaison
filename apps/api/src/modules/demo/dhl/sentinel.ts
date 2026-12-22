// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The constants that make a demo org's DHL Express connection inert.
//
// A demo org gets one DHL Express connection beside its Boxtal one, so the
// shipping app quotes both sellers and a walk can buy, track and import a DHL
// shipment. Its key and secret are the literal sentinel below, never a
// credential, and its account number is the placeholder the DHL docs use. On
// the demo instance a demo org's traffic to the DHL host is answered
// in-process by the demo responder only when it carries this sentinel; any
// other key is refused, never put on the wire, so no DHL label is ever bought
// and no courier ever booked.

/** The connection's name and identifier, as the shipping app resolves it. */
export const DEMO_DHL_CONNECTION = "dhl_express"
export const DEMO_DHL_IDENTIFIER = "demo-dhl-express"

/** The stand-in for the key and the secret. Not a credential, and recognisably not one. */
export const DEMO_DHL_SENTINEL_KEY = "liaison-demo-fixture-not-a-dhl-key"

/** A placeholder account number (nine digits, as in the DHL docs). */
export const DEMO_DHL_ACCOUNT_NUMBER = "123456789"

/**
 * Waybill numbers whose tracking the demo answers with checkpoints, so a walk can
 * import one by its number and see it move (or stop). Any other number is booked
 * and not yet handed to a courier. Ten digits starting with 0: never a real one.
 */
export const DEMO_DHL_AWBS = {
  /** Picked up, at the hub, out for delivery. */
  inTransit: "0000000101",
  /** Picked up, then damaged in transit: an exception a claim can be opened on. */
  exception: "0000000102",
  /** Delivered. */
  delivered: "0000000103",
} as const

const DHL_HOSTS: ReadonlySet<string> = new Set(["express.api.dhl.com"])

/** Is this the DHL Express API host? One set lookup on the hot path. */
export function isDhlHost(hostname: string): boolean {
  return DHL_HOSTS.has(hostname.toLowerCase())
}
