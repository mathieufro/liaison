// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// The performance budgets (S21, T2.12) on the stand-in core (`-LiaisonStub`, Debug builds).
/// Run only by the `LiaisonPerf` scheme (`bun scripts/native-perf.ts --ios`); the
/// `LiaisonUITests` scheme skips this class and the `Liaison` scheme never builds it.
///
/// Each test reports two kinds of figures: the platform's own (XCTest metrics in the result
/// bundle: launch duration, scroll signposts, memory) and the app's (`perf-probe`, Debug
/// only: time from process start to an interactive Home, physical footprint; the
/// conversation screen's `hitch-probe`: hitch time per second). The app's figures go to
/// `LIAISON_PERF_OUT` (a JSON file, set by the runner as `TEST_RUNNER_LIAISON_PERF_OUT`)
/// and to the log as `NATIVE_PERF {…}` lines. The tests assert that the measurement
/// happened, never a budget: the runner compares the numbers with S21 and says where they
/// were measured (a simulator's figures are indicative; the device walk's count).
@MainActor
final class NativePerfUITests: XCTestCase {
    nonisolated override func setUp() {
        continueAfterFailure = false
    }

    private func app(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-LiaisonPerfProbe", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// The probe's JSON, once `key` holds a number (nil after `timeout`).
    private func probe(_ app: XCUIApplication, waitingFor key: String, timeout: TimeInterval = 10) -> [String: Double]? {
        let probe = element(app, "perf-probe")
        guard probe.waitForExistence(timeout: timeout) else { return nil }
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if let data = (probe.value as? String)?.data(using: .utf8),
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let value = json[key] as? NSNumber, value.doubleValue > 0 {
                return json.compactMapValues { ($0 as? NSNumber)?.doubleValue }
            }
            Thread.sleep(forTimeInterval: 0.1)
        }
        return nil
    }

    /// Cold start to an interactive Home: the platform's launch duration (XCTest's launch
    /// metric, 5 launches) and the app's process-start-to-Home time on each of 5 more cold
    /// launches. The stand-in core answers at once from memory, which stands for the warm
    /// cache S21 names; the launch is cold (a new process), the file cache is not dropped.
    func testColdStartToHome() throws {
        let options = XCTMeasureOptions()
        options.iterationCount = 5
        measure(metrics: [XCTApplicationLaunchMetric(waitUntilResponsive: true)], options: options) {
            app().launch()
        }
        var samples: [Double] = []
        for _ in 0..<5 {
            let app = app()
            app.terminate()
            app.launch()
            let json = try XCTUnwrap(probe(app, waitingFor: "homeReadyMs"), "Home showed its rows")
            samples.append(json["homeReadyMs"] ?? -1)
        }
        record("coldStartToHome", ["homeReadyMs": samples])
    }

