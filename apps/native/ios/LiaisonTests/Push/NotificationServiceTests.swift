// SPDX-License-Identifier: FSL-1.1-ALv2
import UserNotifications
import XCTest

@testable import Liaison

/// The extension's pure logic (PushShared, compiled into the app too) and its target's
/// shape: plain Swift, no core, only the receipt credentials (S18).
final class NotificationServiceLogicTests: XCTestCase {
    private func localize(_ key: String) -> String { "<\(key)>" }

    func testARedactedPushGetsTheAppsCopyForItsKind() {
        let cases: [(String?, String?, String)] = [
            ("liaison.mention", "mention", "native.push.redactedMention"),
            ("liaison.dm", "dm", "native.push.redactedDm"),
            ("liaison.approval", "approval", "native.push.redactedApproval"),
            ("liaison.attention", "attention", "native.push.redactedAttention"),
            ("liaison.node_session", "node_session", "native.push.redactedSession"),
            (nil, "dm", "native.push.redactedDm"),
            ("", "mention", "native.push.redactedMention"),
            ("other.category", nil, "native.push.redactedAttention"),
            (nil, nil, "native.push.redactedAttention"),
        ]
        for (category, type, key) in cases {
            XCTAssertEqual(PushContent.redactedCopyKey(category: category, type: type), key, "\(category ?? "-") \(type ?? "-")")
        }
        let alert = PushContent.alert(
            title: "Liaison", body: "New message", category: "liaison.mention", userInfo: ["serverLabel": " Acme ", "type": "mention"],
            localize: localize)
        XCTAssertEqual(alert, .init(title: "Acme", body: "<native.push.redactedMention>"))
        let unlabelled = PushContent.alert(title: "Liaison", body: "New message", category: "liaison.dm", userInfo: [:], localize: localize)
        XCTAssertEqual(unlabelled, .init(title: "Liaison", body: "<native.push.redactedDm>"))
    }

    func testAPushWithTextIsShownAsSent() {
        let alert = PushContent.alert(
            title: "Amina Cherif", body: "Can you check the invoice?", category: "liaison.dm", userInfo: ["serverLabel": "Acme"],
            localize: localize)
        XCTAssertEqual(alert, .init(title: "Amina Cherif", body: "Can you check the invoice?"))
        XCTAssertFalse(PushContent.isRedacted(title: "Liaison", body: "New message from Amina"))
    }

    func testOriginsAndReceiptTargets() {
        XCTAssertEqual(PushContent.origin(of: "HTTPS://Acme.Example.com:443/x"), "https://acme.example.com")
        XCTAssertEqual(PushContent.origin(of: "http://localhost:3000"), "http://localhost:3000")
        XCTAssertNil(PushContent.origin(of: "liaison://thread/1"))
        XCTAssertNil(PushContent.origin(of: nil))
        let target = PushContent.receiptTarget(["notificationId": "n1", "server": "https://acme.example.com"])
        XCTAssertEqual(target?.origin, "https://acme.example.com")
        XCTAssertEqual(target?.notificationId, "n1")
        XCTAssertNil(PushContent.receiptTarget(["server": "https://acme.example.com"]))
        XCTAssertNil(PushContent.receiptTarget(["notificationId": "n1"]))
    }

    func testTheReceiptRequestIsSignedWithTheReceiptCredentialOnly() throws {
        let request = try XCTUnwrap(ReceiptStore.request(
            origin: "https://acme.example.com", notificationId: "n1", outcome: "received", appState: "nse",
            credential: .init(credential: "lnr_abc", deviceId: "d1")))
        XCTAssertEqual(request.url?.absoluteString, "https://acme.example.com/api/notifications/receipts")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer lnr_abc")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: String])
        XCTAssertEqual(body, ["notificationId": "n1", "outcome": "received", "deviceId": "d1", "appState": "nse", "surface": "ios"])
    }

    // ---- the extension's signed-in check (P2F-9), through the code path it runs ----------

