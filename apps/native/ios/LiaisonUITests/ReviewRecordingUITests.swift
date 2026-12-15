// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// A screen recording's script: the app walked at a person's pace, from the sign-in screen through
/// the main features to account deletion, against a real workspace, so a screen capture of the
/// device (taken by the caller) shows a reviewer what the app does. Nothing is asserted beyond
/// "the scene could be shown": a scene whose screen is missing is logged as skipped and the walk
/// goes on from the tab bar.
///
/// Values come from the test runner's environment (`TEST_RUNNER_REVIEW_X=...` reaches this
/// process as `REVIEW_X`). Without `REVIEW_WORKSPACE`, `REVIEW_EMAIL` and `REVIEW_PASSWORD` the
/// test is skipped (not a recording).
///
/// - `REVIEW_WORKSPACE`: the Liaison Cloud workspace name typed on the password screen, or a
///   server address (`https://…`) for a self-hosted server.
/// - `REVIEW_EMAIL`, `REVIEW_PASSWORD`: the account the walk signs in with.
/// - `REVIEW_DELETE_EMAIL`, `REVIEW_DELETE_PASSWORD` (defaults to `REVIEW_PASSWORD`): a second,
///   disposable account. The walk signs in with it for the scenes that write (a direct message, a
///   call) and deletes it at the end. Without it those scenes and the deletion are skipped and
///   the deletion screen is only shown.
/// - `REVIEW_AGENT`: the label (or part of it) of the agent conversation to ask; `REVIEW_AGENT_PROMPT`
///   the request typed to it. The approval it raises is shown, then declined (nothing is sent).
/// - `REVIEW_DM_TO`: the teammate searched for in New message; `REVIEW_DM_TEXT`: the message.
/// - `REVIEW_SCENES`: a comma list of scene names to run (all when empty), for rehearsals.
/// - `REVIEW_PACE`: a multiplier on every pause (1 by default).
/// - `REVIEW_ATTACH=1`: the test does not launch the app; it prints `REVIEW-SCENE <t> begin attach` and
///   waits for the caller to start it (English: `-AppleLanguages (en) -AppleLocale en_US`).
///
/// Each scene prints `REVIEW-SCENE <unix seconds> begin|ok|skipped <name> [reason]` so the caller
/// can line the recording up with the script, and attaches a screenshot to the result bundle.
final class ReviewRecordingUITests: XCTestCase {
    private var env: [String: String] { ProcessInfo.processInfo.environment }
    private var app: XCUIApplication!
    private var pace: Double = 1

    override func setUp() {
        continueAfterFailure = true
    }

