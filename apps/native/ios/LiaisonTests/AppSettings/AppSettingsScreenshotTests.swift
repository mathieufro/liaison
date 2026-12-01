// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest

@testable import Liaison

/// Every P4 settings section on the stand-in server, light and dark, default text size and
/// AX5, plus the apps list and the reveal-once sheet. Each render must not be blank; with
/// LIAISON_KIT_SNAPSHOT_DIR set they are written as PNGs for review. Dates are pinned (the
/// fixtures carry their own; nothing reads the machine's zone).
@MainActor
final class AppSettingsScreenshotTests: XCTestCase {
    private static let phone = CGSize(width: 402, height: 874)

    private func sectionView(_ app: String, _ id: String, offline: Bool = false) -> AnyView {
        let stub = StubAppSettingsService()
        let model = AppSettingsPageModel(app: app, service: stub, isOffline: { offline })
        model.now = { Date(timeIntervalSince1970: 1_796_104_800) } // 2026-12-01T06:00:00Z
        let section = StubAppSettingsService.sections(app: app).first { $0.id == id }!
        return AnyView(NavigationStack {
            AppSettingsSectionScreen(model: model, section: section)
                .task { await model.load() }
        })
    }

    func testSectionSnapshots() throws {
        let dir = ProcessInfo.processInfo.environment["LIAISON_KIT_SNAPSHOT_DIR"]
        var shots: [(String, AnyView)] = []
        for app in ["tickets", "mail", "calendar", "projects"] {
            for s in StubAppSettingsService.sections(app: app) { shots.append(("settings-\(app)-\(s.id)", sectionView(app, s.id))) }
        }
        shots.append(("settings-tickets-signature-offline", sectionView("tickets", "signature", offline: true)))
        shots.append(("settings-apps", AnyView(NavigationStack {
            AppSettingsAppsScreen(makeService: { StubAppSettingsService() }, isOffline: { false })
        })))
        shots.append(("settings-tickets-page", AnyView(NavigationStack {
            AppSettingsPageScreen(model: AppSettingsPageModel(app: "tickets", service: StubAppSettingsService()))
        })))
        shots.append(("settings-reveal-once", AnyView(
            RevealOnceSheet(secrets: ["LSK7QW2MX4PZ9TR3VB8N"], id: "reveal") {})))
        for (name, view) in shots {
            for config in RenderConfig.all {
                let image = CallScreenshotTests.render(view, config: config, size: Self.phone)
                XCTAssertGreaterThan(RenderHarness.distinctColors(image), 8, "\(name) [\(config)] looks blank")
                if let dir {
                    let png = try XCTUnwrap(image.pngData())
                    try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(config).png"))
                }
            }
        }
    }
}
