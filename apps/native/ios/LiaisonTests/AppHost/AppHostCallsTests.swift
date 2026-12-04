// SPDX-License-Identifier: FSL-1.1-ALv2
import WebKit
import XCTest

@preconcurrency import LiaisonCore
@testable import Liaison

/// Host API 1.6 on iOS (`tabLabel`, `storage.*`, `confirm`, `openBlob`, `copyText`, `openPage`):
/// each call made by a real frame through the host page, the content-world bridge and the core
/// dispatcher (every rule is the core's: apphost jvmTest), answered by the iOS chrome.
@MainActor
final class AppHostCallsTests: XCTestCase {
    private var windows: [UIWindow] = []
    private var views: [AppHostWebView] = []
    private var storageRoot: URL!

    override func setUp() async throws {
        storageRoot = FileManager.default.temporaryDirectory.appendingPathComponent("apphost-storage-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDown() async throws {
        views.forEach { $0.destroy() }
        views.removeAll()
        windows.forEach { $0.isHidden = true }
        windows.removeAll()
        try? FileManager.default.removeItem(at: storageRoot)
    }

    private func storage(org: String = "org-1", user: String = "user-1") -> AppHostStorage {
        SwiftAppHost.shared.storage(root: storageRoot.path, origin: AppHostStub.serverOrigin, orgId: org, userId: user)
    }

    /// The stand-in's `Run` view making [calls] one after the other, on screen.
    private func run(_ calls: [[Any]], storage: AppHostStorage? = nil, opened: @escaping (URL) -> Void = { _ in }) throws -> AppHostController {
        // A frame's props are primitives: the script crosses as JSON text.
        let script = String(decoding: try JSONSerialization.data(withJSONObject: calls), as: UTF8.self)
        let data = try JSONSerialization.data(withJSONObject: ["calls": script])
        let controller = AppHostStub.controller(export: "Run", navigation: StubAppHostNavigation(), openURL: opened,
                                                propsText: String(decoding: data, as: UTF8.self), storage: storage)
        let view = AppHostWebView()
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        view.webView.frame = window.bounds
        window.addSubview(view.webView)
        window.isHidden = false
        windows.append(window)
        views.append(view)
        controller.start(in: view)
        return controller
    }

    /// The answer to call [index] (`ok <json>` / `err <message>`), once it came.
    private func answer(_ controller: AppHostController, _ index: Int, timeout: TimeInterval = 15) async -> String? {
        let prefix = "run \(index) "
        _ = await eventually(timeout) { controller.toastLog.contains { $0.hasPrefix(prefix) } }
        let found = controller.toastLog.first { $0.hasPrefix(prefix) }.map { String($0.dropFirst(prefix.count)) }
        if found == nil {
            let m = controller.metrics
            let calls = m.map { "\($0.callsReceived)/\($0.callsAnswered)" } ?? "none"
            print("AppHostCallsTests: no answer \(index); phase \(controller.phase), toasts \(controller.toastLog), calls \(calls)")
        }
        return found
    }

    /// What a test's tap is to a frame: the view saw a touch, then the frame is told to go on.
    private func tapThenGo(_ controller: AppHostController) async throws {
        _ = await eventually(15) { controller.phase == .shown }
        controller.userGesture()
        try await go()
    }

    /// The frame's `Run` goes on past its next `$waitGo` (no tap).
    private func go() async throws {
        let view = try XCTUnwrap(views.last)
        _ = try await view.webView.evaluateJavaScript(#"document.querySelector("iframe").contentWindow.postMessage({kind: "go"}, "*"); 1"#)
    }

    // ---- tabLabel ---------------------------------------------------------------------------

    func testTabLabelNamesTheViewAndAnEmptyLabelChangesNothing() async throws {
        let controller = try run([["tabLabel", "  Invoice F-2026-0042  "], ["tabLabel", "   "], ["tabLabel", String(repeating: "x", count: 300)]])
        let first = await answer(controller, 0)
        XCTAssertEqual(first, "ok null")
        let reply1_1 = await answer(controller, 1)
        XCTAssertEqual(reply1_1, "ok null")
        let reply2_2 = await answer(controller, 2)
        XCTAssertEqual(reply2_2, "ok null")
        XCTAssertEqual(controller.frameTitle, String(repeating: "x", count: 200), "capped at 200, the last label wins")
        XCTAssertEqual(controller.spec.title, "Fixture", "the view's own title stays for when the frame names nothing")
        controller.close()
    }

    func testTabLabelTrimsItsText() async throws {
        let controller = try run([["tabLabel", "  Invoice F-2026-0042  "]])
        _ = await answer(controller, 0)
        XCTAssertEqual(controller.frameTitle, "Invoice F-2026-0042")
        controller.close()
    }

    // ---- storage ------------------------------------------------------------------------------

    func testStorageKeepsTheAppsStringsPerPersonAndRefusesBadKeys() async throws {
        let store = storage()
        let controller = try run([
            ["storageSet", "view:sort", "date"], ["storageSet", "filter", "open"], ["storageGet", "view:sort"], ["storageKeys"],
            ["storageRemove", "filter"], ["storageKeys"], ["storageGet", "missing"], ["storageSet", "bad key!", "x"],
            ["storageSet", "n", 3],
        ], storage: store)
        let reply0_3 = await answer(controller, 0)
        XCTAssertEqual(reply0_3, "ok null")
        let reply2_4 = await answer(controller, 2)
        XCTAssertEqual(reply2_4, #"ok "date""#)
        let reply3_5 = await answer(controller, 3)
        XCTAssertEqual(reply3_5, #"ok ["filter","view:sort"]"#)
        let reply5_6 = await answer(controller, 5)
        XCTAssertEqual(reply5_6, #"ok ["view:sort"]"#)
        let reply6_7 = await answer(controller, 6)
        XCTAssertEqual(reply6_7, "ok null")
        let reply7_8 = await answer(controller, 7)
        let badKey = try XCTUnwrap(reply7_8)
        XCTAssertTrue(badKey.hasPrefix("err storage: a key of 1 to 200"), badKey)
        let reply8_9 = await answer(controller, 8)
        let notString = try XCTUnwrap(reply8_9)
        XCTAssertTrue(notString.hasPrefix("err storage: the value must be a string"), notString)
        controller.close()
        // On the device, per server, org and person: another person of the org sees nothing.
        XCTAssertEqual(store.get(app: AppHostStub.app, key: "view:sort"), "date")
        XCTAssertNil(storage(user: "user-2").get(app: AppHostStub.app, key: "view:sort"))
        // Sign-out of that server deletes it.
        SwiftAppHost.shared.purgeStorage(root: storageRoot.path, origin: AppHostStub.serverOrigin)
        XCTAssertNil(store.get(app: AppHostStub.app, key: "view:sort"))
    }

    func testStorageWithoutAStoreIsUnsupported() async throws {
        let controller = try run([["storageGet", "a"]])
        let reply0_10 = await answer(controller, 0)
        let reply = try XCTUnwrap(reply0_10)
        XCTAssertTrue(reply.hasPrefix("err unsupported"), reply)
        controller.close()
    }

    func testSignOutAndServerSwitchDeleteTheAddOnStores() throws {
        let origin = "https://liaison.example.com"
        let other = "https://other.example.com"
        AppHostFiles.storage(origin: origin, orgId: "org-1", userId: "user-1").set(app: "a", key: "k", value: "v")
        AppHostFiles.storage(origin: other, orgId: "org-1", userId: "user-1").set(app: "a", key: "k", value: "v")
        AppHostFiles.keepOnly(origin)
        XCTAssertNil(AppHostFiles.storage(origin: other, orgId: "org-1", userId: "user-1").get(app: "a", key: "k"), "a server switch")
        XCTAssertEqual(AppHostFiles.storage(origin: origin, orgId: "org-1", userId: "user-1").get(app: "a", key: "k"), "v")
        AppHostFiles.clearServer(origin)
        XCTAssertNil(AppHostFiles.storage(origin: origin, orgId: "org-1", userId: "user-1").get(app: "a", key: "k"), "sign-out")
        let excluded = try AppHostFiles.storageRoot.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
        XCTAssertEqual(excluded, true, "never in a backup")
    }

    // ---- confirm ------------------------------------------------------------------------------

    func testConfirmIsTheHostsDialogAndAnswersThePersonsChoice() async throws {
        let controller = try run([
            ["confirm", "Delete this draft?", ["destructive": true, "confirmLabel": "Delete"]],
            ["confirm", "Send it now?"],
            ["confirm", ""],
        ])
        _ = await eventually(15) { controller.confirmation != nil }
        let first = try XCTUnwrap(controller.confirmation)
        XCTAssertEqual(first.app, AppHostStub.app)
        XCTAssertEqual(first.message, "Delete this draft?")
        XCTAssertTrue(first.destructive)
        XCTAssertEqual(first.confirmLabel, "Delete")
        XCTAssertTrue(AppHostConfirmText.message(first).contains(AppHostStub.app), "the dialog names the app that asks")
        controller.answerConfirm(true)
        let reply0_11 = await answer(controller, 0)
        XCTAssertEqual(reply0_11, "ok true")
        _ = await eventually(15) { controller.confirmation?.message == "Send it now?" }
        XCTAssertFalse(try XCTUnwrap(controller.confirmation).destructive)
        controller.answerConfirm(false)
        let reply1_12 = await answer(controller, 1)
        XCTAssertEqual(reply1_12, "ok false")
        let reply2_13 = await answer(controller, 2)
        let empty = try XCTUnwrap(reply2_13)
        XCTAssertTrue(empty.hasPrefix("err confirm: a message is required"), empty)
        XCTAssertNil(controller.confirmation)
        controller.close()
    }

    func testAConfirmWhileOneIsOpenIsNoAndClosingTheViewAnswersNo() async throws {
        let controller = try run([["confirm", "First?"]])
        _ = await eventually(15) { controller.confirmation != nil }
        var second: Bool?
        // The chrome's own rule: one dialog at a time (an approval or a confirm).
        let proxyAnswer: (Bool) -> Void = { second = $0 }
        controller.confirm("parity-fixture", "Second?", false, nil, proxyAnswer)
        XCTAssertEqual(second, false)
        XCTAssertEqual(controller.confirmation?.message, "First?", "the open dialog never changes under the finger")
        controller.close()
        XCTAssertNil(controller.confirmation, "closing the view answers no")
    }

    // ---- openBlob ------------------------------------------------------------------------------

    func testOpenBlobPreviewsAViewableTypeAndSharesADownload() async throws {
        let controller = try run([
            ["openBlob", ["$blob": ["text": "hello", "type": "text/plain"]], "notes"], ["$waitGo"],
            ["openBlob", ["$blob": ["text": "%PDF-1", "type": "application/pdf"]], "Invoice", ["disposition": "download"]], ["$waitGo"],
            ["openBlob", ["$blob": ["text": "<script>alert(1)</script>", "type": "text/html"]], "page.html"],
            ["openBlob", "not a blob"],
        ])
        let reply0_14 = await answer(controller, 0)
        XCTAssertEqual(reply0_14, "ok null")
        let preview = try XCTUnwrap(controller.preview)
        XCTAssertEqual(preview.lastPathComponent, "notes.txt", "the extension of the type")
        XCTAssertEqual(try String(contentsOf: preview, encoding: .utf8), "hello")
        try await go()
        let reply1_15 = await answer(controller, 2)
        XCTAssertEqual(reply1_15, "ok null")
        let shared = try XCTUnwrap(controller.sharedFile)
        XCTAssertEqual(shared.url.lastPathComponent, "Invoice.pdf")
        try await go()
        let reply2_16 = await answer(controller, 4)
        XCTAssertEqual(reply2_16, "ok null")
        let markup = try XCTUnwrap(controller.sharedFile)
        XCTAssertEqual(markup.url.pathExtension, "bin", "markup only as opaque bytes, never rendered")
        XCTAssertFalse(FileManager.default.fileExists(atPath: shared.url.path), "the previous share's copy went")
        let reply3_17 = await answer(controller, 5)
        let refused = try XCTUnwrap(reply3_17)
        XCTAssertTrue(refused.hasPrefix("err openBlob: a Blob is required"), refused)
        controller.sharedFileClosed()
        XCTAssertNil(controller.sharedFile)
        XCTAssertFalse(FileManager.default.fileExists(atPath: markup.url.path), "the share sheet's copy is deleted when it closes")
        controller.close()
        XCTAssertFalse(FileManager.default.fileExists(atPath: preview.path), "and the preview's when the view closes")
    }

    // ---- copyText, openPage: only right after a tap -------------------------------------------

    func testCopyTextNeedsATapAndThenFillsThePasteboard() async throws {
        UIPasteboard.general.string = "before"
        let controller = try run([["copyText", "no tap"], ["$waitGo"], ["copyText", "IBAN FR76 3000"]])
        let reply0_18 = await answer(controller, 0)
        let refused = try XCTUnwrap(reply0_18)
        XCTAssertTrue(refused.hasPrefix("err copyText: only from a click"), refused)
        XCTAssertEqual(UIPasteboard.general.string, "before")
        try await tapThenGo(controller)
        let reply2_19 = await answer(controller, 2)
        XCTAssertEqual(reply2_19, "ok true")
        XCTAssertEqual(UIPasteboard.general.string, "IBAN FR76 3000")
        controller.close()
    }

    func testOpenPageNeedsATapThenAsksTheAppsOwnRoute() async throws {
        var opened: [URL] = []
        let controller = try run([["openPage", "picker"], ["$waitGo"], ["openPage", "picker"]], opened: { opened.append($0) })
        let reply0_20 = await answer(controller, 0)
        let refused = try XCTUnwrap(reply0_20)
        XCTAssertTrue(refused.hasPrefix("err openPage: only right after a tap"), refused)
        try await tapThenGo(controller)
        // Past the tap rule, the page link comes from the app's own `pages/open` route: the
        // stand-in's frame client is signed out, so it stops there and nothing opens.
        let reply2_21 = await answer(controller, 2)
        let reply = try XCTUnwrap(reply2_21)
        XCTAssertTrue(reply.hasPrefix("err"), reply)
        XCTAssertFalse(reply.contains("only right after a tap"), reply)
        XCTAssertTrue(opened.isEmpty)
        controller.close()
    }
}
