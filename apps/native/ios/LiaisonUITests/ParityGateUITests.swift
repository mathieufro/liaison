// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// The add-on parity gate's iOS harness (T6.4; apps/native/parity/README.md). It launches the
/// Debug app with the gate's launch arguments and waits for the app's own run to end: the app
/// signs in with the session, opens every view of the plan by its web link, reads each frame's
/// metrics and writes `Documents/parity/parity-gate.ndjson` (Liaison/Parity/ParityGateRun.swift).
///
/// The arguments come from the test runner's environment (`xcodebuild ... TEST_RUNNER_PARITY_SERVER=...`
/// reaches this process as `PARITY_SERVER`): `PARITY_SERVER`, `PARITY_SESSION`, `PARITY_PLAN`
/// and optionally `PARITY_ONLY`. Without them the test is skipped (not a gate run).
final class ParityGateUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func testEveryAddOnViewOfThePlan() throws {
        let env = ProcessInfo.processInfo.environment
        guard let server = env["PARITY_SERVER"], let session = env["PARITY_SESSION"], let plan = env["PARITY_PLAN"],
              !server.isEmpty, !session.isEmpty, !plan.isEmpty
        else { throw XCTSkip("no PARITY_SERVER/PARITY_SESSION/PARITY_PLAN: not a parity gate run") }
        let minutes = Double(env["PARITY_TIMEOUT_MIN"] ?? "") ?? 60

        // The system's own questions (notifications) must not sit over the app.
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
        if let only = env["PARITY_ONLY"], !only.isEmpty { app.launchArguments += ["-parityOnly", only] }
        app.launch()

        let status = app.descendants(matching: .any)["parity-gate-status"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 120), "the app started a gate run")
        let deadline = Date().addingTimeInterval(minutes * 60)
        var last = ""
        while Date() < deadline {
            // Never launched again: the session was spent on the first launch, and a crash is the finding.
            if app.state == .notRunning {
                last = "failed: the app quit or crashed during the run (last status: \(last))"
                break
            }
            last = status.exists ? status.label : last
            if last == "done" || last.hasPrefix("failed") { break }
            Thread.sleep(forTimeInterval: 15)
        }
        XCTAssertEqual(last, "done", "the run ended with: \(last)")
    }
}