    /// The 500-message conversation, paged in, flung for 10 s by the app itself
    /// (`-LiaisonStubAutoFling`: the test touches nothing meanwhile, since every XCTest press
    /// or query makes the app snapshot its accessibility tree on the main thread), measured by
    /// the conversation screen's display-link probe (`hitch-probe`, the app's hitch ms per s;
    /// the idle ratio at rest first), then three flings under XCTest's scroll signposts (a
    /// device reports the hitch time ratio there; a simulator reports durations only).
    func testFiveHundredMessageFling() throws {
        let app = app(["-LiaisonStubOpen", "liaison://thread/t-long", "-LiaisonStubHitchProbe", "-LiaisonStubAutoFling"])
        app.launch()
        let list = element(app, "thread-screen")
        guard list.waitForExistence(timeout: 10), element(app, "message-long-499").waitForExistence(timeout: 10) else {
            throw XCTSkip("this build has no conversation screen with the 500-message stand-in thread (t-long)")
        }
        sleep(40)
        XCTAssertTrue(element(app, "hitch-probe-done").waitForExistence(timeout: 60), "the conversation screen's hitch probe finished")
        let fling = Double(element(app, "hitch-probe").label) ?? -1
        let idle = Double(element(app, "hitch-probe-idle").label) ?? -1
        let options = XCTMeasureOptions()
        options.iterationCount = 3
        measure(metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric], options: options) {
            list.swipeDown(velocity: .fast)
            list.swipeDown(velocity: .fast)
            list.swipeUp(velocity: .fast)
        }
        record("fiveHundredMessageFling", ["hitchMsPerS": [fling], "idleHitchMsPerS": [idle]])
    }

    /// Memory after the 20-screen walk (tabs, conversations, You's pages, a Home item, back
    /// each time): the app's physical footprint once the walk settles, and XCTest's memory
    /// metric over the walk (peak and delta, in the result bundle).
    func testMemoryAfterTwentyScreens() throws {
        let app = app()
        var visited = 0
        var missing: [String] = []
        let options = XCTMeasureOptions()
        options.iterationCount = 1
        // XCTest runs the block more than once; the walk changes the stand-in's state (rows
        // read, items opened), so each run starts from a new launch on Home and only the walk
        // itself is measured.
        options.invocationOptions = [.manuallyStart]
        measure(metrics: [XCTMemoryMetric(application: app)], options: options) {
            app.terminate()
            app.launch()
            XCTAssertNotNil(probe(app, waitingFor: "homeReadyMs"), "Home showed its rows")
            visited = 0
            missing = []
            startMeasuring()
            for step in Self.walk {
                if visit(app, step) { visited += 1 } else {
                    if missing.isEmpty { snapshot(app, "native-perf-walk-stuck-at-\(step)") }
                    missing.append(step)
                }
            }
        }
        sleep(3)
        let json = try XCTUnwrap(probe(app, waitingFor: "footprintMB"))
        record("memoryAfterTwentyScreens", ["footprintMB": [json["footprintMB"] ?? -1], "screens": [Double(visited)]], missing: missing)
    }

    /// The screen and its element tree where the walk first failed (kept in the result bundle).
    private func snapshot(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "\(name)-tree"
        tree.lifetime = .keepAlways
        add(tree)
        print("NATIVE_PERF_TREE \(name)\n\(app.debugDescription)")
    }

    /// Twenty screens per walk: each step opens one (a tab, a page, or back to the one before).
    static let walk = [
        "tab:threads", "thread-t-long", "back", "thread-t2", "back",
        "tab:work", "tab:search", "tab:you", "settings-about", "back",
        "settings-notifications", "back", "tab:home", "attention-a2", "back",
        "tab:threads", "thread-t3", "back", "tab:you", "tab:home",
    ]

    private static let tabLabels: [String: [String]] = [
        "home": ["Home"], "threads": ["Chats", "Threads", "Conversations"], "work": ["Work"], "search": ["Search"], "you": ["You"],
    ]

    private func visit(_ app: XCUIApplication, _ step: String) -> Bool {
        defer { Thread.sleep(forTimeInterval: 0.4) }
        if step == "back" {
            let back = app.navigationBars.buttons.element(boundBy: 0)
            guard back.waitForExistence(timeout: 3) else { return false }
            tapWhenSettled(back)
            return true
        }
        if step.hasPrefix("tab:") {
            let tab = String(step.dropFirst(4))
            // iPad: the tabs are the sidebar's rows.
            if app.sidebarMaxX != nil, let main = MainTab(rawValue: tab) {
                let row = app.tabItem(main, timeout: 3)
                guard row.exists else { return false }
                tapWhenSettled(row)
                if main == .search { return element(app, "search-screen").waitForExistence(timeout: 3) }
                return selected(row)
            }
            // On Search (iOS 26) the tab bar folds into one button, the tab Search was opened
            // from, beside the field, under the keyboard while the field is focused: a person
            // closes the keyboard (Close), then taps that button to get the tabs back.
            let labels = Self.tabLabels[tab] ?? []
            if !labels.contains(where: { app.tabBars.buttons[$0].exists }) {
                if app.keyboards.count > 0, app.buttons["Close"].exists {
                    tapWhenSettled(app.buttons["Close"])
                    _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 3)
                }
                let folded = app.tabBars.buttons.element(boundBy: 0)
                if folded.exists {
                    tapWhenSettled(folded)
                    _ = labels.contains { app.tabBars.buttons[$0].waitForExistence(timeout: 3) }
                }
            }
            for label in labels where app.tabBars.buttons[label].exists {
                let button = app.tabBars.buttons[label]
                tapWhenSettled(button)
                // Search's button folds away with the tab bar once its screen opens.
                if tab == "search" { return element(app, "search-screen").waitForExistence(timeout: 3) }
                return selected(button)
            }
            return false
        }
        let target = element(app, step)
        guard target.waitForExistence(timeout: 3) || scrollTo(app, target) else { return false }
        tapWhenSettled(target)
        return true
    }

    /// A row below or above the fold of a lazy list is not in the tree until it scrolls in.
    private func scrollTo(_ app: XCUIApplication, _ target: XCUIElement) -> Bool {
        let list = app.collectionViews.firstMatch.exists ? app.collectionViews.firstMatch : app.scrollViews.firstMatch
        let surface: XCUIElement = list.exists ? list : app
        // Slow swipes: a fast one flings past a row before the tree is read again.
        for _ in 0..<8 where !target.exists { surface.swipeUp(velocity: .slow) }
        for _ in 0..<12 where !target.exists { surface.swipeDown(velocity: .slow) }
        return target.exists
    }

    /// The tab took the selection (a tap that lands elsewhere is not a visited screen).
    private func selected(_ button: XCUIElement) -> Bool {
        let end = Date().addingTimeInterval(3)
        while !button.isSelected && Date() < end { Thread.sleep(forTimeInterval: 0.1) }
        return button.isSelected
    }

    /// Taps once the element is hittable (a push or pop may still be animating); an element
    /// that stays covered is tapped at its centre rather than failing the walk.
    private func tapWhenSettled(_ target: XCUIElement) {
        let end = Date().addingTimeInterval(3)
        while !target.isHittable && Date() < end { Thread.sleep(forTimeInterval: 0.1) }
        if target.isHittable { target.tap() } else { target.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
    }

    /// One test's figures: logged as `NATIVE_PERF {…}`, attached to the result, and merged
    /// into the runner's JSON file when it set one.
    private func record(_ test: String, _ values: [String: [Double]], missing: [String] = []) {
        var entry: [String: Any] = values
        entry["test"] = test
        if !missing.isEmpty { entry["missing"] = missing }
        guard let data = try? JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys]),
              let line = String(data: data, encoding: .utf8) else { return }
        print("NATIVE_PERF \(line)")
        let attachment = XCTAttachment(string: line)
        attachment.name = "native-perf-\(test)"
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let path = ProcessInfo.processInfo.environment["LIAISON_PERF_OUT"], !path.isEmpty else { return }
        let url = URL(fileURLWithPath: path).appendingPathComponent("native-perf-\(test).json")
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url)
    }
}
