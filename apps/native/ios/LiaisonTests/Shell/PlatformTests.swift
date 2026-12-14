// SPDX-License-Identifier: FSL-1.1-ALv2
import Security
import XCTest

@testable import Liaison

/// The Keychain store the core keeps its refresh tokens in (S11).
final class KeychainSecureStoreTests: XCTestCase {
    private let store = KeychainSecureStore(service: "sh.liaison.mobile.native.tests")

    override func setUp() { store.removeAll() }
    override func tearDown() { store.removeAll() }

    func testRoundTripOverwriteAndRemove() {
        XCTAssertNil(store.get(key: "liaison.native.session@https://a.example.com"))
        store.set(key: "liaison.native.session@https://a.example.com", value: "{\"refreshToken\":\"r1\"}")
        XCTAssertEqual(store.get(key: "liaison.native.session@https://a.example.com"), "{\"refreshToken\":\"r1\"}")
        store.set(key: "liaison.native.session@https://a.example.com", value: "r2")
        XCTAssertEqual(store.get(key: "liaison.native.session@https://a.example.com"), "r2")
        store.set(key: "other", value: "x")
        store.remove(key: "liaison.native.session@https://a.example.com")
        XCTAssertNil(store.get(key: "liaison.native.session@https://a.example.com"))
        XCTAssertEqual(store.get(key: "other"), "x", "remove touches one key only")
    }

    func testItemsAreThisDeviceOnlyAfterFirstUnlock() {
        store.set(key: "k", value: "v")
        XCTAssertEqual(store.accessibility(of: "k"), kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        store.set(key: "k", value: "v2")
        XCTAssertEqual(store.accessibility(of: "k"), kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    }

    func testServicesAreSeparate() {
        let other = KeychainSecureStore(service: "sh.liaison.mobile.native.tests.other")
        defer { other.removeAll() }
        store.set(key: "k", value: "mine")
        XCTAssertNil(other.get(key: "k"))
    }

    func testTokensNeverNameTheSharedGroup() {
        // Items are stored without an access group, so they land in the app's own (first)
        // keychain group, which the notification service extension's entitlements do not
        // name (NotificationServiceTargetTests checks the entitlement files).
        let source = try? String(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().appendingPathComponent("Liaison/Core/KeychainSecureStore.swift"),
            encoding: .utf8)
        XCTAssertNotNil(source)
        XCTAssertFalse(source?.contains("kSecAttrAccessGroup") ?? true)
    }
}

/// What App Review reads in the bundle (S19, S22).
final class BundleDeclarationTests: XCTestCase {
    func testTheFiveUsageDescriptionsAreDeclaredAndLocalized() {
        for key in ["NSCameraUsageDescription", "NSFaceIDUsageDescription", "NSMicrophoneUsageDescription",
                    "NSPhotoLibraryUsageDescription", "NSPhotoLibraryAddUsageDescription"] {
            let value = Bundle.main.object(forInfoDictionaryKey: key) as? String
            XCTAssertFalse((value ?? "").isEmpty, "\(key) missing")
            XCTAssertTrue(value?.hasPrefix("Liaison ") ?? false, "\(key) reads as a sentence about Liaison")
        }
    }

    func testExportComplianceAndVersion() {
        // Calls bundle WebRTC, which encrypts media (DTLS-SRTP) with its own library, not the OS's:
        // the app declares non-exempt (standard) encryption.
        XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: "ITSAppUsesNonExemptEncryption") as? Bool, true)
        // The code App Store Connect returned for the approved declaration: an upload without it is refused.
        XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: "ITSEncryptionExportComplianceCode") as? String,
                       "a428b84e-157b-49f5-a5c9-4b6768d51e78")
        XCTAssertTrue(AppVersion.current.hasPrefix("2."), "native iOS ships as 2.Y.Z (S28)")
        XCTAssertEqual(AppVersion.current.split(separator: ".").count, 3)
    }

    func testPrivacyManifestDeclaresTheRequiredReasonAPIs() throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let plist = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: Any])
        XCTAssertEqual(plist["NSPrivacyTracking"] as? Bool, false)
        let types = (plist["NSPrivacyAccessedAPITypes"] as? [[String: Any]] ?? []).compactMap { $0["NSPrivacyAccessedAPIType"] as? String }
        XCTAssertEqual(Set(types), [
            "NSPrivacyAccessedAPICategoryUserDefaults",
            "NSPrivacyAccessedAPICategorySystemBootTime",
            "NSPrivacyAccessedAPICategoryFileTimestamp",
        ])
    }
}

/// D10: iOS 2.0 signs in and joins; it never creates a workspace.
final class NoCreateWorkspaceRouteTests: XCTestCase {
    func testOnboardingHasNoCreateStep() {
        let names = OnboardingStep.allCases.map { "\($0)".lowercased() }
        XCTAssertFalse(names.isEmpty)
        for name in names {
            XCTAssertFalse(name.contains("create") || name.contains("signup") || name.contains("activation"), name)
        }
    }

    func testNoAppSourceCallsTheSignupRoutes() throws {
        let appDir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Liaison")
        let files = try XCTUnwrap(FileManager.default.enumerator(at: appDir, includingPropertiesForKeys: nil))
            .compactMap { $0 as? URL }
            .filter { $0.pathExtension == "swift" }
        XCTAssertGreaterThan(files.count, 10, "the scan reached the app sources")
        for file in files {
            let text = try String(contentsOf: file, encoding: .utf8)
            for banned in ["/api/native/signup", "signup.start", "createWorkspace", "CreateWorkspace"] {
                XCTAssertFalse(text.contains(banned), "\(file.lastPathComponent) mentions \(banned)")
            }
        }
    }
}