    private struct FakeLookup: ReceiptCredentialLookup {
        var held: [String: ReceiptStore.Credential] = [:]
        func credential(for origin: String) -> ReceiptStore.Credential? { held[origin] }
    }

    private func push(server: String?) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = "Amina Cherif"
        content.subtitle = "Acme"
        content.body = "Can you check the invoice?"
        content.categoryIdentifier = "liaison.dm"
        var info: [AnyHashable: Any] = ["type": "dm", "serverLabel": "Acme"]
        if let server { info["server"] = server }
        content.userInfo = info
        return content
    }

    func testTheExtensionShowsTheTextOnlyWhileTheDeviceHoldsTheServersCredential() {
        let held = FakeLookup(held: ["https://acme.example.com": .init(credential: "lnr_1", deviceId: "d1")])
        let signedIn = push(server: "https://acme.example.com/")
        XCTAssertTrue(PushContent.prepare(signedIn, credentials: held, localize: localize))
        XCTAssertEqual(signedIn.title, "Amina Cherif")
        XCTAssertEqual(signedIn.body, "Can you check the invoice?")
        XCTAssertEqual(signedIn.subtitle, "Acme")

        let signedOut = push(server: "https://acme.example.com")
        XCTAssertFalse(PushContent.prepare(signedOut, credentials: FakeLookup(), localize: localize))
        XCTAssertEqual(signedOut.title, "Liaison")
        XCTAssertEqual(signedOut.body, "<native.push.redactedDm>")
        XCTAssertEqual(signedOut.subtitle, "", "nothing about the message is left")
        XCTAssertTrue(signedOut.attachments.isEmpty)

        let other = push(server: "https://other.example.com")
        XCTAssertFalse(PushContent.prepare(other, credentials: held, localize: localize), "another server's credential does not count")

        let unnamed = push(server: nil)
        XCTAssertTrue(PushContent.prepare(unnamed, credentials: FakeLookup(), localize: localize), "a payload naming no server is not judged")
        XCTAssertEqual(unnamed.body, "Can you check the invoice?")
    }

    func testTheExtensionReadsTheCredentialFromTheKeychainStore() {
        let store = ReceiptStore(service: "sh.liaison.mobile.receipts.nse-tests", accessGroup: nil, queueDirectory: nil)
        defer { for o in store.origins() { store.deleteCredential(for: o) } }
        let before = push(server: "https://acme.example.com")
        XCTAssertFalse(PushContent.prepare(before, credentials: store, localize: localize))
        store.setCredential(.init(credential: "lnr_1", deviceId: "d1"), for: "https://acme.example.com")
        let after = push(server: "https://acme.example.com")
        XCTAssertTrue(PushContent.prepare(after, credentials: store, localize: localize))
        XCTAssertEqual(after.body, "Can you check the invoice?")
    }

    func testStatusesSortIntoSentRetryAndDrop() {
        XCTAssertEqual(ReceiptStore.result(status: 204), .sent)
        XCTAssertEqual(ReceiptStore.result(status: nil), .retry)
        for status in [408, 429, 500, 503] { XCTAssertEqual(ReceiptStore.result(status: status), .retry) }
        for status in [400, 401, 403, 404] { XCTAssertEqual(ReceiptStore.result(status: status), .drop) }
    }

    func testTheCredentialRoundTripsInTheKeychain() {
        let store = ReceiptStore(service: "sh.liaison.mobile.receipts.tests", accessGroup: nil, queueDirectory: nil)
        defer { for o in store.origins() { store.deleteCredential(for: o) } }
        XCTAssertNil(store.credential(for: "https://acme.example.com"))
        XCTAssertEqual(store.setCredential(.init(credential: "lnr_1", deviceId: "d1"), for: "https://acme.example.com"), errSecSuccess)
        store.setCredential(.init(credential: "lnr_2", deviceId: "d2"), for: "https://acme.example.com")
        XCTAssertEqual(store.credential(for: "https://acme.example.com"), .init(credential: "lnr_2", deviceId: "d2"))
        XCTAssertEqual(store.origins(), ["https://acme.example.com"])
        store.deleteCredential(for: "https://acme.example.com")
        XCTAssertNil(store.credential(for: "https://acme.example.com"))
    }

    @MainActor
    func testTheQueueKeepsRetriesAndDropsSentRefusedAndExpired() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("receipt-queue-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = ReceiptStore(service: "sh.liaison.mobile.receipts.tests", accessGroup: nil, queueDirectory: dir)
        let now = Date()
        store.enqueue(origin: "https://a.example.com", notificationId: "sent", outcome: "received", appState: "nse", at: now)
        store.enqueue(origin: "https://a.example.com", notificationId: "retry", outcome: "received", appState: nil, at: now.addingTimeInterval(1))
        store.enqueue(origin: "https://a.example.com", notificationId: "refused", outcome: "shown", appState: "foreground", at: now.addingTimeInterval(2))
        store.enqueue(origin: "https://a.example.com", notificationId: "old", outcome: "received", appState: nil, at: now.addingTimeInterval(-90_000))
        XCTAssertEqual(Set(store.queued().map(\.receipt.notificationId)), ["sent", "retry", "refused", "old"])
        var posted: [String] = []
        await ReceiptFlusher.flush(store, now: now.addingTimeInterval(3)) { receipt in
            posted.append(receipt.notificationId)
            switch receipt.notificationId {
            case "sent": return .sent
            case "retry": return .retry
            default: return .drop
            }
        }
        XCTAssertEqual(Set(posted), ["sent", "retry", "refused"], "the expired one is not posted")
        XCTAssertEqual(store.queued().map(\.receipt.notificationId), ["retry"])
    }
}

