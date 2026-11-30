// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import AVFoundation
import CoreMedia
import Foundation

/// THE CALL'S TRANSCRIPT AUDIO ON iOS (D28, S9). PCM arrives from LiveKit's local
/// audio track renderer (this phone's own microphone, after echo cancellation)
/// and is written to AAC M4A files (48 kHz mono, `audio/mp4`) of `chunkSeconds`
/// with AVAssetWriter; each finished file is handed to `onChunk`. No
/// AVAudioEngine of its own: a second engine would fight CallKit's session.
///
/// Each chunk after the first starts with the last `overlapSeconds` of the one
/// before (the dictation pattern, spec "Chunk"): a word cut at the boundary is
/// whole in one of them and the server drops the words heard twice. A chunk
/// that is digital silence all through (a muted microphone renders zeros) is
/// dropped here and never takes a seq (`ChunkSequencer`).
///
/// If AVAssetWriter fails for a chunk, that chunk is written with AVAudioFile
/// instead (`writer=avaudiofile`) so the audio still goes up and the failure
/// shows in the log.
public final class ChunkWriter: @unchecked Sendable {
    public struct Chunk: Sendable {
        public let url: URL
        /// The file's number in this call (1, 2, ...). Not the upload seq: a silent file takes none.
        public let index: Int
        public let startMs: Int64
        public let durationMs: Int
        public let frames: Int64
        public let peak: Float
        public let writer: String
    }

    public let chunkSeconds: Double
    public let overlapSeconds: Double
    /// Peak below this all through a chunk: silence, dropped (about -54 dBFS).
    public static let silencePeak: Float = 0.002
    /// Set both before the first `append`; they run on the writer's queue.
    public var onChunk: (@Sendable (Chunk) -> Void)?
    public var onEvent: (@Sendable (String, [String: any Sendable]) -> Void)?

