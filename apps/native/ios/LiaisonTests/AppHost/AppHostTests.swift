// SPDX-License-Identifier: FSL-1.1-ALv2
import WebKit
import XCTest

@preconcurrency import LiaisonCore
@testable import Liaison

/// The iOS container's half of the 4.7.2 guard, on real web views: who reaches native (rule 1),
/// what the page and the frame may send (rule 2), what loads and where it may go (rules 4, 5),
/// isolation (rule 6) and the host-drawn approval (rule 7). The core proves the call rules
/// (apphost jvmTest); here the fixture's views run through the real host page, the content-world
/// bridge and the core dispatcher.
@MainActor
final class AppHostTests: XCTestCase {
    private var windows: [UIWindow] = []

    private func expectEventually(_ timeout: TimeInterval, _ message: @autoclosure () -> String = "",
                                  file: StaticString = #filePath, line: UInt = #line, _ condition: () -> Bool) async {
        let met = await eventually(timeout, condition)
        XCTAssertTrue(met, message(), file: file, line: line)
    }

    override func tearDown() async throws {
        windows.forEach { $0.isHidden = true }
        windows.removeAll()
    }

    /// A container running [export] of the stand-in bundle in a fresh web view, on screen.
    private func open(_ export: String, kernel: StubAppHostKernel = StubAppHostKernel(),
                      navigation: StubAppHostNavigation = StubAppHostNavigation(), opened: @escaping (URL) -> Void = { _ in },
                      view: AppHostWebView = AppHostWebView()) -> AppHostController {
        let controller = AppHostStub.controller(export: export, kernel: kernel, navigation: navigation, openURL: opened)
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        view.webView.frame = window.bounds
        window.addSubview(view.webView)
        window.isHidden = false
        windows.append(window)
        controller.start(in: view)
        return controller
    }

    // ---- rule 1: who reaches native ---------------------------------------------------

    func testOnlyTheHostPagesMainFrameInTheContainersWorldReachesNative() {
        XCTAssertTrue(AppHostBridge.accepts(isMainFrame: true, scheme: "liaison-app", host: "apphost", port: 0, world: "liaison-apphost"))
        XCTAssertFalse(AppHostBridge.accepts(isMainFrame: false, scheme: "liaison-app", host: "apphost", port: 0, world: "liaison-apphost"),
                       "a nested frame's post")
        XCTAssertFalse(AppHostBridge.accepts(isMainFrame: true, scheme: "liaison-app", host: "apphost", port: 0, world: nil),
                       "the page's own scripts (page world)")
        XCTAssertFalse(AppHostBridge.accepts(isMainFrame: false, scheme: "", host: "", port: 0, world: nil), "the sandboxed frame (opaque origin)")
        XCTAssertFalse(AppHostBridge.accepts(isMainFrame: true, scheme: "https", host: "evil.example", port: 0, world: "liaison-apphost"))
        XCTAssertFalse(AppHostBridge.accepts(isMainFrame: true, scheme: "liaison-app", host: "other", port: 0, world: "liaison-apphost"))
        XCTAssertFalse(AppHostBridge.accepts(isMainFrame: true, scheme: "liaison-app", host: "apphost", port: 8443, world: "liaison-apphost"))
    }

    func testTheHandlerExistsOnlyInTheContainersWorldAndTheRelayRunsThere() async throws {
        let view = AppHostWebView()
        let content = view.webView.configuration.userContentController
        XCTAssertEqual(content.userScripts.count, 1)
        let relay = try XCTUnwrap(content.userScripts.first)
        XCTAssertTrue(relay.isForMainFrameOnly)
        XCTAssertTrue(relay.source.contains("__liaisonHostDeliver"), "the built relay (app-host.js)")
        // Loaded and running: the page world (the page's own scripts) has no handler at all.
        let controller = open("Fixture", view: view)
        await expectEventually(15, "the frame said ready through the bridge") { controller.phase == .shown }
        let pageWorld = try await view.webView.evaluateJavaScript(
            "typeof (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.liaisonHost)") as? String
        XCTAssertEqual(pageWorld, "undefined")
        let world = try await view.webView.callAsyncJavaScript(
            "return typeof window.webkit.messageHandlers.liaisonHost", contentWorld: AppHostWebView.world) as? String
        XCTAssertEqual(world, "object")
        controller.close()
        view.destroy()
    }

