// SPDX-License-Identifier: FSL-1.1-ALv2
import CoreGraphics
import Foundation
import LiaisonCalls

/// One item of the stage: a person's tile, or the screen they share.
struct StageItem: Hashable, Sendable {
    let identity: String
    let screen: Bool
    var key: String { screen ? "\(identity):screen" : "\(identity):person" }
}

enum StageReason: Sendable { case pinned, share, speaker }

enum StagePreference: String, CaseIterable, Sendable { case auto, tiled, spotlight }

struct GridDims: Equatable, Sendable {
    let cols: Int
    let rows: Int
    let tileW: CGFloat
    let tileH: CGFloat
}

struct StageLayout: Equatable, Sendable {
    /// The big item (stage mode), nil in grid mode.
    var stage: StageItem?
    var reason: StageReason?
    /// The other items beside the stage (empty in spotlight).
    var filmstrip: [StageItem]
    /// Equal tiles (grid mode), at most `gridCap`.
    var grid: [StageItem]
    /// People past the grid's cap: the last cell says "+N" and opens People.
    var gridOverflow: Int = 0
    /// This device's own camera, floating inside the other person's tile (a two-person
    /// call only; from three people on, this device is an ordinary grid tile).
    var selfView: StageItem?
    /// Nobody else is in the call yet: the stage shows the waiting card.
    var alone: Bool = false
    var staged: Bool { stage != nil }
}

/// THE CALL STAGE'S LAYOUT, as pure functions (the web's stage-layout.ts, the same rules as
/// the Android app's CallStageLayout): how many columns a grid of N tiles takes in a box,
/// which item holds the big stage (a pin, else the latest screen share, else the speaker
/// when the layout asks for one), who sits in the filmstrip, and the speaking highlight's
/// debounce. No SwiftUI, no LiveKit: the stage feeds these.
enum CallStageLayout {
    /// "Auto" puts the speaker on stage only from this many people on.
    static let autoSpeakerMinPeople = 5
    /// A raw "speaking" must hold this long before the outline shows.
    static let speakIn: TimeInterval = 0.3
    /// The outline stays this long after the voice stops (no flicker between words).
    static let speakOut: TimeInterval = 0.8
    /// A new speaker takes the stage after this much continuous speech.
    static let stageSwitch: TimeInterval = 1.5
    /// The controls hide after this long without a touch.
    static let controlsHide: TimeInterval = 4
    /// The grid shows at most this many cells; past it the last one is "+N".
    static let gridCap = 25
    /// A cell's aspect stays between 4:3 and 16:9 (or their portrait mirror in a portrait
    /// box); the video is cropped to fill it.
    static let minAspect: CGFloat = 4 / 3
    static let maxAspect: CGFloat = 16 / 9

    /// The aspect range of a box's cells: landscape cells in a landscape box, portrait
    /// ones (3:4 to 9:16) in a portrait box.
    static func aspectRange(width: CGFloat, height: CGFloat) -> ClosedRange<CGFloat> {
        width >= height ? minAspect...maxAspect : (1 / maxAspect)...(1 / minAspect)
    }

    /// A rectangle of `width` x `height` shrunk on one axis so its aspect is in `range`.
    static func clamp(width: CGFloat, height: CGFloat, to range: ClosedRange<CGFloat>) -> CGSize {
        guard width > 0, height > 0 else { return .zero }
        let aspect = width / height
        if aspect > range.upperBound { return CGSize(width: height * range.upperBound, height: height) }
        if aspect < range.lowerBound { return CGSize(width: width, height: width / range.lowerBound) }
        return CGSize(width: width, height: height)
    }

