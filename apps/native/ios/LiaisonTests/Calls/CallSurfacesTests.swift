// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCalls
import SwiftUI
import XCTest

@testable import Liaison

/// The call surfaces as they are drawn (accessibility tree of a hosted window): the strip
/// and the calls toast at the window's root, whatever it shows, and the stage's alone card,
/// "+N" and control bar.
@MainActor
final class CallSurfacesTests: XCTestCase {
    private static let phone = CGSize(width: 402, height: 874)

    override func setUp() {
        RenderHarness.enableAccessibilityTree()
    }

    /// The identifiers and labels drawn by `view` in a phone-sized window.
    private func nodes(_ view: some View, size: CGSize = CallSurfacesTests.phone) -> [(id: String, label: String)] {
        let host = UIHostingController(rootView: AnyView(view))
        let frame = CGRect(origin: .zero, size: size)
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: frame)
        window.frame = frame
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = frame
        host.view.layoutIfNeeded()
        RenderHarness.settle(1)
        let found = RenderHarness.accessibilityNodes(window)
        window.isHidden = true
        return found
    }

    private func controller(_ call: CallSnapshot?) -> CallsController {
        let engine = StubCallEngine(calls: call.map { [$0] } ?? [])
        let calls = CallsController(engine: engine, server: StubCallServer())
        calls.microphoneAllowed = { true }
        engine.onChange = { [weak calls] in calls?.engineChanged() }
        calls.engineChanged()
        return calls
    }

    private func model(calls: CallsController) -> AppModel {
        let model = AppModel(servers: FakeServerStore(), cloud: FakeCloudSignIn())
        model.calls = calls
        model.start()
        return model
    }

    /// CALI-8 / CALI-1: on sign-in (Add server, a sign-out elsewhere) the live call keeps its strip.
    func testTheStripStaysWhenTheWindowShowsSignIn() {
        let calls = controller(StubCalls.call(people: 2))
        calls.minimise()
        let model = model(calls: calls)
        XCTAssertEqual(model.phase, .onboarding)
        let defaults = UserDefaults(suiteName: "liaison.tests.callsurfaces")!
        defaults.removePersistentDomain(forName: "liaison.tests.callsurfaces")
        let ids = nodes(RootView(model: model, lock: AppLock(defaults: defaults, authenticator: FakeAuthenticator())))
            .map(\.id)
        XCTAssertTrue(ids.contains("call.strip"), "the live call's strip is drawn over sign-in: \(ids)")
    }

    /// CALI-5: a start that failed says so where the person is (the call screen is not up).
    func testAFailedStartsToastShowsWithoutTheCallScreen() {
        let calls = controller(nil)
        calls.toast = ToastMessage(text: String(localized: "native.calls.noConnection"))
        let model = model(calls: calls)
        let found = nodes(Color.clear.callSurfaces(app: model))
        XCTAssertTrue(found.contains { $0.id == "toast" }, "the toast is drawn: \(found.map(\.id))")
    }

    private func stage(_ call: CallSnapshot, preference: StagePreference = .auto, group: Bool = true) -> some View {
        let stage = CallStageModel()
        stage.preference = preference
        stage.update(participants: call.participants, now: 0)
        return CallStageView(call: call, context: CallContext(title: call.title, group: group, ringable: []), stage: stage,
                             now: Date(timeIntervalSince1970: 1_780_000_000), live: false)
    }

    /// S6: alone, a designed card says so and offers Ring… and Invite a guest.
    func testAloneShowsTheWaitingCard() {
        let ids = nodes(stage(StubCalls.call(people: 1))).map(\.id)
        XCTAssertTrue(ids.contains("call.alone"), "\(ids)")
        XCTAssertTrue(ids.contains("call.alone.invite"))
        XCTAssertTrue(ids.contains("call.alone.ring"))
        XCTAssertFalse(nodes(stage(StubCalls.call(people: 3))).map(\.id).contains("call.alone"))
    }

    /// The grid's 25 cap: 30 people show 24 tiles and a "+N".
    func testThirtyPeopleShowAPlusN() {
        let found = nodes(stage(StubCalls.call(people: 30), preference: .tiled))
        XCTAssertEqual(found.filter { $0.id == "call.overflow" }.count, 1, "\(found.map(\.id))")
        XCTAssertEqual(found.filter { $0.id.hasPrefix("call.tile.") }.count, 24)
    }

    /// CALI-14: Share cannot work on this phone yet: it is not in the control bar.
    func testShareIsNotALiveControl() {
        let ids = nodes(stage(StubCalls.call(people: 3))).map(\.id)
        XCTAssertTrue(ids.contains("call.leave"), "\(ids)")
        XCTAssertFalse(ids.contains("call.share"))
    }
}
