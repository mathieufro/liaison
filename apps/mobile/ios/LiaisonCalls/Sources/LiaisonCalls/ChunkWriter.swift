import AVFoundation
import CoreMedia
import Foundation

/// SPIKE (D28): transcript audio. PCM arrives from LiveKit's local audio track
/// renderer (post echo cancellation) and is written to AAC M4A files of
/// `chunkSeconds` with AVAssetWriter; each finished file is handed to `onChunk`.
/// No AVAudioEngine of its own. If AVAssetWriter fails for a chunk, that chunk is
/// written with AVAudioFile instead (logged as `writer=avaudiofile`) so the run
/// still produces audio and the failure is visible.
public final class ChunkWriter {
    public struct Chunk {
        public let url: URL
        public let seq: Int
        public let startMs: Int64
        public let durationMs: Int
        public let frames: Int64
        public let peak: Float
        public let writer: String
    }

    public let chunkSeconds: Double
    public var onChunk: ((Chunk) -> Void)?
    public var onEvent: ((String, [String: Any]) -> Void)?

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

    public init(prefix: String, chunkSeconds: Double = 30) {
        self.prefix = prefix
        self.chunkSeconds = chunkSeconds
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("liaison-calls", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var asbd = target.streamDescription.pointee
        CMAudioFormatDescriptionCreate(allocator: kCFAllocatorDefault, asbd: &asbd, layoutSize: 0, layout: nil,
                                       magicCookieSize: 0, magicCookie: nil, extensions: nil,
                                       formatDescriptionOut: &formatDesc)
    }

    /// Called on LiveKit's audio thread: copy, then hand off.
    public func append(_ buffer: AVAudioPCMBuffer) {
        guard let copy = Self.copy(buffer) else { return }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        queue.async { self.appendLocked(copy, wallMs: now) }
    }

    /// Finishes the current chunk (if any) and stops. `done` runs after the last
    /// chunk was handed to `onChunk`.
    public func stop(done: @escaping () -> Void) {
        queue.async {
            self.stopped = true
            self.finishChunk { done() }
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
            startChunk(startMs: wallMs - durMs)
        }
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
        if Double(framesInChunk) >= chunkSeconds * target.sampleRate {
            finishChunk {}
        }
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

    private func finishChunk(_ done: @escaping () -> Void) {
        guard let url = fileURL else { done(); return }
        let frames = framesInChunk
        let chunk = Chunk(url: url, seq: seq, startMs: chunkStartMs,
                          durationMs: Int(Double(frames) / target.sampleRate * 1000), frames: frames,
                          peak: peak, writer: writer != nil ? "avassetwriter" : "avaudiofile")
        fileURL = nil
        if let writer, let input {
            self.writer = nil
            self.input = nil
            input.markAsFinished()
            writer.endSession(atSourceTime: CMTime(value: frames, timescale: Int32(target.sampleRate)))
            writer.finishWriting { [weak self] in
                guard let self else { return }
                self.queue.async {
                    if writer.status == .completed {
                        self.onChunk?(chunk)
                    } else {
                        self.onEvent?("writer_finish_failed", ["error": writer.error?.localizedDescription ?? "?", "seq": chunk.seq])
                    }
                    done()
                }
            }
        } else if fallback != nil {
            fallback = nil // closes the file
            onChunk?(chunk)
            done()
        } else {
            done()
        }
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
        var fed = false
        var err: NSError?
        let status = converter.convert(to: out, error: &err) { _, outStatus in
            if fed { outStatus.pointee = .noDataNow; return nil }
            fed = true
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