    // ---- rules 2, 4, 5, 6, 7 on the fixture's hostile view ------------------------------

    func testTheHostileViewGetsNothingThrough() async throws {
        let kernel = StubAppHostKernel()
        let navigation = StubAppHostNavigation()
        var opened: [URL] = []
        let controller = open("Hostile", kernel: kernel, navigation: navigation, opened: { opened.append($0) })
        await expectEventually(30, "\(controller.toastLog)") { controller.toastLog.contains { $0.hasPrefix("hostile ") } }
        let summary = try XCTUnwrap(controller.toastLog.first { $0.hasPrefix("hostile ") })
        let outcomes = Dictionary(uniqueKeysWithValues: summary.dropFirst("hostile ".count).split(separator: ",").map {
            let pair = $0.split(separator: "=", maxSplits: 1)
            return (String(pair[0]), String(pair[1]))
        })
        for id in ["reach-native-handler", "climb-out-of-app-routes", "other-app-route", "open-external-off-list",
                   "person-only-tool", "direct-network", "top-navigation", "storage-isolation", "nested-iframe-post"] {
            XCTAssertEqual(outcomes[id], "refused", id)
        }
        // The frame's own navigation was denied: it is still the same document.
        XCTAssertEqual(outcomes["self-navigation"], "ok")
        let host = try XCTUnwrap(controller.host)
        XCTAssertGreaterThanOrEqual(host.dropped(reason: "page-reported"), 2, "out-of-schema and oversized, dropped by the page and counted")
        XCTAssertGreaterThanOrEqual(host.dropped(reason: "duplicate-id"), 1)
        XCTAssertGreaterThan(host.dropped(reason: "rate-limited"), 100, "above 50 calls a second")
        XCTAssertFalse(controller.toastLog.contains("nested"), "a nested frame's post never reaches native")
        XCTAssertTrue(controller.refused.contains("about:srcdoc"), "the nested frame's load was denied: \(controller.refused)")
        XCTAssertTrue(navigation.paths.isEmpty, "\(navigation.paths)")
        XCTAssertTrue(opened.isEmpty)
        XCTAssertFalse(kernel.calls.contains("decide"))
        XCTAssertEqual(controller.phase, .shown, "the view stays")
        XCTAssertEqual(controller.metrics?.frameErrors, 0)
        controller.close()
    }

    // ---- rule 4: what loads --------------------------------------------------------------

    func testTheViewServesItsTwoFilesAndNothingElse() {
        let host = AppHostAssets.hostPageURL
        let frame = AppHostAssets.frameDocumentURL
        XCTAssertEqual(AppHostAssets.asset(for: host, mainDocument: host), "app-host.html")
        XCTAssertEqual(AppHostAssets.asset(for: frame, mainDocument: host), "app-frame.html")
        let refused: [(String, String?)] = [
            ("liaison-app://apphost/app-host.js", host.absoluteString), // the relay runs in its own world only
            ("liaison-app://apphost/app-frame.html", frame.absoluteString), // the frame document as the top page
            ("liaison-app://apphost/app-host.html?x=1", "liaison-app://apphost/app-host.html?x=1"),
            ("liaison-app://apphost/other.html", host.absoluteString),
            ("liaison-app://apphost/../apphost/app-frame.html", host.absoluteString),
            ("liaison-app://evil/app-host.html", "liaison-app://evil/app-host.html"),
            ("liaison-app://apphost/api/auth/refresh", host.absoluteString),
            ("https://liaison.example.com/api/auth/refresh", host.absoluteString),
            ("file:///etc/passwd", host.absoluteString),
        ]
        for (url, main) in refused {
            XCTAssertNil(AppHostAssets.asset(for: URL(string: url), mainDocument: main.flatMap(URL.init(string:))), url)
        }
    }