    /// The grid that FILLS the box (e798 B1): every column count is tried, each cell takes
    /// its share of the box (`(W - gaps) / cols` by `(H - gaps) / rows`), clamped to the
    /// aspect range (the slack goes to one axis only), and the largest cell AREA wins.
    static func gridDims(count: Int, width: CGFloat, height: CGFloat, gap: CGFloat = 8) -> GridDims {
        guard count > 0, width > 0, height > 0 else { return GridDims(cols: 0, rows: 0, tileW: 0, tileH: 0) }
        let range = aspectRange(width: width, height: height)
        var best = GridDims(cols: 1, rows: count, tileW: 0, tileH: 0)
        var bestArea: CGFloat = 0
        for cols in 1...count {
            let rows = Int((Double(count) / Double(cols)).rounded(.up))
            let cellW = (width - gap * CGFloat(cols - 1)) / CGFloat(cols)
            let cellH = (height - gap * CGFloat(rows - 1)) / CGFloat(rows)
            if cellW <= 0 || cellH <= 0 { continue }
            let cell = clamp(width: cellW, height: cellH, to: range)
            if cell.width * cell.height > bestArea + 0.5 {
                bestArea = cell.width * cell.height
                best = GridDims(cols: cols, rows: rows, tileW: cell.width.rounded(.down), tileH: cell.height.rounded(.down))
            }
        }
        return best
    }

    /// The big stage tile inside its box (e798 B3): as large as the box allows with its
    /// aspect clamped (people are cropped to fill, never letterboxed), centred.
    static func stageFrame(width: CGFloat, height: CGFloat) -> CGRect {
        let size = clamp(width: width, height: height, to: aspectRange(width: width, height: height))
        return CGRect(x: ((width - size.width) / 2).rounded(), y: ((height - size.height) / 2).rounded(),
                      width: size.width.rounded(.down), height: size.height.rounded(.down))
    }

    /// The self-view floating INSIDE the other person's tile at 1:1 (e798 B2): 16 pt from
    /// the tile's bottom-right corner, about 28% of its width (96 to 240 pt), in the
    /// phone camera's own shape.
    static func selfViewFrame(in tile: CGRect) -> CGRect {
        let inset: CGFloat = 16
        let portrait = tile.height > tile.width
        var w = min(max(tile.width * 0.28, 96), 240)
        var h = portrait ? w * 4 / 3 : w * 9 / 16
        // A tile too small for it: it shrinks to fit inside, never outside.
        let fit = min(1, (tile.width - 2 * inset) / w, (tile.height - 2 * inset) / h)
        if fit < 1 { w *= max(fit, 0); h *= max(fit, 0) }
        return CGRect(x: tile.maxX - inset - w, y: tile.maxY - inset - h, width: w, height: h)
    }

    /// How many filmstrip tiles fit along `length` with no half tile (at least one).
    static func filmCapacity(length: CGFloat, tile: CGFloat, gap: CGFloat = 8) -> Int {
        guard tile > 0 else { return 1 }
        return max(1, Int(((length + gap) / (tile + gap)).rounded(.down)))
    }

    /// The filmstrip's items within its capacity: all of them when they fit, else the
    /// first `capacity - 1` and a "+N" for the rest (it opens People; never a half tile).
    static func filmItems(_ items: [StageItem], capacity: Int) -> (shown: [StageItem], overflow: Int) {
        guard items.count > capacity else { return (items, 0) }
        let keep = max(capacity - 1, 0)
        return (Array(items.prefix(keep)), items.count - keep)
    }

