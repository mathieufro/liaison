// SPDX-License-Identifier: FSL-1.1-ALv2
import CryptoKit
import XCTest

/// Walk screenshots of native screens on a test box: the Debug app signs in through the parity
/// gate's launch arguments and opens each path of the plan by its web link (the gate's own run,
/// Liaison/Parity/ParityGateRun.swift); while a path is on screen this test saves a screenshot,
/// then it can tap on to screens that have no link (`WALK_TAPS`, `<name>=<id>>…>`); a step
/// `type:<id>:<text>` types into a field and `wait:<seconds>` waits (a key derivation).
///
/// A plan view with `holdMs` stays on screen (`holding i/n`): `WALK_HOLD_TAPS`
/// (`<name>@<i>=<step>>…`, `;`-separated, the steps of `WALK_TAPS`) goes on from it, then saves `<name>`.
///
/// The values come from the test runner's environment (`TEST_RUNNER_WALK_SERVER=...` reaches
/// this process as `WALK_SERVER`): `WALK_SERVER`, `WALK_SESSION`, `WALK_PLAN` (a gate plan whose
/// views carry `path`), `WALK_OUT` (a host folder for the PNGs) and optionally `WALK_TAPS`.
/// Without them the test is skipped (not a walk).
final class WalkShotsUITests: XCTestCase {
    /// How long the app keeps each settled view on screen (`settled i/n`): longer than one poll of
    /// the status label plus a screenshot, so no view is missed or shot as the next one.
    static let dwellMs = 4_000

    override func setUp() {
        continueAfterFailure = true
    }

