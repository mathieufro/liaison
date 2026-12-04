// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCalls
import SwiftUI
import XCTest

@testable import Liaison

/// The call screen's snapshots: 1, 2, 4 and 9 people, a screen share, presenting, the
/// minimised strip and the iPad side panel, light and dark, default text size and AX5. Each
/// render must not be blank; with LIAISON_KIT_SNAPSHOT_DIR set
/// (TEST_RUNNER_LIAISON_KIT_SNAPSHOT_DIR on the xcodebuild line) they are written as PNGs
/// for review. The clock is pinned (the status line reads 4:07 on any machine).
@MainActor
final class CallScreenshotTests: XCTestCase {
    nonisolated private static let now = Date(timeIntervalSince1970: 1_780_000_000)
    nonisolated private static let phone = CGSize(width: 402, height: 874)
    nonisolated private static let pad = CGSize(width: 1180, height: 820)

    private struct Case {
        let name: String
        let call: CallSnapshot
        var presenting = false
        var panel: CallPanel?
        var size = CallScreenshotTests.phone
    }

    private static var cases: [Case] {
        [
            Case(name: "stage1", call: StubCalls.call(people: 1, now: now)),
            Case(name: "stage2", call: StubCalls.call(people: 2, now: now)),
            Case(name: "stage4", call: StubCalls.call(people: 4, now: now)),
            Case(name: "stage9", call: StubCalls.call(people: 9, now: now)),
            Case(name: "share", call: StubCalls.call(people: 4, sharing: true, now: now)),
            Case(name: "presenting", call: StubCalls.call(people: 3, presenting: true, now: now), presenting: true),
            Case(name: "ipad-people", call: StubCalls.call(people: 4, now: now), panel: .people, size: pad),
        ]
    }

    private func stageView(_ c: Case) -> some View {
        let stage = CallStageModel()
        stage.update(participants: c.call.participants, now: 0)
        stage.panel = c.panel
        return CallStageView(
            call: c.call, context: CallContext(title: c.call.title, group: true, ringable: []), stage: stage,
            flags: CallScreenFlags(presenting: c.presenting, canShare: true), now: Self.now, live: false)
    }

    /// The minimised strip above a stand-in screen.
    private var stripView: some View {
        VStack(spacing: 0) {
            CallMiniStrip(call: StubCalls.call(people: 3, now: Self.now), title: "Design review", now: Self.now)
            List { ForEach(0..<6) { i in Text(verbatim: "Conversation \(i + 1)") } }
        }
    }

    func testCallScreenSnapshots() throws {
        let dir = ProcessInfo.processInfo.environment["LIAISON_KIT_SNAPSHOT_DIR"]
        var shots: [(String, AnyView, CGSize)] = Self.cases.map { ("call-\($0.name)", AnyView(stageView($0)), $0.size) }
        shots.append(("call-minimised", AnyView(stripView), Self.phone))
        for (name, view, size) in shots {
            for config in RenderConfig.all {
                let image = Self.render(view, config: config, size: size)
                XCTAssertGreaterThan(RenderHarness.distinctColors(image), 8, "\(name) [\(config)] looks blank")
                if let dir {
                    let png = try XCTUnwrap(image.pngData())
                    try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(config).png"))
                }
            }
        }
    }

    /// The view at a fixed screen size in a real window (system materials included).
    static func render(_ view: AnyView, config: RenderConfig, size: CGSize) -> UIImage {
        let host = UIHostingController(rootView: AnyView(
            view.environment(\.dynamicTypeSize, config.typeSize).environment(\.colorScheme, config.scheme)))
        host.traitOverrides.preferredContentSizeCategory = config.contentSizeCategory
        host.overrideUserInterfaceStyle = config.scheme == .dark ? .dark : .light
        let frame = CGRect(origin: .zero, size: size)
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: frame)
        window.frame = frame
        window.overrideUserInterfaceStyle = host.overrideUserInterfaceStyle
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = frame
        host.view.layoutIfNeeded()
        RenderHarness.settle(0.4)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        let image = UIGraphicsImageRenderer(bounds: frame, format: format).image { _ in
            _ = window.drawHierarchy(in: frame, afterScreenUpdates: true)
        }
        window.isHidden = true
        return image
    }
}
