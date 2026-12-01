// SPDX-License-Identifier: FSL-1.1-ALv2
import AVFoundation
import Foundation
import Observation

/// One take of the microphone into a file (AAC in MP4: `audio/mp4`).
@MainActor
protocol AudioCapture: AnyObject {
    /// Starts recording into `file`; throws when the microphone cannot be opened.
    func start(_ file: URL) throws
    /// The loudest level since the last call, 0...1; throws once the microphone was taken
    /// (a call, another app).
    func level() throws -> Float
    /// Stops and closes the file (it holds the take).
    func stop()
    /// Stops and drops the take; the microphone is released.
    func cancel()
}

/// Microphone permission, asked at the mic button only.
@MainActor
protocol MicrophonePermission: AnyObject {
    /// nil: not asked yet.
    var granted: Bool? { get }
    func request() async -> Bool
}

/// Why a take inserted nothing, in words the recorder line shows.
enum DictationError: Equatable {
    /// The server's own message, in the user's language (links taken out, S14).
    case server(String)
    case noSpeech
    case network
    case rateLimited
    case permission
    case noDevice
    /// The microphone was taken mid-take: what was recorded before was inserted.
    case micLost
    case failed

    var message: String {
        switch self {
        case .server(let text): text
        case .noSpeech: String(localized: "kernel.dictation.errors.noSpeech")
        case .network: String(localized: "kernel.dictation.errors.network")
        case .rateLimited: String(localized: "kernel.dictation.errors.rateLimited")
        case .permission: String(localized: "kernel.dictation.errors.permission.ios")
        case .noDevice: String(localized: "kernel.dictation.errors.noDevice")
        case .micLost: String(localized: "native.dictation.micLost")
        case .failed: String(localized: "kernel.dictation.errors.failed")
        }
    }

    static func of(_ error: WorkspaceError) -> DictationError {
        switch error.failure {
        case .offline: return .network
        case .rateLimited: return .rateLimited
        case .rejected:
            if let message = error.message { return .server(stripLinks(message)) }
            return .failed
        default: return .failed
        }
    }

    nonisolated(unsafe) private static let link = try! NSRegularExpression(pattern: #"\s*\(?https?://\S+\)?"#)

    /// No plan, credits or billing link in a dictation error on the phone (S14).
    static func stripLinks(_ text: String) -> String {
        link.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "")
            .trimmingCharacters(in: .whitespaces)
    }
}

enum DictationState: Equatable {
    case idle
    /// The system prompt for the microphone is up.
    case requesting
    case recording(elapsed: Duration, levels: [Float])
    case transcribing(levels: [Float])
    case failed(DictationError)

    var isActive: Bool {
        switch self {
        case .recording, .transcribing: true
        default: false
        }
    }
}

/// Dictation for one composer (web ComposerAssist): records only between the user's tap
/// and Stop (or Discard, leaving the screen, the app going to the background: `discard`);
/// a long take is cut into segments transcribed in order, joined, then cleaned once when
/// the user's setting says so; the take stops itself at `maxDuration`. Every audio file is
/// deleted right after its upload, and on discard. A segment with no level above
/// `silenceLevel` is not uploaded. The text goes to the insert closure of the take.
@Observable
@MainActor
final class DictationController {
    private let workspace: WorkspaceClient
    private let makeCapture: () -> AudioCapture
    private let permission: MicrophonePermission
    let workDir: URL
    var segmentDuration: Duration = .seconds(45)
    var maxDuration: Duration = .seconds(300)
    var tick: Duration = .milliseconds(100)
    var silenceLevel: Float = 0.02
    var language: () -> String? = { Locale.current.language.languageCode?.identifier }
    static let audioType = "audio/mp4"
    static let wavePoints = 40

    private(set) var state: DictationState = .idle
    /// The take ran into the 5 minute cap (the recorder line says so while inserting).
    private(set) var capped = false

