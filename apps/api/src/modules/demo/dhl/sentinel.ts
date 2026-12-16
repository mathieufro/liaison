// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The host the shipping app's DHL Express backend calls (its manifest's
// `connections.dhl_express.allowedDomains`). On the demo instance a demo org's
// traffic to it is answered in-process by the demo responder or refused, never
// put on the wire, so no DHL label is ever bought and no courier ever booked.

const DHL_HOSTS: ReadonlySet<string> = new Set(["express.api.dhl.com"])

/** Is this the DHL Express API host? One set lookup on the hot path. */
export function isDhlHost(hostname: string): boolean {
  return DHL_HOSTS.has(hostname.toLowerCase())
}
