// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// A call as the host shows it.
public struct CallSnapshot: Sendable, Equatable, Identifiable {
    public enum Phase: String, Sendable { case ringing, connecting, connected, ended }
    public var id: String { callId }
    public let callId: String
    public let threadId: String
    public let server: String
    public let title: String
    public let incoming: Bool
    public var phase: Phase
    public var micEnabled: Bool
    public var cameraEnabled: Bool
    public var speaker: Bool
    /// The call is transcribed (the grant's flag, false once someone switches it off).
    public var transcription: Bool
    /// "recording", "idle" or why recording stopped: "transcription_off",
    /// "other_device" (this person's newer device transcribes) or "removed".
    public var recorder: String
    /// Words for the person when the call failed.
    public var error: String?
    public var connectedAt: Date?
    /// The media connection is recovering (LiveKit reconnecting until reconnected).
    public var reconnecting: Bool = false
    /// The people in the room, this device first, then join order (empty until connected).
    public var participants: [CallParticipant] = []

    public init(callId: String, threadId: String, server: String, title: String, incoming: Bool, phase: Phase,
                micEnabled: Bool, cameraEnabled: Bool, speaker: Bool, transcription: Bool, recorder: String,
                error: String? = nil, connectedAt: Date? = nil, reconnecting: Bool = false,
                participants: [CallParticipant] = []) {
        self.callId = callId
        self.threadId = threadId
        self.server = server
        self.title = title
        self.incoming = incoming
        self.phase = phase
        self.micEnabled = micEnabled
        self.cameraEnabled = cameraEnabled
        self.speaker = speaker
        self.transcription = transcription
        self.recorder = recorder
        self.error = error
        self.connectedAt = connectedAt
        self.reconnecting = reconnecting
        self.participants = participants
    }

    /// This device presents its screen (its own tile publishes a screen track).
    public var presenting: Bool { participants.first(where: \.isLocal)?.sharing ?? false }

    /// Ringing is not live; joining (connecting) and connected are.
    public var isLive: Bool { phase == .connecting || phase == .connected }

    /// Recording stopped for good on this device (the recorder must not start again).
    public var transcriptStopped: Bool {
        recorder == TranscriptionStopReason.transcriptionOff.rawValue
            || recorder == TranscriptionStopReason.otherDevice.rawValue
    }

    /// The host's (or the room metadata's) stop. False when it does not apply: not a
    /// live call, or `.otherDevice` on a call that is not transcribed.
    @discardableResult
    public mutating func applyTranscriptionStop(_ reason: TranscriptionStopReason) -> Bool {
        guard isLive, !(reason == .otherDevice && !transcription) else { return false }
        if reason == .transcriptionOff { transcription = false }
        recorder = reason.rawValue
        return true
    }

    /// The server's STOP answer to a chunk (`ChunkOutcome.stop(reason:)`): the same states.
    public mutating func applyServerStop(reason: String) {
        recorder = reason
        if reason == TranscriptionStopReason.transcriptionOff.rawValue { transcription = false }
    }
}

/// Why this device stops recording before the call ends.
public enum TranscriptionStopReason: String, Sendable, Equatable {
    /// Someone switched transcription off for the call.
    case transcriptionOff = "transcription_off"
    /// Another device of this person took the recording over.
    case otherDevice = "other_device"
}
