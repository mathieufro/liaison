// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE SERVER'S CLOCK, SEEN FROM HERE (R1-C9, A28). Chunks carry their capture
// time on the server's clock so lines of different speakers sort right even
// when a laptop's clock is seconds off. Start and join answer `serverNowMs`;
// the answer left the server about half a round trip before it arrived, so
// offset = serverNowMs + RTT/2 - local time at receipt. Measured worst error
// 0.9 ms over +7 s / -3 s skews (P0 T0.6).

export interface ClockReading {
  /** Local Date.now() just before the request went out. */
  sentAt: number
  /** Local Date.now() when the answer arrived. */
  receivedAt: number
  serverNowMs: number
}

/** Milliseconds to add to this device's clock to read the server's. */
export function clockOffset(reading: ClockReading): number {
  const rtt = Math.max(0, reading.receivedAt - reading.sentAt)
  return reading.serverNowMs + rtt / 2 - reading.receivedAt
}