/// The extension target, read from the project and the built app.
final class NotificationServiceTargetTests: XCTestCase {
    private var iosDir: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    }

    private func read(_ path: String) throws -> String {
        try String(contentsOf: iosDir.appendingPathComponent(path), encoding: .utf8)
    }

    /// The pbxproj block of the extension's build configurations.
    private func extensionSettings() throws -> [String] {
        let project = try read("Liaison.xcodeproj/project.pbxproj")
        return project.components(separatedBy: "isa = XCBuildConfiguration;")
            .filter { $0.contains("PRODUCT_BUNDLE_IDENTIFIER = sh.liaison.mobile.nse;") }
    }

    func testTheExtensionDoesNotLinkTheCore() throws {
        let configs = try extensionSettings()
        XCTAssertEqual(configs.count, 2, "Debug and Release")
        for config in configs {
            let settings = String(config.prefix(while: { $0 != "}" }))
            XCTAssertFalse(settings.contains("LiaisonCore"), settings)
            XCTAssertFalse(settings.contains("FRAMEWORK_SEARCH_PATHS"), settings)
        }
        let project = try read("Liaison.xcodeproj/project.pbxproj")
        let target = try XCTUnwrap(project.range(of: "/* NotificationService */ = {\n\t\t\tisa = PBXNativeTarget;"))
        let block = String(project[target.upperBound...].prefix(while: { $0 != "}" }))
        XCTAssertFalse(block.contains("Compile Kotlin core"), "no Gradle phase")
        XCTAssertFalse(block.contains("packageProductDependencies = (\n\t\t\t\t"), "no package")
        for folder in ["NotificationService", "PushShared"] {
            let files = try FileManager.default.contentsOfDirectory(atPath: iosDir.appendingPathComponent(folder).path)
                .filter { $0.hasSuffix(".swift") }
            XCTAssertFalse(files.isEmpty, folder)
            for file in files {
                let text = try read("\(folder)/\(file)")
                XCTAssertFalse(text.contains("import LiaisonCore"), "\(folder)/\(file)")
            }
        }
    }

    func testTheBuiltExtensionCarriesNoCoreSymbol() throws {
        let plugins = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let appex = plugins.appendingPathComponent("NotificationService.appex")
        let bundle = try XCTUnwrap(Bundle(url: appex), "the app embeds the extension")
        XCTAssertEqual(bundle.bundleIdentifier, "sh.liaison.mobile.nse")
        let files = try XCTUnwrap(FileManager.default.enumerator(at: appex, includingPropertiesForKeys: nil))
            .compactMap { $0 as? URL }
        let binaries = files.filter { $0.lastPathComponent.hasPrefix("NotificationService") && !$0.hasDirectoryPath }
        XCTAssertFalse(binaries.isEmpty)
        for binary in binaries {
            let data = try Data(contentsOf: binary)
            XCTAssertNil(data.range(of: Data("LiaisonCore".utf8)), "\(binary.lastPathComponent) references the core")
        }
        XCTAssertFalse(files.contains { $0.lastPathComponent == "LiaisonCore.framework" })
    }

    func testTheExtensionReadsTheRedactionCopyInItsOwnBundle() throws {
        let appex = try XCTUnwrap(Bundle.main.builtInPlugInsURL?.appendingPathComponent("NotificationService.appex"))
        let bundle = try XCTUnwrap(Bundle(url: appex))
        for key in ["native.push.redactedMention", "native.push.redactedDm", "native.push.redactedApproval",
                    "native.push.redactedAttention", "native.push.redactedSession"] {
            let value = bundle.localizedString(forKey: key, value: nil, table: nil)
            XCTAssertNotEqual(value, key, "\(key) missing from the extension's catalog")
        }
        let fr = try XCTUnwrap(bundle.path(forResource: "fr", ofType: "lproj").flatMap(Bundle.init(path:)))
        XCTAssertEqual(fr.localizedString(forKey: "native.push.redactedDm", value: nil, table: nil), "Vous avez un nouveau message")
    }

    func testTheAppClaimsTheLiaisonScheme() throws {
        let types = try XCTUnwrap(Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]])
        XCTAssertTrue(types.contains { ($0["CFBundleURLSchemes"] as? [String])?.contains("liaison") == true })
        XCTAssertEqual(AppStore.pageURL.absoluteString, "https://apps.apple.com/app/id6812669320")
    }

    func testEntitlementsKeepTheSessionsOutOfTheExtensionsReach() throws {
        func plist(_ path: String) throws -> [String: Any] {
            let data = try Data(contentsOf: iosDir.appendingPathComponent(path))
            return try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        }
        let app = try plist("Config/Liaison.entitlements")
        let nse = try plist("Config/NotificationService.entitlements")
        XCTAssertEqual(app["aps-environment"] as? String, "development")
        XCTAssertEqual(app["keychain-access-groups"] as? [String], [
            "$(AppIdentifierPrefix)sh.liaison.mobile", "$(AppIdentifierPrefix)sh.liaison.mobile.shared",
        ], "the app's own group first: tokens default to it")
        XCTAssertEqual(nse["keychain-access-groups"] as? [String], ["$(AppIdentifierPrefix)sh.liaison.mobile.shared"])
        XCTAssertEqual(app["com.apple.security.application-groups"] as? [String], ["group.sh.liaison.mobile"])
        XCTAssertEqual(nse["com.apple.security.application-groups"] as? [String], ["group.sh.liaison.mobile"])
        XCTAssertNil(nse["aps-environment"])
        XCTAssertEqual(app["com.apple.developer.associated-domains"] as? [String], ["applinks:*.liaison.sh"],
                       "the Apps index's universal links open the app (4.7.4)")
        XCTAssertNil(nse["com.apple.developer.associated-domains"])
        let project = try read("Liaison.xcodeproj/project.pbxproj")
        let teamPattern = try NSRegularExpression(pattern: "DEVELOPMENT_TEAM = ([A-Z0-9]{10});")
        let teams = teamPattern.matches(in: project, range: NSRange(project.startIndex..., in: project))
            .map { (project as NSString).substring(with: $0.range(at: 1)) }
        XCTAssertEqual(teams.count, 2, "team on the project")
        XCTAssertEqual(Set(teams).count, 1, "one team for both configurations")
        XCTAssertEqual(project.components(separatedBy: "PRODUCT_BUNDLE_IDENTIFIER = sh.liaison.mobile;").count - 1, 2, "1.0's App ID")
    }
}