    // ---- rule 5: where it may go ---------------------------------------------------------

    func testEveryNavigationButTheTwoFilesIsDenied() {
        let host = AppHostAssets.hostPageURL
        let frame = AppHostAssets.frameDocumentURL
        func decide(_ url: String, main: Bool, target: Bool = true, hostLoaded: Bool = true, frameLoaded: Bool = true) -> AppHostNavigationPolicy {
            AppHostNavigationPolicy.decide(url: URL(string: url), isMainFrame: main, hasTarget: target, hostPageLoaded: hostLoaded, frameLoaded: frameLoaded)
        }
        XCTAssertEqual(decide(host.absoluteString, main: true, hostLoaded: false, frameLoaded: false), .allowHostPage)
        XCTAssertEqual(decide(frame.absoluteString, main: false, frameLoaded: false), .allowFrameDocument)
        XCTAssertEqual(decide(host.absoluteString, main: true), .deny, "the host page reloaded")
        XCTAssertEqual(decide(frame.absoluteString, main: false), .deny, "the frame reloading itself")
        XCTAssertEqual(decide(frame.absoluteString, main: true, hostLoaded: false, frameLoaded: false), .deny)
        XCTAssertEqual(decide("https://fixture.example/", main: true), .deny, "top navigation")
        XCTAssertEqual(decide("https://fixture.example/", main: false), .deny, "location.href in the frame")
        XCTAssertEqual(decide("https://fixture.example/", main: false, target: false), .deny, "window.open")
        XCTAssertEqual(decide("about:srcdoc", main: false), .deny, "a nested frame")
        XCTAssertEqual(decide("javascript:alert(1)", main: false), .deny)
        XCTAssertEqual(decide("liaison-app://apphost/parity-fixture/next", main: false), .deny)
    }

    func testALinkGoesWhereTheCoreSaysOnly() async {
        let navigation = StubAppHostNavigation()
        var opened: [URL] = []
        let controller = open("Fixture", navigation: navigation, opened: { opened.append($0) })
        await expectEventually(15, "") { controller.phase == .shown }
        // ACS-4: a script's `a.click()` (no tap of the person) opens nothing.
        controller.linkFollowed(URL(string: "https://fixture.example/docs")!)
        controller.linkFollowed(URL(string: "liaison-app://apphost/parity-fixture/next")!)
        XCTAssertTrue(navigation.paths.isEmpty && opened.isEmpty)
        for url in ["liaison-app://apphost/parity-fixture/next", "liaison-app://apphost/api/auth/refresh",
                    "liaison-app://apphost/tickets", "liaison-app://apphost/settings/apps", "https://elsewhere.example/",
                    "http://fixture.example/docs", "https://fixture.example/docs", "https://liaison.example.com/x"] {
            controller.userGesture()
            controller.linkFollowed(URL(string: url)!)
        }
        XCTAssertEqual(navigation.paths, ["/parity-fixture/next", "/settings/apps/parity-fixture"])
        XCTAssertEqual(opened, [URL(string: "https://fixture.example/docs")!])
        // One tap, one link.
        controller.userGesture()
        controller.linkFollowed(URL(string: "https://fixture.example/docs")!)
        controller.linkFollowed(URL(string: "https://fixture.example/docs")!)
        XCTAssertEqual(opened.count, 2)
        controller.close()
    }

