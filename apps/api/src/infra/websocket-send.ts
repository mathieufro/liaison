// SPDX-License-Identifier: FSL-1.1-ALv2
import { wsServerFrameIssues } from "@liaison/shared"

/**
 * THE SOCKET'S SEND PATH. Every frame this server sends a client goes through
 * here. Under NODE_ENV=test it is checked against the frame contract
 * (@liaison/shared realtime/ws-frames.ts) first, the way `success()` checks an
 * HTTP answer: a frame the native apps could not read (an unknown `type`, an
 * `agent_stream` frame without its `seq`) throws `WsFrameContractViolation`
 * instead of reaching the socket. Production never runs the check (decided
 * once, at load).
 */
const CHECK_WS_CONTRACT = process.env.NODE_ENV === "test"

/** A frame the server was about to send broke the realtime frame contract. */
export class WsFrameContractViolation extends Error {
  constructor(readonly issues: string[]) {
    super(`realtime frame contract: ${issues.join("; ")}`)
    this.name = "WsFrameContractViolation"
  }
}

export function sendWsFrame(ws: { send(data: string): void }, msg: string): void {
  if (CHECK_WS_CONTRACT) {
    const issues = wsServerFrameIssues(msg)
    if (issues.length > 0) throw new WsFrameContractViolation(issues)
  }
  ws.send(msg)
}

/** A send's catch logs a dead socket and moves on; a contract violation is a bug and propagates. */
export function rethrowWsContractViolation(err: unknown): void {
  if (err instanceof WsFrameContractViolation) throw err
}
