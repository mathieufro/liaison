// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// S18: receipts the extension queued go out when the app comes to the front and after the
/// registrations; a server's sign-out takes its notifications, queue and credential with it.
@MainActor
final class ReceiptFlushTests: XCTestCase {
    private var queueDir: URL!
    private var receipts: ReceiptStore!
    private var posted: [ReceiptStore.QueuedReceipt] = []

    override func setUp() async throws {
        queueDir = FileManager.default.temporaryDirectory.appendingPathComponent("receipts-\(UUID().uuidString)", isDirectory: true)
        receipts = ReceiptStore(service: "sh.liaison.mobile.receipts.flush-tests", accessGroup: nil, queueDirectory: queueDir)
        posted = []
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: queueDir)
    }

    private func hub(_ result: ReceiptStore.PostResult = .sent) -> PushHub {
        PushHub(receipts: receipts) { [weak self] receipt in
            self?.posted.append(receipt)
            return result
        }
    }

    func testAFlushPostsWhatWaitedAndDropsWhatExpired() async {
        receipts.enqueue(origin: "https://acme.example.com", notificationId: "n1", outcome: "received", appState: "nse")
        receipts.enqueue(origin: "https://acme.example.com", notificationId: "old", outcome: "received", appState: "nse",
                         at: Date().addingTimeInterval(-ReceiptStore.queueMaxAge - 60))
        await hub().flushReceipts()
        XCTAssertEqual(posted.map(\.notificationId), ["n1"])
        XCTAssertTrue(receipts.queued().isEmpty)
    }

    func testAReceiptWorthARetryStaysQueued() async {
        receipts.enqueue(origin: "https://acme.example.com", notificationId: "n1", outcome: "received", appState: "nse")
        await hub(.retry).flushReceipts()
        XCTAssertEqual(receipts.queued().count, 1)
    }

    func testTheAppBecomingActiveDrainsTheQueue() async {
        receipts.enqueue(origin: "https://acme.example.com", notificationId: "n1", outcome: "received", appState: "nse")
        let model = AppModel(servers: FakeServerStore(), cloud: FakeCloudSignIn())
        let hub = hub()
        hub.attach(model)
        model.scenePhaseChanged(active: true)
        let drained = await eventually { self.receipts.queued().isEmpty }
        XCTAssertTrue(drained)
        XCTAssertEqual(posted.map(\.notificationId), ["n1"])
    }

    func testTheRegistrationsFlushAfterwards() async {
        let push = PushCoordinator(system: FakePushSystem(), receipts: FakeReceiptCredentials(), defaults: freshDefaults())
        var flushes = 0
        push.receiptFlush = { flushes += 1 }
        let store = FakeServerStore()
        let client = store.signedIn("acme.example.com")
        push.signedInClients = { [client] }
        await push.didReceiveToken(hex: "beef")
        XCTAssertEqual(flushes, 1)
        await push.appBecameActive()
        XCTAssertEqual(flushes, 2)
    }

    func testRemoveQueuedForAnOriginKeepsTheOthers() {
        receipts.enqueue(origin: "https://acme.example.com", notificationId: "a", outcome: "received", appState: nil)
        receipts.enqueue(origin: "https://other.example.org", notificationId: "b", outcome: "received", appState: nil)
        receipts.removeQueued(origin: "https://acme.example.com")
        XCTAssertEqual(receipts.queued().map(\.receipt.notificationId), ["b"])
    }

    func testTheQueueDirectoryIsKeptOutOfBackups() {
        receipts.enqueue(origin: "https://acme.example.com", notificationId: "a", outcome: "received", appState: nil)
        XCTAssertTrue(ProtectedStorage.isExcludedFromBackup(queueDir))
    }

    // ---- sign-out --------------------------------------------------------------------

    func testASignOutTakesItsNotificationsQueueAndCredential() async {
        let system = FakePushSystem()
        let credentials = FakeReceiptCredentials()
        let push = PushCoordinator(system: system, receipts: credentials, defaults: freshDefaults())
        let store = FakeServerStore()
        let acme = store.parse("acme.example.com")!
        credentials.setCredential(.init(credential: "lnr", deviceId: "d"), for: acme.origin)
        await push.didSignOut(of: acme, remaining: 1)
        XCTAssertNil(credentials.stored[acme.origin])
        XCTAssertEqual(credentials.clearedQueues, [acme.origin])
        XCTAssertEqual(system.removedDelivered, [acme.origin], "only that server's notifications")
        await push.didSignOut(of: acme, remaining: 0)
        XCTAssertEqual(system.removedDelivered.last, .some(nil), "the last server out clears them all")
    }

    func testASessionEndingOnAServerThatIsNotCurrentDropsItsCredentialAndReRegistersTheRest() async {
        let store = FakeServerStore()
        let acme = store.signedIn("acme.example.com")
        let other = store.signedIn("other.example.org")
        store.setCurrent(acme.address)
        let credentials = FakeReceiptCredentials()
        let push = PushCoordinator(system: FakePushSystem(), receipts: credentials, defaults: freshDefaults())
        let model = AppModel(servers: store, cloud: FakeCloudSignIn(), push: push)
        model.start()
        await push.didReceiveToken(hex: "beef")
        XCTAssertNotNil(credentials.stored[other.address.origin])
        let before = acme.pushRegistrations.count
        other.endSessionRemotely()
        let dropped = await eventually { credentials.stored[other.address.origin] == nil }
        XCTAssertTrue(dropped)
        let reRegistered = await eventually { acme.pushRegistrations.count > before }
        XCTAssertTrue(reRegistered)
        XCTAssertEqual(acme.pushRegistrations.last?.multiServer, false)
        XCTAssertEqual(model.phase, .signedIn, "the current server stays")
    }

    // ---- the extension ---------------------------------------------------------------

    func testAPushForASignedOutServerShowsOnlyTheGenericCopy() {
        let alert = PushContent.alert(
            title: "Acme", body: "Camille: the contract is attached", category: "liaison.dm",
            userInfo: ["serverLabel": "Acme", "type": "dm"], serverSignedIn: false) { key in "<\(key)>" }
        XCTAssertEqual(alert, .init(title: PushContent.redactedTitle, body: "<native.push.redactedDm>"))
    }

    func testAPushForASignedInServerIsShownAsSent() {
        let alert = PushContent.alert(
            title: "Acme", body: "Camille: hi", category: "liaison.dm", userInfo: [:], serverSignedIn: true) { $0 }
        XCTAssertEqual(alert, .init(title: "Acme", body: "Camille: hi"))
    }
}