    func testReviewRecording() throws {
        guard let workspace = env["REVIEW_WORKSPACE"], let email = env["REVIEW_EMAIL"], let password = env["REVIEW_PASSWORD"],
              !workspace.isEmpty, !email.isEmpty, !password.isEmpty
        else { throw XCTSkip("no REVIEW_WORKSPACE/REVIEW_EMAIL/REVIEW_PASSWORD: not a recording") }
        pace = Double(env["REVIEW_PACE"] ?? "") ?? 1
        let only = Set((env["REVIEW_SCENES"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) })
        let deleteEmail = env["REVIEW_DELETE_EMAIL"] ?? ""
        let deletePassword = env["REVIEW_DELETE_PASSWORD"].flatMap { $0.isEmpty ? nil : $0 } ?? password

        addUIInterruptionMonitor(withDescription: "system alert") { alert in
            // Permission prompts the walk does not need are declined; the microphone is allowed
            // (the call scene). The call scene answers its own prompt first when it can.
            for label in ["Allow", "Allow While Using App", "Not Now", "Don’t Allow", "Don't Allow", "OK"] where alert.buttons[label].exists {
                alert.buttons[label].tap()
                return true
            }
            return false
        }

        if env["REVIEW_ATTACH"] == "1" {
            // The caller starts the app itself (`devicectl device process launch`) when it reads this
            // line, for a device where XCTest's own launch is refused; the test drives it once in front.
            app = XCUIApplication(bundleIdentifier: "sh.liaison.mobile")
            mark("attach", "begin")
            guard app.wait(for: .runningForeground, timeout: 120) else { throw XCTSkip("the app was not started") }
        } else {
            app = XCUIApplication()
            app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
            app.launch()
        }
        // Pre-roll (not part of the story): a leftover session from an earlier run is signed out.
        signOutEverywhere()
        mark("ready", "begin")

        let scenes: [(String, () throws -> Void)] = [
            ("sign-in", { try self.signIn(workspace: workspace, email: email, password: password) }),
            ("home", { try self.homeScene() }),
            ("notification", { try self.notificationScene() }),
            ("threads", { try self.threadsScene() }),
            ("agent", { try self.agentScene() }),
            ("tickets", { try self.workScene("work-tickets", open: "ticket-") }),
            ("projects", { try self.workScene("work-projects", open: "project-row.") }),
            ("mail", { try self.workScene("work-mail", open: "mail.row.") }),
            ("calendar", { try self.workScene("work-calendar", open: nil) }),
            ("knowledge", { try self.workScene("work.row.knowledge", open: "knowledge.home.recent.") }),
            ("add-ons", { try self.addOnsScene() }),
            ("settings", { try self.settingsScene() }),
            ("sign-out", { try self.signOutScene() }),
            ("second-account", {
                guard !deleteEmail.isEmpty else { throw Skip("no REVIEW_DELETE_EMAIL") }
                try self.signIn(workspace: workspace, email: deleteEmail, password: deletePassword)
            }),
            ("direct-message", {
                guard !deleteEmail.isEmpty else { throw Skip("no REVIEW_DELETE_EMAIL") }
                try self.directMessageScene()
            }),
            ("call", {
                guard !deleteEmail.isEmpty else { throw Skip("no REVIEW_DELETE_EMAIL") }
                try self.callScene()
            }),
            ("account-deletion", {
                guard !deleteEmail.isEmpty else { throw Skip("no REVIEW_DELETE_EMAIL") }
                try self.deletionScene(password: deletePassword)
            }),
        ]
        for (name, run) in scenes where only.isEmpty || only.contains(name) {
            mark(name, "begin")
            do {
                try run()
                mark(name, "ok")
            } catch let skip as Skip {
                mark(name, "skipped", skip.reason)
                recover()
            } catch {
                mark(name, "skipped", "\(error)")
                recover()
            }
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = name
            shot.lifetime = .keepAlways
            add(shot)
        }
        mark("end", "ok")
    }

    /// Rehearsal driver: one batch of steps against the app already running on the device (started by
    /// the caller), then the screen's element tree printed between `REVIEW-TREE-BEGIN`/`-END`. Used to walk
    /// each scene by hand, a screenshot after every step, before the scenes above are trusted.
    /// `REVIEW_STEPS` (`;`-separated): `tap:<id>`, `label:<text>` (a button or cell with that label),
    /// `type:<id>:<text>`, `secret:<id>:<ENV>` (types the value of that environment variable),
    /// `tab:<label>`, `back`, `swipe:up|down`, `wait:<s>`, `home`, `sys:<button>` (a system alert's button).
    func testStep() throws {
        guard let steps = env["REVIEW_STEPS"] else { throw XCTSkip("no REVIEW_STEPS: not a rehearsal step") }
        app = XCUIApplication(bundleIdentifier: env["REVIEW_BUNDLE"] ?? "sh.liaison.mobile")
        for step in steps.split(separator: ";").map(String.init) where !step.isEmpty {
            let parts = step.split(separator: ":", maxSplits: 2).map(String.init)
            print("REVIEW-STEP \(step.hasPrefix("secret:") ? "secret:\(parts[1])" : step)")
            switch parts[0] {
            case "tap":
                let e = element(parts[1])
                if e.waitForExistence(timeout: 10) { e.tap() } else { print("REVIEW-STEP-MISSING \(parts[1])") }
            case "label":
                let e = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", parts[1])).firstMatch
                if e.waitForExistence(timeout: 10) { e.tap() } else { print("REVIEW-STEP-MISSING label \(parts[1])") }
            case "type", "secret":
                let e = element(parts[1])
                guard parts.count == 3, e.waitForExistence(timeout: 10) else { print("REVIEW-STEP-MISSING \(parts[1])"); continue }
                e.tap()
                e.typeText(parts[0] == "secret" ? (env[parts[2]] ?? "") : parts[2])
            case "tab": try? tab("tab-\(parts[1].lowercased())", parts[1])
            case "back": back()
            case "swipe": if parts[1] == "up" { app.swipeUp() } else { app.swipeDown() }
            case "wait": Thread.sleep(forTimeInterval: Double(parts[1]) ?? 1)
            case "home": XCUIDevice.shared.press(.home)
            case "sys":
                let b = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons[parts[1]]
                if b.waitForExistence(timeout: 10) { b.tap() } else { print("REVIEW-STEP-MISSING system \(parts[1])") }
            default: print("REVIEW-STEP-UNKNOWN \(step)")
            }
            Thread.sleep(forTimeInterval: 1)
        }
        print("REVIEW-TREE-BEGIN")
        print(app.state == .runningForeground ? app.debugDescription : "app not in front (state \(app.state.rawValue))")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        if springboard.alerts.firstMatch.exists {
            let alert = springboard.alerts.firstMatch
            print("SPRINGBOARD ALERT: \(alert.label) buttons: \(alert.buttons.allElementsBoundByIndex.map { $0.label })")
        }
        print("REVIEW-TREE-END")
    }

