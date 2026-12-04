// SPDX-License-Identifier: FSL-1.1-ALv2
import Darwin
import QuartzCore
import SwiftUI
import UIKit

extension View {
    /// The scroll budget probe (S21), Debug builds started with `-LiaisonStubHitchProbe`
    /// only: a display link measures hitch time (each frame's lateness past its expected
    /// presentation) over the frames the list moves, and publishes the app's hitch ratio in
    /// ms per second as the accessibility value of `hitch-probe` (the wall-clock ratio, which
    /// also counts lateness the app did not cause, as `hitch-probe-wall`), for the UI tests.
    @ViewBuilder
    func hitchProbe() -> some View {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-LiaisonStubHitchProbe") {
            overlay(alignment: .topLeading) { HitchProbeView() }
        } else {
            self
        }
        #else
        self
        #endif
    }

    /// The measured fling, Debug builds started with `-LiaisonStubAutoFling` only. First the
    /// whole history is paged in (`loadAll`, true once every page is in), the list scrolled
    /// to its top and back down to the newest message, and the probe told it is ready; when the probe's schedule starts
    /// the fling (see `HitchProbeView`), the list's scroll view moves by itself for 10 s at
    /// 4,000 pt/s, one step a frame, toward older messages first and turning at either end of the loaded
    /// content, so the whole window measures rows coming on screen, never paging or a list
    /// stopped at its top.
    @ViewBuilder
    func hitchAutoFling(loadAll: @escaping @MainActor () async -> Bool) -> some View {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-LiaisonStubAutoFling") {
            modifier(HitchAutoFling(loadAll: loadAll))
        } else {
            self
        }
        #else
        self
        #endif
    }

    /// The probe's mutation check, Debug builds started with `-LiaisonStubHitchStall` only:
    /// each row that appears during the measured fling holds the main thread for 30 ms of
    /// work, the stall a slow row would cause, so a UI test proves the probe still counts a list that blocks scrolling.
    @ViewBuilder
    func hitchStall() -> some View {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-LiaisonStubHitchStall") {
            onAppear {
                HitchCount.appears += 1
                guard HitchFlingReport.flinging else { return }
                let until = CACurrentMediaTime() + 0.03
                while CACurrentMediaTime() < until {}
            }
        } else {
            self
        }
        #else
        self
        #endif
    }
}

#if DEBUG
extension Notification.Name {
    static let hitchAutoFlingReady = Notification.Name("LiaisonHitchAutoFlingReady")
    static let hitchAutoFlingStart = Notification.Name("LiaisonHitchAutoFlingStart")
}

/// EXPERIMENT counters (bodies, rows built, row appears, position changes, geometry writes).
@MainActor
enum HitchCount {
    static var bodies = 0, rows = 0, appears = 0, positions = 0, geometry = 0, pagingRows = 0
    static var snapshot: [Int] { [bodies, rows, appears, positions, geometry] }
}

/// What the auto fling did, for the probe to publish beside its figures.
@MainActor
enum HitchFlingReport {
    static var travelled: CGFloat = 0
    static var turns = 0
    static var preloadSeconds: Double = 0
    static var flinging = false
    static var loaded = false
}

private struct HitchAutoFling: ViewModifier {
    let loadAll: @MainActor () async -> Bool
    /// The list's scroll view, kept out of the view's state.
    @State private var driven = Driven()

    final class Driven { weak var scroll: UIScrollView? }
    func body(content: Content) -> some View {
        content
            .task { await preload() }
            .onReceive(NotificationCenter.default.publisher(for: .hitchAutoFlingStart)) { _ in
                Task { await fling() }
            }
    }