    /// Everything is normalised to this before encoding.
    private let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48_000, channels: 1, interleaved: true)!
    private let queue = DispatchQueue(label: "sh.liaison.calls.chunks")
    private let dir: URL
    private let prefix: String

    private var converter: AVAudioConverter?
    private var converterSource: AVAudioFormat?
    private var writer: AVAssetWriter?
    private var input: AVAssetWriterInput?
    private var fallback: AVAudioFile?
    private var fileURL: URL?
    private var framesInChunk: Int64 = 0
    private var chunkStartMs: Int64 = 0
    private var seq = 0
    private var peak: Float = 0
    private var stopped = false
    private var firstBufferLogged = false
    private var formatDesc: CMAudioFormatDescription?
    /// The last `overlapSeconds` written, replayed at the head of the next chunk.
    private var tail: [Int16] = []
    /// Wall clock (ms) at the end of the last buffer written.
    private var lastEndMs: Int64 = 0
    /// Each chunk's file finishes on its own (`finishWriting` is asynchronous), so a
    /// short chunk can finish before a longer one started earlier. Finished chunks wait
    /// here (nil: nothing to hand over) until every chunk before them is handed over,
    /// so `onChunk` always sees indexes in order.
    private var settled: [Int: Chunk?] = [:]
    private var nextToHandOver = 1
    /// Chunks whose file is still being finished, and the `stop` callbacks waiting for them.
    private var finishing = 0
    private var stopWaiters: [@Sendable () -> Void] = []

    public init(prefix: String, chunkSeconds: Double = 30, overlapSeconds: Double = 1,
                directory: URL? = nil) {
        self.prefix = prefix
        self.chunkSeconds = chunkSeconds
        self.overlapSeconds = overlapSeconds
        dir = directory ?? FileManager.default.temporaryDirectory.appendingPathComponent("liaison-calls", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var asbd = target.streamDescription.pointee
        CMAudioFormatDescriptionCreate(allocator: kCFAllocatorDefault, asbd: &asbd, layoutSize: 0, layout: nil,
                                       magicCookieSize: 0, magicCookie: nil, extensions: nil,
                                       formatDescriptionOut: &formatDesc)
    }

    /// Called on LiveKit's audio thread: copy, then hand off.
    public func append(_ buffer: AVAudioPCMBuffer, wallMs: Int64? = nil) {
        guard let copy = Self.copy(buffer) else { return }
        let now = wallMs ?? Int64(Date().timeIntervalSince1970 * 1000)
        queue.async { self.appendLocked(copy, wallMs: now) }
    }

    /// Waits for every buffer appended so far to be written (tests).
    public func flush() { queue.sync {} }

    /// Finishes the current chunk (if any) and stops. `done` runs after every chunk,
    /// the current one and any still being finished, was handed to `onChunk`.
    public func stop(done: @escaping @Sendable () -> Void) {
        queue.async {
            self.stopped = true
            self.finishChunk {}
            if self.finishing == 0 { done() } else { self.stopWaiters.append(done) }
        }
    }

    // MARK: Internals (queue)

    private func appendLocked(_ buffer: AVAudioPCMBuffer, wallMs: Int64) {
        guard !stopped else { return }
        if !firstBufferLogged {
            firstBufferLogged = true
            let f = buffer.format
            onEvent?("renderer_first_buffer", ["sampleRate": f.sampleRate, "channels": f.channelCount,
                                               "common": f.commonFormat.rawValue, "interleaved": f.isInterleaved,
                                               "frames": buffer.frameLength])
        }
        guard let pcm = convert(buffer) else { return }
        if writer == nil && fallback == nil {
            let durMs = Int64(Double(pcm.frameLength) / target.sampleRate * 1000)
            let replay = tail
            let tailMs = Int64(Double(replay.count) / target.sampleRate * 1000)
            // The replayed tail ends where the last chunk did; a gap since
            // (a mute that dropped buffers) is not bridged by it.
            let contiguous = !replay.isEmpty && abs((wallMs - durMs) - lastEndMs) < 500
            startChunk(startMs: contiguous ? lastEndMs - tailMs : wallMs - durMs)
            if contiguous, let head = Self.buffer(replay, format: target) { write(head) }
        }
        write(pcm)
        keepTail(pcm)
        lastEndMs = wallMs
        if Double(framesInChunk) >= chunkSeconds * target.sampleRate {
            finishChunk {}
        }
    }

    private func write(_ pcm: AVAudioPCMBuffer) {
        peak = max(peak, Self.peak(pcm))
        if let input, let writer {
            if writer.status == .writing, let sb = makeSampleBuffer(pcm, pts: framesInChunk) {
                if input.isReadyForMoreMediaData {
                    if !input.append(sb) {
                        onEvent?("writer_append_failed", ["error": writer.error?.localizedDescription ?? "?"])
                    }
                } else {
                    onEvent?("writer_not_ready_drop", ["frames": pcm.frameLength])
                }
            }
        } else if let fallback {
            do { try fallback.write(from: pcm) } catch {
                onEvent?("avaudiofile_write_failed", ["error": error.localizedDescription])
            }
        }
        framesInChunk += Int64(pcm.frameLength)
    }

    private func keepTail(_ pcm: AVAudioPCMBuffer) {
        let keep = Int(overlapSeconds * target.sampleRate)
        guard keep > 0, let p = pcm.int16ChannelData?[0] else { tail = []; return }
        tail.append(contentsOf: UnsafeBufferPointer(start: p, count: Int(pcm.frameLength)))
        if tail.count > keep { tail.removeFirst(tail.count - keep) }
    }

    static func buffer(_ samples: [Int16], format: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard !samples.isEmpty, let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)),
              let dst = b.int16ChannelData?[0] else { return nil }
        samples.withUnsafeBufferPointer { src in dst.update(from: src.baseAddress!, count: samples.count) }
        b.frameLength = AVAudioFrameCount(samples.count)
        return b
    }

    private func startChunk(startMs: Int64) {
        seq += 1
        framesInChunk = 0
        peak = 0
        chunkStartMs = startMs
        let url = dir.appendingPathComponent("\(prefix)-\(seq).m4a")
        try? FileManager.default.removeItem(at: url)
        fileURL = url
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: target.sampleRate,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 32_000
        ]
        do {
            let w = try AVAssetWriter(outputURL: url, fileType: .m4a)
            let i = AVAssetWriterInput(mediaType: .audio, outputSettings: settings, sourceFormatHint: formatDesc)
            i.expectsMediaDataInRealTime = true
            guard w.canAdd(i) else { throw NSError(domain: "ChunkWriter", code: 1, userInfo: [NSLocalizedDescriptionKey: "cannot add input"]) }
            w.add(i)
            guard w.startWriting() else { throw w.error ?? NSError(domain: "ChunkWriter", code: 2) }
            w.startSession(atSourceTime: .zero)
            writer = w
            input = i
        } catch {
            onEvent?("writer_start_failed", ["error": error.localizedDescription, "seq": seq])
            writer = nil
            input = nil
            try? FileManager.default.removeItem(at: url)
            do {
                fallback = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatInt16, interleaved: true)
            } catch {
                onEvent?("avaudiofile_open_failed", ["error": error.localizedDescription])
            }
        }
    }

    private func finishChunk(_ done: @escaping @Sendable () -> Void) {
        guard let url = fileURL else { done(); return }
        let index = seq
        let frames = framesInChunk
        let chunk = Chunk(url: url, index: seq, startMs: chunkStartMs,
                          durationMs: Int(Double(frames) / target.sampleRate * 1000), frames: frames,
                          peak: peak, writer: writer != nil ? "avassetwriter" : "avaudiofile")
        fileURL = nil
        if let writer, let input {
            self.writer = nil
            self.input = nil
            input.markAsFinished()
            writer.endSession(atSourceTime: CMTime(value: frames, timescale: Int32(target.sampleRate)))
            nonisolated(unsafe) let writer = writer // read on this queue only, after it finished
            finishing += 1
            writer.finishWriting { [weak self] in
                guard let self else { return }
                self.queue.async {
                    if writer.status == .completed {
                        self.settle(index, chunk)
                    } else {
                        self.onEvent?("writer_finish_failed", ["error": writer.error?.localizedDescription ?? "?", "seq": chunk.index])
                        self.settle(index, nil)
                    }
                    done()
                    self.finishing -= 1
                    if self.finishing == 0 {
                        let waiters = self.stopWaiters
                        self.stopWaiters = []
                        for w in waiters { w() }
                    }
                }
            }
        } else if fallback != nil {
            fallback = nil // closes the file
            settle(index, chunk)
            done()
        } else {
            settle(index, nil) // neither writer opened: nothing to hand over, keep the order moving
            done()
        }
    }

    /// Records a finished chunk and hands over every chunk now next in order.
    private func settle(_ index: Int, _ chunk: Chunk?) {
        settled[index] = .some(chunk)
        while let next = settled.removeValue(forKey: nextToHandOver) {
            if let next { deliver(next) }
            nextToHandOver += 1
        }
    }

    private func deliver(_ chunk: Chunk) {
        if chunk.peak < Self.silencePeak {
            onEvent?("chunk_silent_dropped", ["seq": chunk.index, "durationMs": chunk.durationMs])
            try? FileManager.default.removeItem(at: chunk.url)
            return
        }
        onChunk?(chunk)
    }

    private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buffer.format == target { return buffer }
        if converterSource != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: target)
            converterSource = buffer.format
            onEvent?("converter_created", ["from": buffer.format.description, "ok": converter != nil])
        }
        guard let converter else { return nil }
        let ratio = target.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        let feed = FeedOnce()
        var err: NSError?
        // The converter calls back synchronously, on this queue.
        let status = converter.convert(to: out, error: &err) { _, outStatus in
            if feed.fed { outStatus.pointee = .noDataNow; return nil }
            feed.fed = true
            outStatus.pointee = .haveData
            return buffer
        }
        if status == .error {
            onEvent?("convert_failed", ["error": err?.localizedDescription ?? "?"])
            return nil
        }
        return out.frameLength > 0 ? out : nil
    }

    private func makeSampleBuffer(_ pcm: AVAudioPCMBuffer, pts frames: Int64) -> CMSampleBuffer? {
        guard let formatDesc else { return nil }
        var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: Int32(target.sampleRate)),
                                        presentationTimeStamp: CMTime(value: frames, timescale: Int32(target.sampleRate)),
                                        decodeTimeStamp: .invalid)
        var sb: CMSampleBuffer?
        var status = CMSampleBufferCreate(allocator: kCFAllocatorDefault, dataBuffer: nil, dataReady: false,
                                          makeDataReadyCallback: nil, refcon: nil, formatDescription: formatDesc,
                                          sampleCount: CMItemCount(pcm.frameLength), sampleTimingEntryCount: 1,
                                          sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil,
                                          sampleBufferOut: &sb)
        guard status == noErr, let sb else { return nil }
        status = CMSampleBufferSetDataBufferFromAudioBufferList(sb, blockBufferAllocator: kCFAllocatorDefault,
                                                                blockBufferMemoryAllocator: kCFAllocatorDefault,
                                                                flags: 0, bufferList: pcm.audioBufferList)
        guard status == noErr else {
            onEvent?("samplebuffer_failed", ["status": Int(status)])
            return nil
        }
        return sb
    }

    static func copy(_ b: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard b.frameLength > 0, let c = AVAudioPCMBuffer(pcmFormat: b.format, frameCapacity: b.frameLength) else { return nil }
        c.frameLength = b.frameLength
        let src = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: b.audioBufferList))
        let dst = UnsafeMutableAudioBufferListPointer(c.mutableAudioBufferList)
        for i in 0..<min(src.count, dst.count) {
            guard let s = src[i].mData, let d = dst[i].mData else { continue }
            let n = min(src[i].mDataByteSize, dst[i].mDataByteSize)
            memcpy(d, s, Int(n))
            dst[i].mDataByteSize = n
        }
        return c
    }

    static func peak(_ b: AVAudioPCMBuffer) -> Float {
        guard let p = b.int16ChannelData?[0] else { return 0 }
        var m: Int16 = 0
        for i in 0..<Int(b.frameLength) { let v = p[i] == Int16.min ? Int16.max : abs(p[i]); if v > m { m = v } }
        return Float(m) / Float(Int16.max)
    }
}

/// The converter's input block runs synchronously inside `convert`; this marks the one buffer fed.
private final class FeedOnce: @unchecked Sendable {
    var fed = false
}