    // MARK: scenes

    private func signIn(workspace: String, email: String, password: String) throws {
        let page = element("onboarding-cloud")
        let usePassword = element("onboarding-use-password")
        guard usePassword.waitForExistence(timeout: 30) else { throw Skip("no sign-in screen") }
        pause(page.exists ? 3 : 2)
        if workspace.hasPrefix("http") {
            try tap("onboarding-self-hosted")
            try type("onboarding-address-input", workspace)
            try tap("onboarding-connect")
            try tap("onboarding-use-password", timeout: 30)
        } else {
            usePassword.tap()
            pause(1.5)
            // After a sign-out the app remembers the workspace and asks only for email and password.
            if element("onboarding-workspace").waitForExistence(timeout: 4) { try type("onboarding-workspace", workspace) }
        }
        try type("onboarding-email", email)
        try type("onboarding-password-input", password, secret: true)
        pause(1)
        try tap("onboarding-sign-in-password")
        guard app.tabBars.firstMatch.waitForExistence(timeout: 60) || element("shell").waitForExistence(timeout: 5)
        else { throw Skip("not signed in") }
        dismissSavePassword()
        pause(3)
    }

    private func homeScene() throws {
        try tab("tab-home", "Home")
        _ = element("home-list").waitForExistence(timeout: 20)
        pause(3)
        // A fresh install offers notifications on Home: accept them, so the next scene can show one.
        let offer = element("push-offer-allow")
        if offer.waitForExistence(timeout: 5) {
            offer.tap()
            let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons.matching(identifier: "Allow").firstMatch
            if allow.waitForExistence(timeout: 10) { pause(1.5); allow.tap() }
            pause(2)
        }
        scrollSlowly(times: 2)
        // The decision queue: every approval waiting for this person.
        let all = element("home-decisions-all")
        if all.exists || scrollTo(all) {
            all.tap()
            pause(4)
            back()
        }
        scrollSlowly(times: 1, up: false)
        pause(2)
    }