    /// Pages the whole history in, then scrolls the list to its top and back down to the
    /// newest message, so every row has been laid out once.
    @MainActor
    private func preload() async {
        let start = CACurrentMediaTime()
        // After the screen's own positioning at the newest message (up to 3 s).
        try? await Task.sleep(for: .seconds(4))
        guard let scroll = Self.listScrollView() else { return }
        driven.scroll = scroll
        // Every page in (the model's own paging, as the top row asks for it), then once up
        // to the top and back, so every row has been laid out once as a reader's scroll does.
        let rows0 = HitchCount.rows
        HitchFlingReport.loaded = await loadAll()
        HitchCount.pagingRows = HitchCount.rows - rows0
        try? await Task.sleep(for: .milliseconds(500))
        let up = HitchFlingDriver(scroll, speed: 6000, upward: true, measured: false)
        await up.run(seconds: 20) { _ in abs(scroll.contentOffset.y - up.top) < 1 }
        try? await Task.sleep(for: .milliseconds(500))
        let down = HitchFlingDriver(scroll, speed: 6000, upward: false, measured: false)
        await down.run(seconds: 15) { _ in abs(scroll.contentOffset.y - down.bottom) < 1 }
        try? await Task.sleep(for: .seconds(1))
        HitchFlingReport.preloadSeconds = CACurrentMediaTime() - start
        NotificationCenter.default.post(name: .hitchAutoFlingReady, object: nil)
    }

    /// Moves the list's own scroll view a step each frame, as UIKit's deceleration does after
    /// a finger's fling: no SwiftUI state is written (a `ScrollPosition` write a frame would
    /// redraw the whole screen, a cost the reader's fling never pays). The scroll view was
    /// found during the preload: walking the window's views takes frames of its own.
    @MainActor
    private func fling() async {
        guard let scroll = driven.scroll else { return }
        await HitchFlingDriver(scroll).run(seconds: 10)
    }

    @MainActor
    private static func listScrollView() -> UIScrollView? {
        UIApplication.shared.connectedScenes
            .compactMap { ($0 as? UIWindowScene)?.keyWindow }
            .first.flatMap(tallestScrollView)
    }

    @MainActor
    private static func tallestScrollView(in view: UIView) -> UIScrollView? {
        var best = view as? UIScrollView
        for sub in view.subviews {
            if let found = tallestScrollView(in: sub), found.contentSize.height > (best?.contentSize.height ?? 0) { best = found }
        }
        return best
    }
}

/// Moves a scroll view at a steady speed a step each display frame: the measured fling
/// (toward older messages first, turning at either end of the content), or a walk in one
/// direction until `done` says it has arrived.
@MainActor
private final class HitchFlingDriver: NSObject {
    private let scroll: UIScrollView
    private let speed: CGFloat
    private let measured: Bool
    private var direction: CGFloat
    private var done: @MainActor (UIScrollView) -> Bool = { _ in false }
    private var start: CFTimeInterval = 0
    private var last: CFTimeInterval = 0
    private var seconds: Double = 0
    private var finished: CheckedContinuation<Void, Never>?

    init(_ scroll: UIScrollView, speed: CGFloat = 4000, upward: Bool = true, measured: Bool = true) {
        self.scroll = scroll
        self.speed = speed
        self.measured = measured
        direction = upward ? -1 : 1
    }

    var top: CGFloat { -scroll.adjustedContentInset.top }
    var bottom: CGFloat { max(top, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height) }

    func run(seconds: Double, until done: @escaping @MainActor (UIScrollView) -> Bool = { _ in false }) async {
        self.seconds = seconds
        self.done = done
        if measured { HitchFlingReport.flinging = true }
        await withCheckedContinuation { continuation in
            finished = continuation
            let link = CADisplayLink(target: self, selector: #selector(step(_:)))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 60, preferred: 60)
            link.add(to: .main, forMode: .common)
        }
        if measured { HitchFlingReport.flinging = false }
    }

    @objc private func step(_ link: CADisplayLink) {
        if start == 0 { start = link.timestamp; last = link.timestamp; return }
        guard link.timestamp - start < seconds, !done(scroll) else {
            link.invalidate()
            finished?.resume()
            finished = nil
            return
        }
        if measured, ProcessInfo.processInfo.arguments.contains("-LiaisonStubFlingPause"),
           (4.0..<5.5).contains(link.timestamp - start) { last = link.timestamp; return }
        let y = scroll.contentOffset.y
        let next = y + direction * speed * (link.timestamp - last)
        last = link.timestamp
        let clamped = min(max(top, next), bottom)
        if clamped != next, measured {
            direction = -direction
            HitchFlingReport.turns += 1
        }
        if measured { HitchFlingReport.travelled += abs(clamped - y) }
        scroll.contentOffset.y = clamped
    }
}

@MainActor
final class HitchMonitor {
    private var link: CADisplayLink?
    private var lastTimestamp: CFTimeInterval = 0
    private var lastPublished: CFTimeInterval = 0
    private var lastCPU: Double = 0
    private(set) var hitchSeconds: Double = 0
    private(set) var wallHitchSeconds: Double = 0
    private(set) var elapsed: Double = 0
    /// The frames the app's hitch was counted on: (ms into the window, ms counted).
    private(set) var counted: [(at: Double, ms: Double, note: String)] = []
    private var lastCounts: [Int] = HitchCount.snapshot
    var onUpdate: (() -> Void)?