    private func save(_ app: XCUIApplication, _ out: String, _ name: String) {
        let png = app.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: out).appendingPathComponent("\(name).png"))
        // The screen's text too: what a password sheet says, where a picture shows only dots.
        try? app.debugDescription.write(
            to: URL(fileURLWithPath: out).appendingPathComponent("\(name).ax.txt"), atomically: true, encoding: .utf8)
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
                               "-parityWalkDwellMs", "\(Self.dwellMs)", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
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
            if last.hasPrefix("settled "), !shot.contains(last) {
                // View i is open and its calls answered; the app keeps it on screen for the dwell
                // (`-parityWalkDwellMs`), so this picture is of view i, never of the one after it.
                let index = last.dropFirst("settled ".count).split(separator: "/").first.map(String.init) ?? "0"
                save(app, out, "view-\(index)")
                shot.insert(last)
            }
            if last.hasPrefix("holding "), !shot.contains(last) {
                shot.insert(last)
                let index = last.dropFirst("holding ".count).split(separator: "/").first.map(String.init) ?? "0"
                if let (name, ids) = holdTaps[index] {
                    // The same steps as WALK_TAPS (type, wait, mail, shot), from the held view.
                    runTaps(app, out, "\(name)=\(ids.joined(separator: ">"))", mail: env["WALK_MAIL"])
                }
            }
            if last == "done" || last.hasPrefix("failed") { break }
            Thread.sleep(forTimeInterval: 1)
        }
        XCTAssertEqual(last, "done", "the run ended with: \(last)")
        // Screens reached by taps: `name=id1>id2>…`, separated by `;`.
        runTaps(app, out, env["WALK_TAPS"] ?? "", mail: env["WALK_MAIL"])
    }

    /// The signed-out flows (join from an invitation, forgot password, the admins' two-step gate):
    /// the app starts on its own sign-in screen, no session given, and `WALK_SIGNED_OUT_TAPS`
    /// (same syntax as `WALK_TAPS`) drives it. Run on a fresh simulator.
    func testSignedOutTaps() throws {
        let env = ProcessInfo.processInfo.environment
        guard let out = env["WALK_OUT"], let taps = env["WALK_SIGNED_OUT_TAPS"], !out.isEmpty, !taps.isEmpty
        else { throw XCTSkip("no WALK_OUT/WALK_SIGNED_OUT_TAPS: not a walk") }
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        Thread.sleep(forTimeInterval: 3)
        runTaps(app, out, taps, mail: env["WALK_MAIL"])
    }

    /// `name=step>step;…`: a step taps an element by identifier (scrolled to when below the
    /// fold), `type:<id>:<text>` types, `wait:<s>` waits, `shot:<name>` saves the screen part way, `url:<link>` hands
    /// the app a link, `system:<label>` answers a system prompt, and `mail:<id>:<to>:link|code` types
    /// the newest mail to `<to>`'s link (one carrying `token=`) or six-digit code, read from the
    /// box's mail sink (`WALK_MAIL`, its Mailpit API origin over the tunnel), and `totp:<id>:<base32>` types the
    /// authenticator code of the moment for that secret.
    private func runTaps(_ app: XCUIApplication, _ out: String, _ spec: String, mail: String?) {
        for spec in spec.split(separator: ";") {
            let parts = spec.split(separator: "=", maxSplits: 1)
            guard parts.count == 2 else { continue }
            for step in parts[1].split(separator: ">") {
                if step.hasPrefix("wait:") {
                    Thread.sleep(forTimeInterval: Double(step.dropFirst(5)) ?? 1)
                    continue
                }
                if step.hasPrefix("shot:") {
                    save(app, out, String(step.dropFirst(5)))
                    continue
                }
                if step.hasPrefix("url:") {
                    // A link handed to the app by the system (a `liaison://` link from another app).
                    if let url = URL(string: String(step.dropFirst(4))) { app.open(url) } else { XCTFail("\(parts[0]): bad \(step)") }
                    continue
                }
                if step.hasPrefix("system:") {
                    // A system prompt over the app ("Open in Liaison?"): its button by label, when the
                    // system asks at all (a link the app opens itself goes straight through).
                    let button = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons[String(step.dropFirst(7))]
                    if button.waitForExistence(timeout: 8) { button.tap() }
                    continue
                }
                var id = String(step)
                var text: String?
                if step.hasPrefix("type:") {
                    let typed = step.dropFirst(5).split(separator: ":", maxSplits: 1)
                    id = String(typed.first ?? "")
                    text = typed.count > 1 ? String(typed[1]) : ""
                } else if step.hasPrefix("totp:") {
                    // `totp:<id>:<base32 secret>`: types the authenticator code of this moment.
                    let t = step.dropFirst(5).split(separator: ":", maxSplits: 1).map(String.init)
                    guard t.count == 2, let code = totpCode(t[1]) else {
                        XCTFail("\(parts[0]): bad \(step)")
                        continue
                    }
                    id = t[0]
                    text = code
                } else if step.hasPrefix("mail:") {
                    let m = step.dropFirst(5).split(separator: ":").map(String.init)
                    guard m.count == 3, let found = mailValue(mail, to: m[1], kind: m[2]) else {
                        XCTFail("\(parts[0]): no mail value for \(step)")
                        continue
                    }
                    id = m[0]
                    text = found
                }
                let element = app.descendants(matching: .any)[id].firstMatch
                // A row of a lazy list far below the fold is not in the tree until scrolled near.
                var found = element.waitForExistence(timeout: 20)
                var reach = 0
                while !found && reach < 8 {
                    app.swipeUp(); reach += 1
                    found = element.waitForExistence(timeout: 2)
                }
                if found {
                    // A field under the keyboard: put the keyboard away before scrolling (a swipe in a
                    // list can unload the row the query found).
                    if !element.isHittable, app.keyboards.firstMatch.exists {
                        for key in ["Return", "return", "Done", "done", "Go"] where app.keyboards.buttons[key].exists {
                            app.keyboards.buttons[key].tap()
                            break
                        }
                        Thread.sleep(forTimeInterval: 1)
                    }
                    var swipes = 0
                    while element.exists && (!element.isHittable || underTabBar(app, element)) && swipes < 5 {
                        app.swipeUp(); swipes += 1
                    }
                    guard element.waitForExistence(timeout: 5) else {
                        XCTFail("\(parts[0]): \(id) went away while scrolling to it")
                        continue
                    }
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

    /// A row behind the floating tab bar at the foot of the screen counts as hittable (the bar is
    /// glass over the list), but a tap there lands on the bar: scroll it clear first.
    private func underTabBar(_ app: XCUIApplication, _ element: XCUIElement) -> Bool {
        let bar = app.tabBars.firstMatch
        guard bar.exists else { return false }
        let barFrame = bar.frame
        guard barFrame.minY > app.frame.midY else { return false }
        return element.frame.midY > barFrame.minY - 8
    }

    /// RFC 6238 code (SHA-1, 6 digits, 30 s) for a base32 secret, as an authenticator app shows it.
    private func totpCode(_ secret: String, at date: Date = Date()) -> String? {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
        var bits = 0, value = 0
        var key = [UInt8]()
        for ch in secret.uppercased() where ch != "=" {
            guard let v = alphabet.firstIndex(of: ch) else { return nil }
            value = (value << 5) | v; bits += 5
            if bits >= 8 { key.append(UInt8((value >> (bits - 8)) & 0xFF)); bits -= 8 }
        }
        var counter = UInt64(date.timeIntervalSince1970 / 30).bigEndian
        let message = Data(bytes: &counter, count: 8)
        let mac = Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: SymmetricKey(data: key)))
        let offset = Int(mac[19] & 0x0F)
        let number = (UInt32(mac[offset] & 0x7F) << 24) | (UInt32(mac[offset + 1]) << 16)
            | (UInt32(mac[offset + 2]) << 8) | UInt32(mac[offset + 3])
        return String(format: "%06d", number % 1_000_000)
    }

    /// The newest sink mail to `to`: its link carrying `token=` (`link`) or its six-digit code.
    private func mailValue(_ origin: String?, to: String, kind: String) -> String? {
        guard let origin, let list = URL(string: "\(origin)/api/v1/search?query=to:\(to)&limit=1") else { return nil }
        func json(_ url: URL) -> [String: Any]? {
            guard let data = try? Data(contentsOf: url) else { return nil }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        for _ in 0..<10 {
            if let id = ((json(list)?["messages"] as? [[String: Any]])?.first?["ID"] as? String),
               let url = URL(string: "\(origin)/api/v1/message/\(id)"),
               let body = json(url)?["Text"] as? String {
                let pattern = kind == "code" ? #"\b\d{6}\b"# : #"https?://[^\s\]\)>"]*token=[^\s\]\)>"]+"#
                if let r = body.range(of: pattern, options: .regularExpression) { return String(body[r]) }
            }
            Thread.sleep(forTimeInterval: 3)
        }
        return nil
    }
}
