// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

extension View {
    /// The performance budget probe (S21 harness, T2.12), Debug builds started with
    /// `-LiaisonPerfProbe` only: a tiny element `perf-probe` whose accessibility value is
    /// `{"homeReadyMs":…,"footprintMB":…}`. `homeReadyMs`: from the process start to the
    /// first frame after Home's rows reached the model (cold start to an interactive Home);
    /// `footprintMB`: the app's physical footprint (what iOS's memory limit counts), read
    /// once a second. Nothing of it exists in Release builds.
    func perfProbe(_ model: AppModel) -> some View {
        #if DEBUG
        modifier(PerfProbeModifier(model: model, enabled: ProcessInfo.processInfo.arguments.contains("-LiaisonPerfProbe")))
        #else
        self
        #endif
    }
}

#if DEBUG
private struct PerfProbeModifier: ViewModifier {
    let model: AppModel
    let enabled: Bool
    @State private var homeReadyMs: Int?
    @State private var footprintMB: Double = 0

    func body(content: Content) -> some View {
        if enabled {
            content
                .overlay(alignment: .bottomLeading) {
                    Color.clear
                        .frame(width: 2, height: 2)
                        .accessibilityElement()
                        .accessibilityIdentifier("perf-probe")
                        .accessibilityValue(value)
                        .allowsHitTesting(false)
                }
                .onChange(of: homeShowsRows, initial: true) { _, shows in
                    guard shows, homeReadyMs == nil else { return }
                    // The rows are in the model; the next two main-queue turns are past the
                    // transaction that lays them out and commits the frame.
                    DispatchQueue.main.async {
                        DispatchQueue.main.async { homeReadyMs = PerfClock.msSinceProcessStart() }
                    }
                }
                .task {
                    while !Task.isCancelled {
                        footprintMB = PerfClock.footprintMB()
                        try? await Task.sleep(for: .seconds(1))
                    }
                }
        } else {
            content
        }
    }

    private var homeShowsRows: Bool {
        if case .signedIn = model.phase { return model.selectedTab == .home && !model.attention.rows.isEmpty }
        return false
    }

    private var value: String {
        let home = homeReadyMs.map(String.init) ?? "null"
        return #"{"homeReadyMs":\#(home),"footprintMB":\#(String(format: "%.1f", footprintMB))}"#
    }
}

enum PerfClock {
    /// Milliseconds since this process started (the kernel's start time of the process).
    static func msSinceProcessStart() -> Int {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0 else { return -1 }
        let start = info.kp_proc.p_starttime
        let started = Double(start.tv_sec) + Double(start.tv_usec) / 1_000_000
        return Int((Date().timeIntervalSince1970 - started) * 1000)
    }

    /// The physical footprint in MB (`task_vm_info.phys_footprint`, Xcode's memory gauge).
    static func footprintMB() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        guard result == KERN_SUCCESS else { return -1 }
        return Double(info.phys_footprint) / 1_048_576
    }
}
#endif