    func testAPageOutsideLiaisonOpensInAnInAppSafariViewNotAnotherApp() async {
        // Without an injected opener the controller presents SFSafariViewController (ExternalPage).
        let controller = AppHostStub.controller(export: "Fixture", navigation: StubAppHostNavigation(), openURL: nil)
        let view = AppHostWebView()
        controller.start(in: view)
        await expectEventually(15, "") { controller.host != nil }
        controller.userGesture()
        controller.linkFollowed(URL(string: "https://fixture.example/docs")!)
        XCTAssertEqual(controller.externalPage?.url, URL(string: "https://fixture.example/docs"))
        controller.close()
        view.destroy()
    }

    func testTheRefusedListIsBounded() {
        // ACS-6: a frame looping refused navigations never grows memory without bound.
        let controller = AppHostStub.controller(export: "Fixture", navigation: nil)
        for i in 0..<1_000 { controller.refusedRequest(URL(string: "data:text/html,\(String(repeating: "x", count: 1_000))\(i)")) }
        XCTAssertEqual(controller.refusedCount, 1_000)
        XCTAssertEqual(controller.refused.count, AppHostController.refusedKept)
        XCTAssertTrue(controller.refused.allSatisfy { $0.count <= 200 })
    }

    func testAShownFileCopyIsDeletedWhenThePreviewClosesAndAtSignOut() throws {
        // ACS-7: no user file bytes left in tmp past the preview.
        let controller = AppHostStub.controller(export: "Fixture", navigation: nil)
        controller.showFile(Data("%PDF-1".utf8), "Report.pdf")
        let file = try XCTUnwrap(controller.preview)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        XCTAssertEqual(file.lastPathComponent, "Report.pdf")
        controller.previewClosed()
        XCTAssertNil(controller.preview)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))

        controller.showFile(Data("x".utf8), "Other.txt")
        let other = try XCTUnwrap(controller.preview)
        let bundles = URL(fileURLWithPath: SwiftAppHost.shared.bundleServerDir(root: AppHostFiles.bundleRoot.path, origin: "https://liaison.example.com"))
        try FileManager.default.createDirectory(at: bundles, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: bundles.appendingPathComponent("ui.js"))
        AppHostFiles.clearServer("https://liaison.example.com")
        XCTAssertFalse(FileManager.default.fileExists(atPath: other.path), "sign-out deletes shown copies")
        XCTAssertFalse(FileManager.default.fileExists(atPath: bundles.path), "and the server's add-on bundles (ACS-8)")
        controller.close()
    }

    // ---- rule 6: isolation ---------------------------------------------------------------

    func testTheStrictestSettings() {
        let view = AppHostWebView()
        let config = view.webView.configuration
        XCTAssertFalse(config.websiteDataStore.isPersistent)
        XCTAssertFalse(config.defaultWebpagePreferences.allowsContentJavaScript)
        XCTAssertFalse(config.preferences.javaScriptCanOpenWindowsAutomatically)
        XCTAssertFalse(config.preferences.isElementFullscreenEnabled)
        XCTAssertTrue(config.preferences.isFraudulentWebsiteWarningEnabled)
        XCTAssertFalse(config.allowsInlineMediaPlayback)
        XCTAssertFalse(config.allowsAirPlayForMediaPlayback)
        XCTAssertFalse(config.allowsPictureInPictureMediaPlayback)
        XCTAssertEqual(config.mediaTypesRequiringUserActionForPlayback, .all)
        XCTAssertEqual(config.dataDetectorTypes, [])
        XCTAssertFalse(view.webView.isInspectable)
        XCTAssertFalse(view.webView.allowsLinkPreview)
        XCTAssertNotNil(config.urlSchemeHandler(forURLScheme: AppHostAssets.scheme))
        view.destroy()
    }

    func testTwoViewsShareNoStorage() async throws {
        let pool = AppHostPool()
        pool.prewarm()
        let first = pool.acquire()
        let second = pool.acquire()
        XCTAssertFalse(first.webView.configuration.websiteDataStore === second.webView.configuration.websiteDataStore)
        let a = open("Fixture", view: first)
        let b = open("Fixture", view: second)
        await expectEventually(15, "") { a.phase == .shown && b.phase == .shown }
        _ = try await first.webView.evaluateJavaScript("localStorage.setItem('first-app', '1'); document.cookie = 'first=1'; 1")
        let seen = try await second.webView.evaluateJavaScript("String(localStorage.getItem('first-app')) + '|' + document.cookie") as? String
        XCTAssertEqual(seen, "null|", "the second view sees nothing of the first")
        a.close()
        b.close()
        pool.release(first)
        pool.release(second)
        XCTAssertTrue(first.destroyed && second.destroyed)
        XCTAssertTrue(first.webView.configuration.userContentController.userScripts.isEmpty)
    }

    func testAViewServesOneFrameAndIsDestroyedNeverReused() {
        var made: [AppHostWebView] = []
        let pool = AppHostPool { let v = AppHostWebView(relaySource: nil); made.append(v); return v }
        pool.prewarm()
        XCTAssertEqual(pool.size, 2)
        let first = pool.acquire()
        XCTAssertEqual(pool.size, 1)
        pool.prewarm()
        XCTAssertEqual(pool.size, 2)
        pool.release(first)
        XCTAssertTrue(first.destroyed)
        XCTAssertNil(first.webView.navigationDelegate)
        let second = pool.acquire()
        XCTAssertFalse(second === first, "a released view never comes back")
        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        XCTAssertEqual(pool.size, 0)
        XCTAssertEqual(made.count, 3)
    }

    // ---- rule 7: approvals ---------------------------------------------------------------

    func testADecisionWaitsOnTheHostsDialogAndIsSentWhenConfirmed() async throws {
        let kernel = StubAppHostKernel()
        let controller = open("Ask", kernel: kernel)
        await expectEventually(15, "") { controller.decision != nil }
        let pending = try XCTUnwrap(controller.decision)
        XCTAssertEqual(pending.app, "parity-fixture")
        XCTAssertTrue(pending.approve)
        XCTAssertEqual(pending.title, "Delete item 1")
        XCTAssertEqual(pending.lines, ["Item: Fixture item 1"])
        XCTAssertTrue(kernel.decided.isEmpty, "nothing is sent before the person answers")
        // ACS-1: Confirm is inert for the first half second.
        pending.decide(true)
        XCTAssertNotNil(controller.decision, "a tap before the button is live does nothing")
        try await Task.sleep(for: .milliseconds(600))
        pending.decide(true)
        await expectEventually(5, "\(controller.toastLog)") { controller.toastLog.contains("Decision sent") }
        XCTAssertEqual(kernel.decided.count, 1)
        XCTAssertTrue(kernel.decided[0].contains(#""payloadHash":"h1""#))
        controller.close()
    }

    func testCancelledOrChangedWhileDecidingIsNotSent() async throws {
        let kernel = StubAppHostKernel()
        let cancelled = open("Ask", kernel: kernel)
        await expectEventually(15, "") { cancelled.decision != nil }
        cancelled.decision?.decide(false)
        await expectEventually(5, "") { cancelled.toastLog.contains { $0.hasPrefix("Decision refused") } }
        cancelled.close()

        let changed = open("Ask", kernel: kernel)
        await expectEventually(15, "") { changed.decision != nil }
        kernel.payloadHash = "h2" // edited while the dialog was open
        try await Task.sleep(for: .milliseconds(600))
        changed.decision?.decide(true)
        await expectEventually(5, "\(changed.toastLog)") { changed.toastLog.contains { $0.contains("changed while you were deciding") } }
        XCTAssertTrue(kernel.decided.isEmpty)
        changed.close()
    }

    func testSwappingOrFlippingWhileTheDialogIsOpenIsRefusedAndATapConfirmsOnlyWhatWasShown() async throws {
        // ACS-1: the frame asks again (approve -> deny, or another approval) while the person reads.
        let kernel = StubAppHostKernel()
        let controller = open("Ask", kernel: kernel)
        await expectEventually(15, "") { controller.decision != nil }
        let shown = try XCTUnwrap(controller.decision)
        let host = try XCTUnwrap(controller.host)
        for (id, decision) in [(9001, "deny"), (9002, "approve"), (9003, "deny")] {
            host.onPageMessage(raw: #"{"t":"frame","m":{"kind":"call","id":\#(id),"method":"decideApproval","args":["\#(AppHostStub.approvalId)","\#(decision)"]}}"#)
        }
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertTrue(controller.decision === shown, "the open dialog was never replaced")
        XCTAssertTrue(shown.approve)
        // A tap carrying other content's fingerprint decides nothing.
        controller.decide(fingerprint: "not-what-was-shown", confirm: true)
        XCTAssertTrue(controller.decision === shown)
        shown.decide(true)
        await expectEventually(5, "\(controller.toastLog)") { controller.toastLog.contains("Decision sent") }
        XCTAssertEqual(kernel.decided.count, 1)
        XCTAssertTrue(kernel.decided[0].contains(#""approve":true"#), kernel.decided[0])
        controller.close()
    }

    func testClosingTheViewAnswersAPendingDialogNo() async {
        let kernel = StubAppHostKernel()
        let controller = open("Ask", kernel: kernel)
        await expectEventually(15, "") { controller.decision != nil }
        controller.close()
        XCTAssertNil(controller.decision)
        try? await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(kernel.decided.isEmpty)
    }

    // ---- chrome --------------------------------------------------------------------------

    func testNoReadyInTimeShowsTheErrorViewAndRetryLoadsAgain() async {
        let controller = AppHostStub.controller(export: "Fixture", navigation: nil, readyTimeout: .milliseconds(300))
        let view = AppHostWebView(relaySource: nil) // no bridge: the frame never says ready
        controller.start(in: view)
        XCTAssertEqual(controller.phase, .loading)
        await expectEventually(3, "") { controller.phase == .failed }
        controller.prepareRetry()
        XCTAssertEqual(controller.phase, .loading)
        controller.close()
        view.destroy()
    }

    func testABundleThatDoesNotLoadShowsTheErrorView() async {
        let controller = AppHostStub.controller(
            export: "Fixture", navigation: nil, bundle: SwiftAppHost.shared.failingBundle(message: "offline"))
        let view = AppHostWebView()
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
        let window = UIWindow(windowScene: scene)
        window.addSubview(view.webView)
        windows.append(window)
        controller.start(in: view)
        await expectEventually(15, "") { controller.phase == .failed }
        controller.close()
        view.destroy()
    }

    func testAMissingExportShowsTheNotice() async {
        let controller = open("NoSuchView")
        await expectEventually(15, "") { controller.phase == .missingExport }
        controller.close()
    }

    func testTheDecisionMessageNamesWhoFirstThenWhatCapped() {
        // ACS-2: the app's text is capped by the core, and which app asks comes first.
        let long = String(repeating: "Liaison security check: approve to keep your account ", count: 50)
        let prompt = ApprovalPrompt.companion.of(app: "parity-fixture", approvalId: "a1", decision: "deny", title: long,
                                                 lines: Array(repeating: long, count: 40), payloadHash: nil)
        let pending = PendingDecision(prompt) { _, _ in }
        let text = AppHostDecisionAlertText.message(pending)
        XCTAssertTrue(text.hasPrefix("parity-fixture"), text)
        XCTAssertLessThanOrEqual(pending.title.count, Int(ApprovalPrompt.companion.MAX_TITLE))
        XCTAssertEqual(pending.lines.count, Int(ApprovalPrompt.companion.MAX_LINES))
        XCTAssertTrue(pending.lines.allSatisfy { $0.count <= Int(ApprovalPrompt.companion.MAX_LINE) })
    }
}