    /// A real push on the home screen: the app goes to the background, the recorder (run.ts) sends a
    /// direct message from the second reviewer account when it sees `send push`, and the banner opens it.
    private func notificationScene() throws {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCUIDevice.shared.press(.home)
        pause(2)
        mark("push", "send")
        // The banner is SpringBoard's short-look view; its text is the app's own copy (the extension
        // may rewrite it), so it is found by the view, with the message text as a fallback.
        // A message that opens a new conversation is announced by its sender, so the sender's name counts too.
        let pushText = env["REVIEW_PUSH_TEXT"] ?? "Kestrel"
        let pushFrom = env["REVIEW_PUSH_FROM"] ?? "Lea Martin"
        let banner = springboard.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == 'NotificationShortLookView' OR label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] 'new message'",
            pushText, pushFrom)).firstMatch
        if banner.waitForExistence(timeout: 30) {
            pause(3)
            banner.tap()
        } else {
            // A banner shows for a few seconds and a busy machine's SpringBoard snapshots can miss it:
            // the same notification is then opened from Notification Center, pulled down from the top.
            let screen = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.0))
            screen.withOffset(CGVector(dx: 0, dy: 2)).press(
                forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.6)))
            let listed = springboard.descendants(matching: .any).matching(NSPredicate(
                format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] 'new message'", pushText, pushFrom)).firstMatch
            guard listed.waitForExistence(timeout: 15) else {
                XCUIDevice.shared.press(.home)
                _ = app.wait(for: .runningForeground, timeout: 1)
                app.activate()
                throw Skip("no notification banner within 30 s, none in Notification Center")
            }
            pause(3)
            listed.tap()
        }
        guard app.wait(for: .runningForeground, timeout: 15) else { app.activate(); throw Skip("the banner did not open the app") }
        _ = element("composer.field").waitForExistence(timeout: 15)
        pause(4)
        back()
        pause(1)
    }

    private func threadsScene() throws {
        try tab("tab-threads", "Threads")
        _ = element("threads-list").waitForExistence(timeout: 20)
        pause(3)
        // A channel with history: the first row of the channels section, else the first thread.
        let row = firstElement(prefix: "thread-", excluding: ["thread-call", "thread-title", "thread-subtitle", "thread-about", "thread-actions", "thread-loading"],
                               labelNot: nil)
        guard row.waitForExistence(timeout: 10) else { throw Skip("no thread") }
        row.tap()
        _ = element("composer.field").waitForExistence(timeout: 15)
        pause(4)
        app.swipeDown(velocity: .slow)
        pause(3)
        back()
        pause(1.5)
    }

    private func agentScene() throws {
        try tab("tab-threads", "Threads")
        let wanted = env["REVIEW_AGENT"] ?? "Support"
        let agent = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'thread-' AND label CONTAINS[c] %@", wanted)).firstMatch
        guard agent.waitForExistence(timeout: 10) || scrollTo(agent) else { throw Skip("no agent conversation '\(wanted)'") }
        agent.tap()
        let field = element("composer.field")
        guard field.waitForExistence(timeout: 15) else { throw Skip("no composer") }
        pause(2)
        let prompt = env["REVIEW_AGENT_PROMPT"] ?? "Draft a reply to the first urgent ticket"
        focus(field)
        field.typeText(prompt)
        pause(1)
        // Cards already in the conversation (earlier requests) are not the one this prompt asks for.
        let denyQuery = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'approval-' AND identifier ENDSWITH '.deny'"))
        let earlier = Set(denyQuery.allElementsBoundByIndex.map { $0.identifier })
        try tap("composer.send")
        // The agent works, then asks before it sends anything: its approval card in the conversation.
        let card = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'approval-' AND identifier ENDSWITH '.deny' AND NOT (identifier IN %@)", Array(earlier))).firstMatch
        guard card.waitForExistence(timeout: 150) else { pause(3); back(); throw Skip("no approval card within 150 s") }
        pause(2)
        // Show the whole card, then decline it: the reply is never sent.
        let payload = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'approval-' AND identifier ENDSWITH '.payload'")).firstMatch
        if payload.exists { pause(2) }
        pause(5)
        // The agent's answer lands below its card and the keyboard covers the bottom: scroll the card into
        // the band between the title bar and the keyboard (one slow swipe at a time, either way), then tap it there.
        guard card.waitForExistence(timeout: 10) else { back(); throw Skip("the approval card moved away") }
        func band() -> (top: CGFloat, bottom: CGFloat) {
            let window = app.windows.firstMatch.frame
            let keyboard = app.keyboards.firstMatch
            let bottom = keyboard.exists ? keyboard.frame.minY - 70 : window.maxY - 110
            return (window.minY + 120, bottom)
        }
        for _ in 0..<10 {
            let f = card.frame, b = band()
            if f.midY > b.bottom { app.swipeUp(velocity: .slow) } else if f.midY < b.top { app.swipeDown(velocity: .slow) } else { break }
            pause(0.8)
        }
        let f = card.frame, b = band()
        guard card.exists, f.midY >= b.top, f.midY <= b.bottom else { back(); throw Skip("the approval card moved away") }
        pause(1.5)
        card.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        pause(1.5)
        let confirm = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'approval-' AND identifier ENDSWITH '.denyConfirm'")).firstMatch
        if confirm.waitForExistence(timeout: 5) { confirm.tap() }
        pause(4)
        back()
        pause(1.5)
    }

    /// A Work row, its list, and (when `open` is given) its first item.
    private func workScene(_ row: String, open prefix: String?) throws {
        try tab("tab-work", "Work")
        let entry = element(row)
        guard entry.waitForExistence(timeout: 15) || scrollTo(entry) else { throw Skip("no \(row) in Work") }
        pause(1.5)
        entry.tap()
        pause(4)
        if let prefix {
            let item = firstElement(prefix: prefix, excluding: [], labelNot: nil, suffixNot: ["-swipe-assign", "-swipe-close", "-read", "-unread"])
            if item.waitForExistence(timeout: 15), item.isHittable {
                item.tap()
                pause(5)
                scrollSlowly(times: 1)
                pause(2)
                back()
                pause(2)
            }
        } else {
            scrollSlowly(times: 1)
            pause(2)
        }
        back()
        pause(1)
    }

    private func addOnsScene() throws {
        try tab("tab-you", "You")
        let row = element("you.row.apps")
        guard row.waitForExistence(timeout: 10) || scrollTo(row) else { throw Skip("no Apps row") }
        pause(1.5)
        row.tap()
        guard element("addons-index").waitForExistence(timeout: 20) else { back(); throw Skip("no add-ons index") }
        pause(3)
        let view = firstElement(prefix: "addons-index-view-", excluding: [], labelNot: nil)
        if view.waitForExistence(timeout: 10) {
            view.tap()
            // A web frame: no tree to wait on, give it time to draw.
            pause(9)
            back()
            pause(2)
        }
        back()
        pause(1)
    }

    /// You: notifications, security, the account deletion screen (shown, not used: this is the
    /// account the reviewer keeps).
    private func settingsScene() throws {
        try tab("tab-you", "You")
        _ = element("you-screen").waitForExistence(timeout: 10)
        pause(3)
        try tap("settings-notifications")
        pause(4)
        back()
        pause(1.5)
        try tap("settings-security")
        pause(3)
        try tap("security-delete-account")
        _ = element("account-delete-screen").waitForExistence(timeout: 10)
        pause(5)
        back()
        pause(1.5)
        back()
        pause(1)
    }

    private func signOutScene() throws {
        try tab("tab-you", "You")
        let signOut = element("settings-sign-out")
        guard signOut.waitForExistence(timeout: 10) || scrollTo(signOut) else { throw Skip("no sign out") }
        pause(1.5)
        signOut.tap()
        pause(2)
        try tap("settings-sign-out-confirm")
        guard element("onboarding-use-password").waitForExistence(timeout: 30) else { throw Skip("still signed in") }
        pause(3)
    }

    private func directMessageScene() throws {
        try tab("tab-threads", "Threads")
        try tap("chats-compose")
        pause(1)
        try tap("chats-new-message")
        let to = element("new-conversation-to")
        guard to.waitForExistence(timeout: 10) else { throw Skip("no New message") }
        to.tap()
        to.typeText(env["REVIEW_DM_TO"] ?? "Elodie")
        pause(2)
        // A teammate you already talk to is offered as that conversation; anyone else as a new one.
        let candidate = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier BEGINSWITH 'new-conversation-candidate-' OR identifier BEGINSWITH 'new-conversation-existing-'")).firstMatch
        guard candidate.waitForExistence(timeout: 10) else { throw Skip("no teammate found") }
        let existing = candidate.identifier.hasPrefix("new-conversation-existing-")
        candidate.tap()
        pause(1.5)
        if !existing { try tap("new-conversation-start") }
        let field = element("composer.field")
        guard field.waitForExistence(timeout: 15) else { throw Skip("no composer") }
        pause(1.5)
        focus(field)
        field.typeText(env["REVIEW_DM_TEXT"] ?? "Hi! Could you look at the urgent tickets this morning?")
        pause(1)
        try tap("composer.send")
        pause(4)
    }

    /// From the direct message the previous scene opened: start a call, stay a moment, leave.
    private func callScene() throws {
        let call = element("thread-call")
        guard call.waitForExistence(timeout: 10) else { throw Skip("no call button in the conversation") }
        call.tap()
        // The microphone prompt (first call): allowed.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for label in ["Allow", "OK"] {
            let button = springboard.alerts.buttons.matching(identifier: label).firstMatch
            if button.waitForExistence(timeout: 6) { pause(2); button.tap(); break }
        }
        // The controls fade a few seconds after the call starts: a tap on the stage brings them back.
        var onCall = false
        for _ in 0..<10 where !onCall {
            onCall = element("call.controls").waitForExistence(timeout: 3) || element("call.leave").exists
            if !onCall { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85)).tap() }
        }
        guard onCall else { throw Skip("no call screen") }
        pause(10)
        // The controls fade after a few seconds on a live call; a tap on the stage brings them back.
        let leave = element("call.leave")
        // The middle of the screen can be a card that takes the tap: try the tile, then the empty stage.
        for dy in [0.6, 0.85, 0.3] where !(leave.exists && leave.isHittable) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: dy)).tap()
            pause(1.2)
        }
        try tap("call.leave")
        pause(4)
        back()
        pause(1)
    }

    private func deletionScene(password: String) throws {
        try tab("tab-you", "You")
        try tap("settings-security")
        pause(2)
        try tap("security-delete-account")
        _ = element("account-delete-screen").waitForExistence(timeout: 10)
        pause(3)
        let usePassword = element("account-delete-use-password")
        if usePassword.waitForExistence(timeout: 5) || scrollTo(usePassword) {
            usePassword.tap()
            pause(1.5)
        }
        try type("account-delete-password", password, secret: true)
        pause(1)
        try tap("account-delete-confirm")
        let final = element("account-delete-final-confirm")
        if final.waitForExistence(timeout: 8) {
            pause(2)
            final.tap()
        }
        guard element("account-deleted").waitForExistence(timeout: 30) else { throw Skip("no deleted notice") }
        pause(5)
        let done = element("account-deleted-done")
        if done.exists { done.tap() }
        pause(4)
    }

    // MARK: helpers

    private struct Skip: Error, CustomStringConvertible {
        let reason: String
        init(_ reason: String) { self.reason = reason }
        var description: String { reason }
    }

    private func mark(_ name: String, _ state: String, _ reason: String = "") {
        print("REVIEW-SCENE \(String(format: "%.3f", Date().timeIntervalSince1970)) \(state) \(name)\(reason.isEmpty ? "" : " \(reason)")")
    }

    private func pause(_ seconds: Double) {
        Thread.sleep(forTimeInterval: seconds * pace)
    }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// The first element whose identifier starts with `prefix`, minus fixed ids and id suffixes.
    private func firstElement(prefix: String, excluding: [String], labelNot: String?, suffixNot: [String] = []) -> XCUIElement {
        var format = "identifier BEGINSWITH %@"
        var args: [Any] = [prefix]
        for id in excluding { format += " AND identifier != %@"; args.append(id) }
        for suffix in suffixNot { format += " AND NOT (identifier ENDSWITH %@)"; args.append(suffix) }
        if let labelNot { format += " AND NOT (label CONTAINS[c] %@)"; args.append(labelNot) }
        return app.descendants(matching: .any).matching(NSPredicate(format: format, argumentArray: args)).firstMatch
    }

    private func tap(_ id: String, timeout: TimeInterval = 15) throws {
        let e = element(id)
        guard e.waitForExistence(timeout: timeout) || scrollTo(e) else { throw Skip("no \(id)") }
        if !e.isHittable { _ = scrollTo(e) }
        e.tap()
        pause(1)
    }

    private func type(_ id: String, _ text: String, secret: Bool = false) throws {
        let e = element(id)
        guard e.waitForExistence(timeout: 15) else { throw Skip("no \(id)") }
        focus(e)
        // A field the app pre-fills (the last email after a sign-out) is cleared first.
        if !secret, let v = e.value as? String, !v.isEmpty, v != e.placeholderValue {
            // A tap leaves the caret where it lands, so deleting from there leaves text behind:
            // select everything through the edit menu, then delete the selection.
            e.press(forDuration: 1.1)
            let selectAll = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Select All'")).firstMatch
            if selectAll.waitForExistence(timeout: 3) {
                selectAll.tap()
                pause(0.3)
                e.typeText(XCUIKeyboardKey.delete.rawValue)
            } else {
                e.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: v.count + 2))
            }
            pause(0.4)
        }
        e.typeText(text)
        pause(0.8)
    }

    /// Taps a field until it holds the keyboard: a screen still animating in (the onboarding card scales
    /// up) moves the field under the first tap, and typing then fails with "no keyboard focus".
    private func focus(_ e: XCUIElement) {
        var last = CGRect.null
        for _ in 0..<10 where e.frame != last { last = e.frame; pause(0.3) }
        for _ in 0..<4 {
            e.tap()
            pause(0.6)
            if (e.value(forKey: "hasKeyboardFocus") as? Bool) == true { return }
        }
    }

    private func tab(_ id: String, _ label: String) throws {
        // A conversation replaces the tab bar with its own back: go back until the bar shows.
        for _ in 0..<4 where !(app.tabBars.firstMatch.exists && app.tabBars.firstMatch.isHittable) {
            back()
        }
        let bar = app.tabBars.firstMatch
        let button = bar.buttons[label].exists ? bar.buttons[label] : app.buttons[id].firstMatch
        guard button.waitForExistence(timeout: 15) else { throw Skip("no tab \(label)") }
        button.tap()
        pause(0.8)
        // Back to the tab's first screen when a scene left something pushed.
        if app.navigationBars.buttons.element(boundBy: 0).exists, !isRoot(label) {
            button.tap()
            pause(0.8)
        }
    }

    private func isRoot(_ label: String) -> Bool {
        let back = app.navigationBars.firstMatch.buttons.element(boundBy: 0)
        return !back.exists || back.label != "Back" && !back.label.isEmpty && back.identifier != "BackButton"
    }

    private func back() {
        let nav = app.navigationBars.firstMatch
        let button = nav.buttons.element(boundBy: 0)
        if nav.exists, button.exists, button.isHittable {
            button.tap()
        } else {
            // A sheet: swipe it down.
            app.swipeDown(velocity: .fast)
        }
        pause(0.8)
    }

    @discardableResult
    private func scrollTo(_ e: XCUIElement, attempts: Int = 6) -> Bool {
        var n = 0
        while (!e.exists || !e.isHittable) && n < attempts {
            app.swipeUp(velocity: .slow)
            n += 1
        }
        return e.exists && e.isHittable
    }

    private func scrollSlowly(times: Int, up: Bool = true) {
        for _ in 0..<times {
            if up { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
            pause(1.5)
        }
    }

    private func dismissSavePassword() {
        // iOS offers to save the password after a sign-in; not part of the story.
        for target: XCUIApplication in [app!, XCUIApplication(bundleIdentifier: "com.apple.springboard")] {
            for label in ["Not Now", "Never for This Website"] where target.buttons[label].waitForExistence(timeout: 3) {
                target.buttons[label].tap()
                return
            }
        }
    }

    /// Leaves every workspace a previous run left signed in, then waits on the sign-in screen.
    private func signOutEverywhere() {
        for _ in 0..<4 {
            if element("onboarding-use-password").waitForExistence(timeout: 8) { return }
            guard app.tabBars.firstMatch.waitForExistence(timeout: 20) else { return }
            try? tab("tab-you", "You")
            let signOut = element("settings-sign-out")
            if !(signOut.waitForExistence(timeout: 5) || scrollTo(signOut)) { return }
            signOut.tap()
            let confirm = element("settings-sign-out-confirm")
            if confirm.waitForExistence(timeout: 5) { confirm.tap() }
        }
    }

    /// After a skipped scene: put away a keyboard or sheet and pop to the tab bar.
    private func recover() {
        for _ in 0..<3 {
            if app.tabBars.firstMatch.exists && app.tabBars.firstMatch.isHittable { break }
            back()
        }
    }
}
