// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// Walk screenshots of native screens on a test box: the Debug app signs in through the parity
/// gate's launch arguments and opens each path of the plan by its web link (the gate's own run,
/// Liaison/Parity/ParityGateRun.swift); while a path is on screen this test saves a screenshot,
/// then it can tap on to screens that have no link (`WALK_TAPS`, `<name>=<id>>…>`); a step
/// `type:<id>:<text>` types into a field and `wait:<seconds>` waits (a key derivation).
///
/// A plan view with `holdMs` stays on screen (`holding i/n`): `WALK_HOLD_TAPS`
/// (`<name>@<i>=<id>>…`, `;`-separated) taps on from it, then saves `<name>`.
///
/// The values come from the test runner's environment (`TEST_RUNNER_WALK_SERVER=...` reaches
/// this process as `WALK_SERVER`): `WALK_SERVER`, `WALK_SESSION`, `WALK_PLAN` (a gate plan whose
/// views carry `path`), `WALK_OUT` (a host folder for the PNGs) and optionally `WALK_TAPS`.
/// Without them the test is skipped (not a walk).
final class WalkShotsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = true
    }

    private func save(_ app: XCUIApplication, _ out: String, _ name: String) {
        let png = app.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: out).appendingPathComponent("\(name).png"))
    }

    func testPlanPathsAndTaps() throws {
        let env = ProcessInfo.processInfo.environment
        guard let server = env["WALK_SERVER"], let session = env["WALK_SESSION"], let plan = env["WALK_PLAN"],
              let out = env["WALK_OUT"], !server.isEmpty, !session.isEmpty, !plan.isEmpty, !out.isEmpty
        else { throw XCTSkip("no WALK_SERVER/WALK_SESSION/WALK_PLAN/WALK_OUT: not a walk") }
        addUIInterruptionMonitor(withDescription: "system alert") { alert in
            for label in ["Don’t Allow", "Don't Allow", "Not Now", "OK"] where alert.buttons[label].exists {
                alert.buttons[label].tap()
                return true
            }
            return false
        }
        let app = XCUIApplication()
        app.launchArguments = ["-parityServer", server, "-paritySession", session, "-parityPlan", plan,
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let status = app.descendants(matching: .any)["parity-gate-status"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 120), "the app started a run")
        var shot = Set<String>()
        // Taps made while a held view is on screen: index -> (name, ids).
        var holdTaps: [String: (String, [String])] = [:]
        for spec in (env["WALK_HOLD_TAPS"] ?? "").split(separator: ";") {
            let parts = spec.split(separator: "=", maxSplits: 1)
            let head = parts.first?.split(separator: "@") ?? []
            guard parts.count == 2, head.count == 2 else { continue }
            holdTaps[String(head[1])] = (String(head[0]), parts[1].split(separator: ">").map(String.init))
        }
        let deadline = Date().addingTimeInterval(20 * 60)
        var last = ""
        while Date() < deadline, app.state != .notRunning {
            last = status.exists ? status.label : last
            if last.hasPrefix("running "), !shot.contains(last) {
                // The path is open; its screen settles (reads answered) before the picture.
                Thread.sleep(forTimeInterval: 6)
                let index = last.dropFirst("running ".count).split(separator: "/").first.map(String.init) ?? "0"
                save(app, out, "view-\(index)")
                shot.insert(last)
            }
            if last.hasPrefix("holding "), !shot.contains(last) {
                shot.insert(last)
                let index = last.dropFirst("holding ".count).split(separator: "/").first.map(String.init) ?? "0"
                if let (name, ids) = holdTaps[index] {
                    for id in ids {
                        let element = app.descendants(matching: .any)[id].firstMatch
                        if element.waitForExistence(timeout: 30) { element.tap() } else { XCTFail("\(name): no \(id)") }
                        Thread.sleep(forTimeInterval: 2)
                    }
                    Thread.sleep(forTimeInterval: 6)
                    save(app, out, name)
                }
            }
            if last == "done" || last.hasPrefix("failed") { break }
            Thread.sleep(forTimeInterval: 1)
        }
        XCTAssertEqual(last, "done", "the run ended with: \(last)")
        // Screens reached by taps: `name=id1>id2>…`, separated by `;`.
        for spec in (env["WALK_TAPS"] ?? "").split(separator: ";") {
            let parts = spec.split(separator: "=", maxSplits: 1)
            guard parts.count == 2 else { continue }
            for step in parts[1].split(separator: ">") {
                if step.hasPrefix("wait:") {
                    Thread.sleep(forTimeInterval: Double(step.dropFirst(5)) ?? 1)
                    continue
                }
                var id = String(step)
                var text: String?
                if step.hasPrefix("type:") {
                    let typed = step.dropFirst(5).split(separator: ":", maxSplits: 1)
                    id = String(typed.first ?? "")
                    text = typed.count > 1 ? String(typed[1]) : ""
                }
                let element = app.descendants(matching: .any)[id].firstMatch
                if element.waitForExistence(timeout: 20) {
                    element.tap()
                    if let text { element.typeText(text) }
                } else {
                    XCTFail("\(parts[0]): no \(id)")
                }
                Thread.sleep(forTimeInterval: 1.5)
            }
            Thread.sleep(forTimeInterval: 4)
            save(app, out, String(parts[0]))
        }
    }
}
