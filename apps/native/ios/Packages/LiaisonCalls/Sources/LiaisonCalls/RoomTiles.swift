// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// A participant's connection quality, as LiveKit reports it (web room-view `TileQuality`).
public enum LinkQuality: String, Sendable, Equatable, CaseIterable {
    case excellent, good, poor, lost, unknown
}

/// One person (one device) in the room, for the app's call screen: one tile per
/// identity (`<userId>:<deviceId>` for a member, `guest:<linkId>` for a guest), so
/// one person on two devices is two tiles, as on the web.
public struct CallParticipant: Sendable, Equatable, Identifiable {
    public var id: String { identity }
    public let identity: String
    /// The name the media token carries; a guest's is the name they typed.
    public var name: String
    public var isLocal: Bool
    public var speaking: Bool
    public var micEnabled: Bool
    public var cameraEnabled: Bool
    public var quality: LinkQuality
    /// This person shares a screen (a screen-share track is published and not muted).
    public var sharing: Bool
    /// The camera track this device can draw (its sid), nil until LiveKit subscribed it:
    /// a subscription or a replaced track changes the snapshot, so the tile redraws.
    public var cameraTrack: String?
    /// The same for the shared screen.
    public var screenTrack: String?

    public init(identity: String, name: String, isLocal: Bool, speaking: Bool, micEnabled: Bool,
                cameraEnabled: Bool, quality: LinkQuality, sharing: Bool = false,
                cameraTrack: String? = nil, screenTrack: String? = nil) {
        self.identity = identity
        self.name = name
        self.isLocal = isLocal
        self.speaking = speaking
        self.micEnabled = micEnabled
        self.cameraEnabled = cameraEnabled
        self.quality = quality
        self.sharing = sharing
        self.cameraTrack = cameraTrack
        self.screenTrack = screenTrack
    }

    /// A person outside the org, admitted by a join link (the server mints the identity).
    public var isGuest: Bool { RoomTiles.isGuest(identity) }

    /// The member's user id; empty for a guest.
    public var userId: String { RoomTiles.userIdOf(identity) }
}

/// The pure part of the room view (web apps/web/src/modules/calls/room-view.ts).
public enum RoomTiles {
    public static func isGuest(_ identity: String) -> Bool { identity.hasPrefix("guest:") }

    public static func userIdOf(_ identity: String) -> String {
        if isGuest(identity) { return "" }
        guard let colon = identity.firstIndex(of: ":"), colon > identity.startIndex else { return identity }
        return String(identity[..<colon])
    }

    /// LiveKit's `ConnectionQuality` name (`"\(quality)"`) to ours; anything else is unknown.
    public static func quality(_ name: String?) -> LinkQuality {
        name.flatMap { LinkQuality(rawValue: $0.lowercased()) } ?? .unknown
    }

    /// A publication's video as the tiles key it: its sid once a track is there to draw
    /// (subscribed, not muted), else nil (the tile shows the avatar meanwhile).
    public static func drawableTrack(sid: String?, hasTrack: Bool, muted: Bool) -> String? {
        guard hasTrack, !muted, let sid, !sid.isEmpty else { return nil }
        return sid
    }

    /// This device first, then the others in the order they joined.
    public static func ordered(local: CallParticipant?, remote: [CallParticipant]) -> [CallParticipant] {
        (local.map { [$0] } ?? []) + remote.filter { !$0.isLocal }
    }

    /// Identities in join order (LiveKit's `joinedAt`): earliest first, unknown last,
    /// ties by identity so the order never flickers.
    public static func joinOrder(_ remotes: [(identity: String, joinedAt: Date?)]) -> [String] {
        remotes.sorted { a, b in
            let ta = a.joinedAt ?? .distantFuture
            let tb = b.joinedAt ?? .distantFuture
            return ta != tb ? ta < tb : a.identity < b.identity
        }.map(\.identity)
    }

    /// Whether the app's own call screen takes the call over: once the call is live,
    /// the phone is unlocked and the app gave a screen. On a locked phone the call
    /// stays on the system (CallKit) call screen: the app's screens need its lock.
    public static func handOffToApp(phase: CallSnapshot.Phase, deviceLocked: Bool, appHasScreen: Bool) -> Bool {
        appHasScreen && !deviceLocked && (phase == .connecting || phase == .connected)
    }
}

/// The LiveKit room metadata the server keeps (`{"v":1,"transcription":<bool>,
/// "transcriptionOffAt":<iso|null>}`): it reaches every device in the room, a locked
/// phone whose app socket sleeps included, so recording stops everywhere at once.
public enum RoomMetadata {
    /// The transcription flag, or nil for anything that is not version 1 of that shape.
    public static func transcription(_ metadata: String?) -> Bool? {
        guard let data = metadata?.data(using: .utf8), !data.isEmpty,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let v = obj["v"] as? NSNumber, !isBool(v), v.intValue == 1,
              let flag = obj["transcription"] as? NSNumber, isBool(flag) else { return nil }
        return flag.boolValue
    }

    /// `.transcriptionOff` when the metadata says transcription is off, else nil.
    public static func stopReason(_ metadata: String?) -> TranscriptionStopReason? {
        transcription(metadata) == false ? .transcriptionOff : nil
    }

    private static func isBool(_ n: NSNumber) -> Bool { CFGetTypeID(n) == CFBooleanGetTypeID() }
}