    /// Which item holds the stage: a pin (still present), else the latest screen share, else
    /// (spotlight, or auto with five people or more) the current speaker. In grid mode the
    /// others share the space and this device's camera is a small self-view.
    static func choose(
        participants: [CallParticipant], shareOrder: [String], pinned: String?, preference: StagePreference,
        stageSpeaker: String?
    ) -> StageLayout {
        var all: [StageItem] = []
        for p in participants {
            all.append(StageItem(identity: p.identity, screen: false))
            if p.sharing { all.append(StageItem(identity: p.identity, screen: true)) }
        }
        let sharing = shareOrder.filter { id in participants.contains { $0.identity == id && $0.sharing } }
        let remotes = participants.filter { !$0.isLocal }
        var stage: StageItem?
        var reason: StageReason?
        if let pinned, let item = all.first(where: { $0.key == pinned }) {
            stage = item
            reason = .pinned
        } else if let latest = sharing.last {
            stage = StageItem(identity: latest, screen: true)
            reason = .share
        } else if preference != .tiled {
            let wantsSpeaker = preference == .spotlight || participants.count >= autoSpeakerMinPeople
            if wantsSpeaker, let first = remotes.first {
                let speaker = stageSpeaker.flatMap { s in remotes.contains { $0.identity == s } ? s : nil } ?? first.identity
                stage = StageItem(identity: speaker, screen: false)
                reason = .speaker
            }
        }
        if let stage {
            let filmstrip: [StageItem]
            if preference == .spotlight && reason != .share {
                filmstrip = []
            } else {
                // Screens first (one tap from the stage), then the others in call order, this
                // device last (the strip's room goes to the people one wants to see).
                let mine = Set(participants.filter(\.isLocal).map(\.identity))
                let people = all.filter { !$0.screen }
                filmstrip = (all.filter(\.screen) + people.filter { !mine.contains($0.identity) }
                    + people.filter { mine.contains($0.identity) }).filter { $0.key != stage.key }
            }
            return StageLayout(stage: stage, reason: reason, filmstrip: filmstrip, grid: [], selfView: nil)
        }
        let local = participants.first(where: \.isLocal).map { StageItem(identity: $0.identity, screen: false) }
        let others = remotes.map { StageItem(identity: $0.identity, screen: false) }
        if remotes.isEmpty {
            return StageLayout(stage: nil, reason: nil, filmstrip: [], grid: local.map { [$0] } ?? [], selfView: nil,
                               alone: true)
        }
        if remotes.count == 1 {
            return StageLayout(stage: nil, reason: nil, filmstrip: [], grid: others, selfView: local)
        }
        // From three people on, this device is an ordinary tile, last (4 = 2x2, 9 = 3x3).
        let tiles = others + (local.map { [$0] } ?? [])
        if tiles.count > gridCap {
            return StageLayout(stage: nil, reason: nil, filmstrip: [], grid: Array(tiles.prefix(gridCap - 1)),
                               gridOverflow: tiles.count - (gridCap - 1), selfView: nil)
        }
        return StageLayout(stage: nil, reason: nil, filmstrip: [], grid: tiles, selfView: nil)
    }

    /// The share order after a new reading: new sharers appended, stopped ones dropped.
    static func nextShareOrder(_ prev: [String], sharingNow: [String]) -> [String] {
        var kept = prev.filter { sharingNow.contains($0) }
        for id in sharingNow where !kept.contains(id) { kept.append(id) }
        return kept
    }

    /// A share that just started clears the pin, so it takes the stage.
    static func nextPinOnShares(_ pinned: String?, prevOrder: [String], nextOrder: [String]) -> String? {
        nextOrder.contains { !prevOrder.contains($0) } ? nil : pinned
    }

    /// One person's debounced speaking state.
    struct SpeakerTrack: Equatable, Sendable {
        var raw: Bool
        var since: TimeInterval
        var shown: Bool
    }

    /// One reading of who is speaking folded into the debounced state: shown after
    /// `speakIn` of speech, hidden after `speakOut` of silence. The first reading (joining a
    /// call already under way) is taken as it is.
    static func stepSpeaking(_ prev: [String: SpeakerTrack], raw: [String: Bool], now: TimeInterval) -> [String: SpeakerTrack] {
        let first = prev.isEmpty
        var out: [String: SpeakerTrack] = [:]
        for (id, speaking) in raw {
            let was = prev[id]
            let since = was.map { $0.raw == speaking ? $0.since : now } ?? now
            var shown = first ? speaking : (was?.shown ?? false)
            if speaking && !shown && now - since >= speakIn { shown = true }
            if !speaking && shown && now - since >= speakOut { shown = false }
            out[id] = SpeakerTrack(raw: speaking, since: since, shown: shown)
        }
        return out
    }

    /// The speaker the stage follows: the first person who speaks takes it; someone else
    /// takes it only after `stageSwitch` of continuous speech, so two people talking over
    /// each other do not swap the stage back and forth. A current speaker who left is dropped.
    static func stepStageSpeaker(_ current: String?, speaking: [String: SpeakerTrack], candidates: [String], now: TimeInterval) -> String? {
        let kept = current.flatMap { speaking[$0] != nil ? $0 : nil }
        for id in candidates where id != kept {
            guard let t = speaking[id], t.raw else { continue }
            if kept == nil { return id }
            if now - t.since >= stageSwitch { return id }
        }
        return kept
    }
}