    /// Milliseconds of the app's hitch per second of measured time.
    var ratio: Double { elapsed > 0 ? hitchSeconds * 1000 / elapsed : 0 }
    /// Milliseconds of hitch per second by the wall clock alone, whoever caused it.
    var wallRatio: Double { elapsed > 0 ? wallHitchSeconds * 1000 / elapsed : 0 }

    /// CPU time the calling thread (the main thread: the display link runs there) has used.
    private static func threadCPU() -> Double { Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)) / 1e9 }

    func start() {
        guard link == nil else { return }
        let made = CADisplayLink(target: Target(self), selector: #selector(Target.tick(_:)))
        // A fixed 60 Hz: a ProMotion rate change is not a hitch.
        made.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 60, preferred: 60)
        made.add(to: .main, forMode: .common)
        link = made
    }

    func stop() {
        link?.invalidate()
        link = nil
    }

    func reset() {
        hitchSeconds = 0
        wallHitchSeconds = 0
        elapsed = 0
        lastTimestamp = 0
        counted = []
    }

    fileprivate func tick(_ link: CADisplayLink) {
        let cpu = Self.threadCPU()
        defer {
            lastCounts = HitchCount.snapshot
            lastTimestamp = link.timestamp
            lastCPU = cpu
        }
        guard lastTimestamp > 0 else { return }
        let interval = link.timestamp - lastTimestamp
        // Idle gaps (nothing to draw for a while) are not hitches: only count while frames flow.
        guard interval < 0.25 else { return }
        elapsed += interval
        // A frame that came later than one frame interval after the previous one missed
        // its vsync: the excess is hitch time (Apple's definition, as Instruments counts it).
        let frame = max(link.targetTimestamp - link.timestamp, 1.0 / 120)
        if interval > frame * 1.5 {
            let late = interval - frame
            wallHitchSeconds += late
            // The app's share: the main thread's own work past one frame's budget in that
            // interval (its CPU time, so the time a loaded machine kept the process, the
            // simulator or the render server off the CPU is not counted; the main thread's work
            // is what the list's layout, rows and decoding cost). Lateness the main thread did
            // not work through is the machine's, not the list's.
            let own = min(late, max(0, (cpu - lastCPU) - frame))
            hitchSeconds += own
            let now = HitchCount.snapshot
            let note = zip(now, lastCounts).map { String($0 - $1) }.joined(separator: ",")
            if own > 0 || late > 0.012 { counted.append((elapsed * 1000, own * 1000, String(format: "w%.0f/", late * 1000) + note)) }
        }
        // Publishing redraws the probe: twice a second keeps it off the measured frames.
        if link.timestamp - lastPublished > 0.5 {
            lastPublished = link.timestamp
            onUpdate?()
        }
    }

    @MainActor
    private final class Target: NSObject {
        weak var monitor: HitchMonitor?
        init(_ monitor: HitchMonitor) { self.monitor = monitor }
        @objc func tick(_ link: CADisplayLink) { monitor?.tick(link) }
    }
}

