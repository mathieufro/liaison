// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// What App Store Connect and App Review read in the built app (S22), and what stays out of
/// a backup (S17): checked on the app bundle the tests run in.
@MainActor
final class ReleaseShapeTests: XCTestCase {
    private var info: [String: Any] { Bundle.main.infoDictionary ?? [:] }

    func testTheAppHasItsIcon() {
        let icons = info["CFBundleIcons"] as? [String: Any]
        let primary = icons?["CFBundlePrimaryIcon"] as? [String: Any]
        XCTAssertEqual(primary?["CFBundleIconName"] as? String, "AppIcon")
        XCTAssertNotNil(Bundle.main.url(forResource: "Assets", withExtension: "car"), "the compiled asset catalog ships")
    }

    /// The Info.plist file as built (`infoDictionary` resolves `~ipad` keys away on an iPhone).
    private var rawInfo: [String: Any] {
        guard let url = Bundle.main.url(forResource: "Info", withExtension: "plist"),
              let data = try? Data(contentsOf: url),
              let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        else { return [:] }
        return plist
    }

    func testIPadSupportsEveryOrientationForMultitasking() {
        let iPad = Set(rawInfo["UISupportedInterfaceOrientations~ipad"] as? [String] ?? [])
        XCTAssertEqual(iPad, [
            "UIInterfaceOrientationPortrait", "UIInterfaceOrientationPortraitUpsideDown",
            "UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight",
        ])
        XCTAssertTrue((rawInfo["UISupportedInterfaceOrientations~iphone"] as? [String] ?? []).contains("UIInterfaceOrientationPortrait"))
    }

    /// The strings manifest the catalog is generated from (the simulator reads the source tree).
    private func keysManifest(file: String = #filePath) throws -> (keys: [String], androidOnly: [String]) {
        let url = URL(fileURLWithPath: file)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("strings/keys.json")
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return (json["keys"] as? [String] ?? [], json["androidOnly"] as? [String] ?? [])
    }

    func testTheBundleCarriesNoAndroidOnlyCopy() throws {
        // S13/D10: no create-workspace or signup copy in the iOS bundle, nor Android's channels.
        // Every key an `androidOnly` entry covers (a prefix ends in "."), present or added later.
        let (keys, androidOnly) = try keysManifest()
        let excluded = keys.filter { key in
            androidOnly.contains { $0.hasSuffix(".") ? key.hasPrefix($0) : key == $0 }
        }
        XCTAssertTrue(excluded.contains("native.signIn.createWorkspace"))
        XCTAssertTrue(excluded.contains { $0.hasPrefix("native.signup.") })
        XCTAssertTrue(excluded.contains { $0.hasPrefix("native.push.android.") })
        for key in excluded {
            XCTAssertEqual(Bundle.main.localizedString(forKey: key, value: nil, table: nil), key, "\(key) ships")
        }
        // Nor any key of a signup or Android-channel family the manifest does not list yet.
        let shipped = try XCTUnwrap(Bundle.main.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: "en"))
        let table = try XCTUnwrap(NSDictionary(contentsOfFile: shipped) as? [String: Any])
        XCTAssertGreaterThan(table.count, 50, "the compiled catalog is read")
        let leaked = table.keys.filter { key in
            key.hasPrefix("native.signup.") || key.hasPrefix("native.push.android.") || key == "native.signIn.createWorkspace"
        }
        XCTAssertEqual(leaked, [], "Android-only copy in the iOS catalog")
        XCTAssertNotEqual(Bundle.main.localizedString(forKey: "kernel.appLockTitle", value: nil, table: nil),
                          "kernel.appLockTitle", "the lookup reaches the catalog")
    }

    func testTheCacheDatabaseIsKeptOutOfBackups() throws {
        let name = "liaison-cache-tests-\(UUID().uuidString.prefix(8)).db"
        let directory = try XCTUnwrap(ProtectedStorage.databaseDirectory())
        defer {
            for suffix in ["", "-wal", "-shm", "-journal"] {
                try? FileManager.default.removeItem(at: directory.appendingPathComponent(name + suffix))
            }
        }
        let cache = LiveServerStore.makeCache(name: name)
        _ = cache.servers()  // the driver opens the file on first use
        let file = directory.appendingPathComponent(name)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), "the driver writes where ProtectedStorage marks")
        XCTAssertTrue(ProtectedStorage.isExcludedFromBackup(directory), "excluding the directory covers its files")
    }
}

/// P2A-12: the delayed close runs inside iOS's background time and closes at once when that
/// time runs out, so the server never keeps a socket for a suspended app.
@MainActor
final class BackgroundCloseTests: XCTestCase {
    private final class FakeBackgroundTasks: BackgroundTasks {
        private(set) var begun = 0
        private(set) var ended: [Int] = []
        var expiration: (@MainActor () -> Void)?
        func begin(expiration: @escaping @MainActor () -> Void) -> Int {
            begun += 1
            self.expiration = expiration
            return begun
        }
        func end(_ id: Int) { ended.append(id) }
    }

    func testTheDelayedCloseHoldsBackgroundTimeAndEndsIt() async {
        let store = FakeServerStore()
        let client = store.signedIn("acme.example.com")
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        let tasks = FakeBackgroundTasks()
        model.backgroundTasks = tasks
        model.backgroundCloseDelay = .milliseconds(30)
        model.start()
        _ = await eventually { client.isRealtimeOpen }
        model.scenePhaseChanged(active: false)
        XCTAssertEqual(tasks.begun, 1)
        let closed = await eventually { !client.isRealtimeOpen }
        XCTAssertTrue(closed)
        XCTAssertEqual(tasks.ended, [1])
    }

    func testRunningOutOfBackgroundTimeClosesAtOnce() async {
        let store = FakeServerStore()
        let client = store.signedIn("acme.example.com")
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        let tasks = FakeBackgroundTasks()
        model.backgroundTasks = tasks
        model.backgroundCloseDelay = .seconds(60)
        model.start()
        _ = await eventually { client.isRealtimeOpen }
        model.scenePhaseChanged(active: false)
        XCTAssertTrue(client.isRealtimeOpen)
        tasks.expiration?()
        XCTAssertFalse(client.isRealtimeOpen)
        XCTAssertEqual(tasks.ended, [1])
    }

    func testComingBackEndsTheBackgroundTime() async {
        let store = FakeServerStore()
        store.signedIn("acme.example.com")
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        let tasks = FakeBackgroundTasks()
        model.backgroundTasks = tasks
        model.backgroundCloseDelay = .seconds(60)
        model.start()
        model.scenePhaseChanged(active: false)
        model.scenePhaseChanged(active: true)
        XCTAssertEqual(tasks.ended, [1])
    }
}
