// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Why a ring stopped on this phone, in CallKit's words (`CXCallEndedReason`),
/// kept platform free so the machine is tested on the Mac.
public enum RingEndReason: String, Equatable {
    /// Answered on another device of this person.
    case answeredElsewhere
    /// Declined on another device of this person.
    case declinedElsewhere
    /// The caller hung up (or the call ended) before anyone answered.
    case remoteEnded
    /// Nobody answered in time.
    case unanswered
    /// The ring could not be read (gone, refused).
    case failed
}

/// What the phone does next for a ringing call.
public enum RingStep: Equatable {
    case keepRinging
    case end(RingEndReason)
}

/// THE RING ON ONE PHONE (D18). The server holds the truth (`kernel.call_rings`:
/// ringing | answered | declined | cancelled | expired); this phone learns it by
/// polling `GET /api/calls/:id/ring` every 2 s while ringing, and sooner when the
/// page's socket saw a `call_ring_cancel` frame. Nothing here is a VoIP push:
/// Apple requires a reported call for each, so cancels never travel that way.
///
/// The machine is the only place that decides when a ring ends on this phone,
/// and it ends it once: a poll answer that arrives after the person answered or
/// declined here, or after the ring already ended, changes nothing.
public final class RingMachine {
    public enum State: Equatable {
        case ringing
        /// Answered on this phone: the poll stops, the call goes on.
        case answeredHere
        /// Declined on this phone.
        case declinedHere
        case ended(RingEndReason)
    }

    public let callId: String
    public let expiresAt: Date
    public private(set) var state: State = .ringing
    /// Seconds between polls (D18).
    public static let pollInterval: TimeInterval = 2
    /// A ring the server never ended still stops this long after its deadline.
    public static let expiryGrace: TimeInterval = 3

    public init(callId: String, expiresAt: Date) {
        self.callId = callId
        self.expiresAt = expiresAt
    }

    public var isRinging: Bool { state == .ringing }

    /// The person answered on this phone. False when the ring is already over
    /// (the answer then fails: the call was answered elsewhere or cancelled).
    @discardableResult
    public func answerHere() -> Bool {
        guard state == .ringing else { return false }
        state = .answeredHere
        return true
    }

    @discardableResult
    public func declineHere() -> Bool {
        guard state == .ringing else { return false }
        state = .declinedHere
        return true
    }

    /// One poll answer: the HTTP status and, on 200, `data.state` and `data.callStatus`.
    /// Returns `.end` exactly once, the first time the ring is over.
    public func apply(status: Int, ringState: String?, callStatus: String?) -> RingStep {
        guard state == .ringing else { return .keepRinging }
        let step = Self.decide(status: status, ringState: ringState, callStatus: callStatus)
        if case let .end(reason) = step { state = .ended(reason) }
        return step
    }

    /// The local clock's say: past the deadline (plus grace) the ring stops
    /// even when no poll got through (no network, the server unreachable).
    public func tick(now: Date) -> RingStep {
        guard state == .ringing, now.timeIntervalSince(expiresAt) > Self.expiryGrace else { return .keepRinging }
        state = .ended(.unanswered)
        return .end(.unanswered)
    }

    /// The server's answer to `GET /api/calls/:id/ring`, as a step.
    public static func decide(status: Int, ringState: String?, callStatus: String?) -> RingStep {
        switch status {
        case 200:
            switch ringState {
            case "answered": return .end(.answeredElsewhere)
            case "declined": return .end(.declinedElsewhere)
            case "cancelled": return .end(.remoteEnded)
            case "expired": return .end(.unanswered)
            case "ringing":
                // A call that ended while the ring row still says ringing
                // (the caller left): the ring is over.
                if let callStatus, ["ended", "missed", "declined", "failed"].contains(callStatus) {
                    return .end(.remoteEnded)
                }
                return .keepRinging
            default: return .keepRinging
            }
        // Not rung for this call, or the call is gone / not ours to read.
        case 403, 404: return .end(.failed)
        // 401 (bearer refused after a refresh), 5xx, network: keep ringing; the
        // deadline still ends it.
        default: return .keepRinging
        }
    }
}