/// Live (`-LiaisonStubHitchProbe`): the ratio since the last tap on the probe, published twice a
/// second. Scheduled (`-LiaisonStubAutoFling`, or `-LiaisonStubHitchRest` for a measure at
/// rest only): the probe measures by itself, with no touch from the UI test, whose every
/// action makes the app snapshot its accessibility tree on the main thread (measured
/// 2026-12-04 on iPad: three fifths of the main thread's busy time while a test flung the
/// list, about 200 ms a press), work the probe would count as the list's; a tap on the 8 pt
/// probe also never landed on iPad, under the navigation bar.
/// With the fling: once the auto fling has paged the whole thread in and put it back at its
/// newest message, 5 s at rest, then the 10 s fling; it publishes the fling as `hitch-probe`,
/// the rest as `hitch-probe-idle` (the wall-clock ratios as `hitch-probe-wall` and
/// `hitch-probe-wall-idle`) and what the fling did as `hitch-probe-fling` ("<points travelled>
/// <turns> <paging-in s> <1 once every page is in>"). At rest only: 6 s after it appears (the thread positioned), 9 s at
/// rest, published as `hitch-probe` and `hitch-probe-wall`. Then it shows `hitch-probe-done`.
private struct HitchProbeView: View {
    @State private var monitor = HitchMonitor()
    @State private var value = "0"
    @State private var wall = "0"
    @State private var idle = "0"
    @State private var wallIdle = "0"
    @State private var flingDone = ""
    @State private var frames = ""
    @State private var done = false
    private static let arguments = ProcessInfo.processInfo.arguments
    private let flings = Self.arguments.contains("-LiaisonStubAutoFling")
    private let scheduled = Self.arguments.contains("-LiaisonStubAutoFling") || Self.arguments.contains("-LiaisonStubHitchRest")

    var body: some View {
        HStack(spacing: 0) {
            Button {
                monitor.reset()
                value = "0"
                wall = "0"
            } label: {
                Text(verbatim: value).font(.system(size: 6)).opacity(0.02)
            }
            .frame(width: 8, height: 8)
            .accessibilityLabel(Text(verbatim: value))
            .accessibilityValue(Text(verbatim: value))
            .accessibilityIdentifier("hitch-probe")
            figure(wall, "hitch-probe-wall")
            if flings {
                figure(idle, "hitch-probe-idle")
                figure(wallIdle, "hitch-probe-wall-idle")
                figure(flingDone, "hitch-probe-fling")
                figure(frames, "hitch-probe-frames")
            }
            if done { figure("done", "hitch-probe-done") }
        }
        .onAppear {
            if !scheduled {
                monitor.onUpdate = {
                    value = String(format: "%.2f", monitor.ratio)
                    wall = String(format: "%.2f", monitor.wallRatio)
                }
            }
            monitor.start()
        }
        .task {
            guard scheduled else { return }
            if flings {
                for await _ in NotificationCenter.default.notifications(named: .hitchAutoFlingReady) { break }
                monitor.reset()
                try? await Task.sleep(for: .seconds(5))
                let rest = (monitor.ratio, monitor.wallRatio)
                monitor.reset()
                NotificationCenter.default.post(name: .hitchAutoFlingStart, object: nil)
                try? await Task.sleep(for: .seconds(10.2))
                idle = String(format: "%.2f", rest.0)
                wallIdle = String(format: "%.2f", rest.1)
                flingDone = String(format: "%.0f %d %.1f %d", HitchFlingReport.travelled, HitchFlingReport.turns, HitchFlingReport.preloadSeconds, HitchFlingReport.loaded ? 1 : 0)
                frames = "P\(HitchCount.pagingRows) " + monitor.counted.map { String(format: "%.0f:%.1f:", $0.at, $0.ms) + $0.note }.joined(separator: " ")
            } else {
                try? await Task.sleep(for: .seconds(6))
                monitor.reset()
                try? await Task.sleep(for: .seconds(9))
            }
            value = String(format: "%.2f", monitor.ratio)
            wall = String(format: "%.2f", monitor.wallRatio)
            done = true
        }
        .onDisappear { monitor.stop() }
    }

    private func figure(_ text: String, _ id: String) -> some View {
        Text(verbatim: text).font(.system(size: 6)).opacity(0.02)
            .frame(width: 8, height: 8)
            .accessibilityLabel(Text(verbatim: text))
            .accessibilityIdentifier(id)
    }
}
#endif
