// SPDX-License-Identifier: FSL-1.1-ALv2
import QuartzCore
import SwiftUI

extension View {
    /// The scroll budget probe (S21), Debug builds started with `-LiaisonStubHitchProbe`
    /// only: a display link measures hitch time (each frame's lateness past its expected
    /// presentation) over the frames the list moves, and publishes the hitch ratio in ms
    /// per second as the accessibility value of `hitch-probe`, for the fling UI test.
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
}

#if DEBUG
@MainActor
final class HitchMonitor {
    private var link: CADisplayLink?
    private var lastTimestamp: CFTimeInterval = 0
    private var lastPublished: CFTimeInterval = 0
    private(set) var hitchSeconds: Double = 0
    private(set) var elapsed: Double = 0
    var onUpdate: (() -> Void)?

    /// Milliseconds of hitch per second of measured time.
    var ratio: Double { elapsed > 0 ? hitchSeconds * 1000 / elapsed : 0 }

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
        elapsed = 0
        lastTimestamp = 0
    }

    fileprivate func tick(_ link: CADisplayLink) {
        defer {
            lastTimestamp = link.timestamp
        }
        guard lastTimestamp > 0 else { return }
        let interval = link.timestamp - lastTimestamp
        // Idle gaps (nothing to draw for a while) are not hitches: only count while frames flow.
        guard interval < 0.25 else { return }
        elapsed += interval
        // A frame that came later than one frame interval after the previous one missed
        // its vsync: the excess is hitch time (Apple's definition, as Instruments counts it).
        let frame = max(link.targetTimestamp - link.timestamp, 1.0 / 120)
        if interval > frame * 1.5 { hitchSeconds += interval - frame }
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

private struct HitchProbeView: View {
    @State private var monitor = HitchMonitor()
    @State private var value = "0"

    var body: some View {
        Button {
            monitor.reset()
            value = "0"
        } label: {
            Text(verbatim: value).font(.system(size: 6)).opacity(0.02)
        }
        .frame(width: 8, height: 8)
        .accessibilityLabel(Text(verbatim: value))
        .accessibilityValue(Text(verbatim: value))
        .accessibilityIdentifier("hitch-probe")
        .onAppear {
            monitor.onUpdate = { value = String(format: "%.2f", monitor.ratio) }
            monitor.start()
        }
        .onDisappear { monitor.stop() }
    }
}
#endif
