// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// A walk that crosses apps (share a file from Files or Photos into Liaison, open a file from
/// Liaison in another app): the Debug app signs in through the parity gate's launch arguments
/// (an empty plan), then the steps run in order. Values come from the test runner's environment
/// (`TEST_RUNNER_WALK_SERVER=...` reaches this process as `WALK_SERVER`): `WALK_SERVER`,
/// `WALK_SESSION`, `WALK_PLAN`, `WALK_OUT` (a host folder for the PNGs and screen texts) and
/// `WALK_STEPS`, `;`-separated:
///
/// - `app:<bundle id>` brings that app forward (`app:liaison` is the app under test);
/// - `tap:<id or label>`, `hold:<id or label>` (long press), `tapn:<n>:<id or label>` (the n-th match);
/// - `cell:<n>` taps the n-th cell or image; `tapxy:<x>:<y>` a point in screen fractions;
///   `swipe:up|down|left|right`; `wait:<seconds>`;
/// - `shot:<name>` saves a screenshot and the screen's text; `expect:<id or label>` fails when absent.
///
/// Without the values the test is skipped (not a walk).
final class CrossAppWalkUITests: XCTestCase {
    private var out = ""

    override func setUp() {
        // A missing control is recorded (a shot of the screen) and the walk goes on.
        continueAfterFailure = true
    }

    private func save(_ app: XCUIApplication, _ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: out).appendingPathComponent("\(name).png"))
        try? app.debugDescription.write(
            to: URL(fileURLWithPath: out).appendingPathComponent("\(name).ax.txt"), atomically: true, encoding: .utf8)
    }

    /// The n-th match of [key] (identifier, exact label, then label containing it), visible ones first:
    /// a menu or sheet often keeps a hidden twin of the control it shows.
    private func element(_ app: XCUIApplication, _ key: String, _ n: Int = 0) -> XCUIElement {
        let queries = [
            app.descendants(matching: .any).matching(identifier: key),
            app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", key)),
            app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", key)),
        ]
        for query in queries {
            let visible = query.allElementsBoundByIndex.filter { $0.exists && $0.isHittable }
            if visible.count > n { return visible[n] }
        }
        for query in queries where query.count > n { return query.element(boundBy: n) }
        return queries[2].element(boundBy: n)
    }

    /// Taps [e], at its centre when XCUITest calls it not hittable (an overlay it misjudges).
    private func tap(_ e: XCUIElement, hold: Bool = false) {
        if e.isHittable {
            if hold { e.press(forDuration: 1.2) } else { e.tap() }
        } else {
            let c = e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            if hold { c.press(forDuration: 1.2) } else { c.tap() }
        }
    }

    func testCrossAppSteps() throws {
        let env = ProcessInfo.processInfo.environment
        guard let server = env["WALK_SERVER"], let session = env["WALK_SESSION"], let plan = env["WALK_PLAN"],
              let out = env["WALK_OUT"], let steps = env["WALK_STEPS"], !server.isEmpty, !session.isEmpty, !out.isEmpty
        else { throw XCTSkip("no WALK_SERVER/WALK_SESSION/WALK_PLAN/WALK_OUT/WALK_STEPS: not a walk") }
        self.out = out
        let liaison = XCUIApplication()
        liaison.launchArguments = ["-parityServer", server, "-paritySession", session, "-parityPlan", plan,
                                   "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        liaison.launch()
        let status = liaison.descendants(matching: .any)["parity-gate-status"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 120), "the app started a run")
        var current = liaison
        for raw in steps.split(separator: ";").map(String.init) {
            let parts = raw.split(separator: ":", maxSplits: 1).map(String.init)
            let (verb, arg) = (parts[0], parts.count > 1 ? parts[1] : "")
            switch verb {
            case "app":
                current = arg == "liaison" ? liaison : XCUIApplication(bundleIdentifier: arg)
                if current.state == .notRunning { current.launch() } else { current.activate() }
            case "tap", "hold":
                let e = element(current, arg)
                guard e.waitForExistence(timeout: 15) else { XCTFail("no \(arg)"); save(current, "missing-\(arg.prefix(20))"); continue }
                tap(e, hold: verb == "hold")
            case "tapn":
                let p = arg.split(separator: ":", maxSplits: 1).map(String.init)
                let e = element(current, p[1], Int(p[0]) ?? 0)
                guard e.waitForExistence(timeout: 15) else { XCTFail("no \(arg)"); continue }
                tap(e)
            case "cell":
                let i = Int(arg) ?? 0
                let cells = current.cells
                let e = cells.count > i ? cells.element(boundBy: i) : current.images.element(boundBy: i)
                guard e.waitForExistence(timeout: 15) else { XCTFail("no cell \(i)"); continue }
                tap(e)
            case "swipe":
                switch arg {
                case "down": current.swipeDown()
                case "left": current.swipeLeft()
                case "right": current.swipeRight()
                default: current.swipeUp()
                }
            case "tapxy":
                // A point in screen fractions, e.g. `tapxy:0.5:0.1` (closes a menu by tapping beside it).
                let p = arg.split(separator: ":").compactMap { Double($0) }
                if p.count == 2 { current.coordinate(withNormalizedOffset: CGVector(dx: p[0], dy: p[1])).tap() }
            case "wait":
                Thread.sleep(forTimeInterval: Double(arg) ?? 1)
            case "shot":
                save(current, arg)
            case "expect":
                XCTAssertTrue(element(current, arg).waitForExistence(timeout: 15), "expected \(arg)")
            default:
                XCTFail("unknown step \(raw)")
            }
        }
    }
}