    private var recorder: AudioCapture?
    private var segments: [(url: URL, peak: Float)] = []
    private var current: URL?
    private var peak: Float = 0
    private var ticker: Task<Void, Never>?
    private var upload: Task<Void, Never>?
    private var onText: ((String) -> Void)?
    /// Bumped by every discard: an upload of an older take never inserts.
    private var take = 0

    init(workspace: WorkspaceClient, permission: MicrophonePermission, workDir: URL, capture: @escaping () -> AudioCapture) {
        self.workspace = workspace
        self.permission = permission
        self.workDir = workDir
        makeCapture = capture
    }

    /// The mic button: asks for the microphone now (first time), then records.
    func tapMic(insert: @escaping (String) -> Void) async {
        guard !state.isActive, state != .requesting else { return }
        if permission.granted == nil {
            state = .requesting
            let ok = await permission.request()
            guard state == .requesting else { return }
            if !ok {
                state = .failed(.permission)
                return
            }
        } else if permission.granted == false {
            state = .failed(.permission)
            return
        }
        start(insert: insert)
    }

    private func start(insert: @escaping (String) -> Void) {
        onText = insert
        capped = false
        segments = []
        try? FileManager.default.createDirectory(at: workDir, withIntermediateDirectories: true)
        let rec = makeCapture()
        do {
            try openSegment(rec)
        } catch {
            cleanFiles()
            state = .failed(.noDevice)
            return
        }
        recorder = rec
        state = .recording(elapsed: .zero, levels: [])
        let tick = tick, maxDuration = maxDuration, segmentDuration = segmentDuration
        ticker = Task { [weak self] in
            var elapsed = Duration.zero
            var sinceSegment = Duration.zero
            var levels: [Float] = []
            while !Task.isCancelled {
                try? await Task.sleep(for: tick)
                guard !Task.isCancelled, let self, self.recorder === rec else { return }
                elapsed += tick
                sinceSegment += tick
                // The recorder throws once the mic is taken (a call, another app): the take
                // ends there, never the app.
                let level: Float
                do { level = try rec.level() } catch {
                    self.micLost(rec)
                    return
                }
                self.peak = max(self.peak, level)
                levels.append(level)
                if levels.count > Self.wavePoints { levels.removeFirst(levels.count - Self.wavePoints) }
                self.state = .recording(elapsed: elapsed, levels: levels)
                if elapsed >= maxDuration {
                    self.capped = true
                    self.stop()
                    return
                }
                if sinceSegment >= segmentDuration {
                    self.closeSegment(rec)
                    do { try self.openSegment(rec) } catch {
                        self.micLost(rec)
                        return
                    }
                    sinceSegment = .zero
                }
            }
        }
    }

    /// The mic went away mid-take: its partial segment is dropped, what was recorded before is inserted.
    private func micLost(_ rec: AudioCapture) {
        guard recorder === rec else { return }
        recorder = nil
        ticker?.cancel()
        rec.cancel()
        if let current { try? FileManager.default.removeItem(at: current) }
        current = nil
        if segments.isEmpty {
            cleanFiles()
            state = .failed(.noDevice)
            return
        }
        transcribe(interrupted: true)
    }

    /// Stop and insert: the segments are uploaded in order, then deleted.
    func stop() {
        guard let rec = recorder else { return }
        recorder = nil
        ticker?.cancel()
        closeSegment(rec)
        transcribe(interrupted: false)
    }

    private func transcribe(interrupted: Bool) {
        var levels: [Float] = []
        if case .recording(_, let l) = state { levels = l }
        state = .transcribing(levels: levels)
        let takes = segments
        segments = []
        let myTake = take
        let several = takes.filter { $0.peak >= silenceLevel }.count > 1
        upload = Task { [weak self] in
            guard let self else { return }
            defer { for t in takes { try? FileManager.default.removeItem(at: t.url) } }
            let spoken = takes.filter { $0.peak >= self.silenceLevel }
            for t in takes where t.peak < self.silenceLevel { try? FileManager.default.removeItem(at: t.url) }
            if spoken.isEmpty {
                self.state = .failed(interrupted ? .micLost : .noSpeech)
                return
            }
            var texts: [String] = []
            do {
                for t in spoken {
                    guard !Task.isCancelled, myTake == self.take else { return }
                    let data: Data
                    do { data = try Data(contentsOf: t.url) } catch {
                        throw WorkspaceError(.invalidAnswer)
                    }
                    try? FileManager.default.removeItem(at: t.url)
                    let answer = try await self.workspace.transcribe(
                        audio: data, contentType: Self.audioType, clean: several ? false : nil, language: self.language())
                    texts.append(several ? answer.raw : answer.cleaned)
                }
                var text = texts.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                    .joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
                if several, !text.isEmpty {
                    let autoClean = (try? await self.workspace.assistCapabilities().autoClean) ?? true
                    if autoClean, let cleaned = try? await self.workspace.cleanDictation(text, language: self.language()),
                       !cleaned.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        // A failed clean-up keeps the raw text: it is still inserted.
                        text = cleaned
                    }
                }
                guard !Task.isCancelled, myTake == self.take else { return }
                if text.isEmpty {
                    self.state = .failed(interrupted ? .micLost : .noSpeech)
                    return
                }
                self.onText?(text)
                // A lost mic is said after what was recorded lands.
                self.state = interrupted ? .failed(.micLost) : .idle
            } catch {
                guard myTake == self.take else { return }
                self.state = .failed(DictationError.of(error as? WorkspaceError ?? WorkspaceError(.server)))
            }
        }
    }

    /// Discard, leaving the screen, the app in the background: the take is dropped, the
    /// mic released, and no further segment is uploaded (or paid for).
    func discard() {
        take += 1
        ticker?.cancel()
        upload?.cancel()
        upload = nil
        recorder?.cancel()
        recorder = nil
        cleanFiles()
        state = .idle
        capped = false
    }

    func dismiss() {
        if case .failed = state { state = .idle }
    }

    private func openSegment(_ rec: AudioCapture) throws {
        let file = workDir.appendingPathComponent("take-\(UUID().uuidString).m4a")
        current = file
        peak = 0
        try rec.start(file)
    }

    private func closeSegment(_ rec: AudioCapture) {
        guard let file = current else { return }
        current = nil
        rec.stop()
        segments.append((file, peak))
    }

    private func cleanFiles() {
        if let current { try? FileManager.default.removeItem(at: current) }
        current = nil
        for s in segments { try? FileManager.default.removeItem(at: s.url) }
        segments = []
        if let files = try? FileManager.default.contentsOfDirectory(at: workDir, includingPropertiesForKeys: nil) {
            for f in files { try? FileManager.default.removeItem(at: f) }
        }
    }

    /// Files left in the work directory (tests: none after a take).
    var leftoverFiles: [URL] {
        (try? FileManager.default.contentsOfDirectory(at: workDir, includingPropertiesForKeys: nil)) ?? []
    }
}

/// Where a take's text lands in its field.
enum DictationInsert {
    /// At the caret held when the take began while the field is as it was then; once the
    /// text changed meanwhile, at the current caret (the held one may point elsewhere now).
    /// Answers the new text and the caret after the insert (offsets in characters).
    static func into(text current: String, caret: Int, heldText: String, heldCaret: Int, inserting text: String) -> (String, Int) {
        let chars = Array(current)
        let at = min(max(current == heldText ? heldCaret : caret, 0), chars.count)
        let sep = at > 0 && !chars[at - 1].isWhitespace ? " " : ""
        let joined = String(chars[..<at]) + sep + text + String(chars[at...])
        return (joined, at + sep.count + text.count)
    }
}

/// The magic wand ("Fix spelling & grammar"): the selection, else the whole field, sent to
/// the proofread route; exactly that region is replaced. A failure leaves the text as it
/// was. The answer applies only to the text it was given: text typed while the call ran
/// is kept (the fix lands where its region moved to), and an edit inside the region
/// refuses it.
struct ProofreadFix: Equatable {
    let original: String
    /// The region `[from, to)` in characters.
    let from: Int
    let to: Int
    let fixed: String

    /// The region proofread for a field and its selection (the whole field when nothing is selected).
    static func region(of text: String, selection: Range<Int>?) -> Range<Int> {
        let count = text.count
        guard let selection, !selection.isEmpty else { return 0..<count }
        return max(0, selection.lowerBound)..<min(count, selection.upperBound)
    }

    /// The fix applied to the field as it is now, with the corrected region's new range;
    /// nil when the field changed inside the region meanwhile (nothing is replaced).
    func apply(to currentText: String) -> (text: String, range: Range<Int>)? {
        let o = Array(original), c = Array(currentText), f = Array(fixed)
        if currentText == original {
            return (String(o[..<from]) + fixed + String(o[to...]), from..<(from + f.count))
        }
        // The one span the user edited: what is left once the common head and tail are set aside.
        var p = 0
        let maxCommon = min(o.count, c.count)
        while p < maxCommon && o[p] == c[p] { p += 1 }
        var s = 0
        while s < maxCommon - p && o[o.count - 1 - s] == c[c.count - 1 - s] { s += 1 }
        let editedEnd = o.count - s
        let shift = c.count - o.count
        func word(_ ch: Character) -> Bool { ch.isLetter || ch.isNumber }
        // An edit that continues a word of the region at its edge is an edit of the region.
        let gluedAfter = p == to && to > 0 && p < c.count && word(c[p]) && word(o[to - 1])
        let gluedBefore = editedEnd == from && from < o.count && from + shift > 0 && word(c[from + shift - 1]) && word(o[from])
        if gluedAfter || gluedBefore { return nil }
        if p >= to {
            // Typed after the region: the region sits where it was.
            return (String(c[..<from]) + fixed + String(c[to...]), from..<(from + f.count))
        }
        if editedEnd <= from {
            // Typed before the region: it moved by the length difference.
            return (String(c[..<(from + shift)]) + fixed + String(c[(to + shift)...]), (from + shift)..<(from + shift + f.count))
        }
        return nil
    }
}

/// The live microphone: AVAudioRecorder, AAC mono, metered.
@MainActor
final class SystemAudioCapture: AudioCapture {
    private var recorder: AVAudioRecorder?
    private var interrupted = false
    private var observer: NSObjectProtocol?

    func start(_ file: URL) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .spokenAudio, options: [.duckOthers, .defaultToSpeaker, .allowBluetoothHFP])
        try session.setActive(true)
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 32_000, AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
        ]
        let made = try AVAudioRecorder(url: file, settings: settings)
        made.isMeteringEnabled = true
        guard made.record() else { throw CocoaError(.fileWriteUnknown) }
        recorder = made
        interrupted = false
        if observer == nil {
            observer = NotificationCenter.default.addObserver(
                forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
            ) { [weak self] note in
                let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
                if type == .began { MainActor.assumeIsolated { self?.interrupted = true } }
            }
        }
    }

    func level() throws -> Float {
        guard let recorder, !interrupted, recorder.isRecording else { throw CocoaError(.fileReadUnknown) }
        recorder.updateMeters()
        let db = recorder.peakPower(forChannel: 0)
        // -50 dB and below is silence, 0 dB full scale.
        return max(0, min(1, (db + 50) / 50))
    }

    func stop() {
        recorder?.stop()
        recorder = nil
        release()
    }

    func cancel() {
        recorder?.stop()
        recorder?.deleteRecording()
        recorder = nil
        release()
    }

    private func release() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

@MainActor
final class SystemMicrophonePermission: MicrophonePermission {
    var granted: Bool? {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: true
        case .denied: false
        default: nil
        }
    }

    func request() async -> Bool { await AVAudioApplication.requestRecordPermission() }
}
