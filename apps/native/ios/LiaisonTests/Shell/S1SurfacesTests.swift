// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// The S1 surfaces on iOS: Help (tab:kernel:help), the not-found page (gate:route-not-found) and
/// a project's Automations (app-tab:projects:automations), as drawn and over the stand-in server.
@MainActor
final class S1SurfacesTests: XCTestCase {
    private static let phone = CGSize(width: 402, height: 874)

    override func setUp() {
        RenderHarness.enableAccessibilityTree()
    }

    private func nodes(_ view: some View) -> [(id: String, label: String)] {
        let host = UIHostingController(rootView: AnyView(NavigationStack { view }))
        let frame = CGRect(origin: .zero, size: Self.phone)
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

    private static let indexJSON = #"""
    {"landing":{"url":"","title":"Liaison docs"},"sections":[{"title":"Start","pages":[{"url":"start/first-steps","title":"First steps"}]}],
     "entries":[{"url":"start/first-steps","title":"First steps","section":"Start","description":"Sign in.","headings":[{"depth":2,"text":"Your Home","id":"home"}],"text":"Open Home."}]}
    """#

    private func index() -> HelpDocsIndex { HelpDocs.shared.indexOfJson(text: Self.indexJSON) }

    func testHelpListsTheContentsAndSearches() {
        let help = HelpModel(index: index())
        let ids = nodes(HelpIndexView(help: help)).map(\.id)
        XCTAssertTrue(ids.contains("help.landing"))
        XCTAssertTrue(ids.contains("help.page.start/first-steps"))
        help.query = "home"
        XCTAssertEqual(help.hits.first?.heading?.id, "home")
        help.query = "zebra"
        XCTAssertTrue(nodes(HelpIndexView(help: help)).map(\.id).contains("help.noResults"))
    }

    func testOnlyThisServersDocsLinksOpenInTheApp() {
        let origin = "https://acme.example.com"
        XCTAssertEqual(HelpPageScreen.docsTarget(URL(string: "https://acme.example.com/help/apps/mail#x")!, origin: origin)?.url, "apps/mail")
        XCTAssertNil(HelpPageScreen.docsTarget(URL(string: "https://other.example.com/help/apps/mail")!, origin: origin))
        XCTAssertNil(HelpPageScreen.docsTarget(URL(string: "https://acme.example.com/settings")!, origin: origin))
        XCTAssertTrue(HelpDocs.shared.isProductSite(href: "https://liaison.sh/pricing"))
    }

    func testAPathNoPageAnswersIsNotFound() {
        XCTAssertTrue(RouteNotFound.shared.isUnknownHere(path: "/nope", directory: AddOnDirectory(addOns: [], unavailable: [])))
        XCTAssertFalse(RouteNotFound.shared.isUnknownHere(path: "/settings/billing", directory: AddOnDirectory(addOns: [], unavailable: [])))
        XCTAssertFalse(RouteNotFound.shared.isUnknownHere(path: "/nope", directory: nil))
    }

    func testAutomationsListSwitchesAndCreates() async {
        let stub = StubProjectsClient()
        let model = AutomationsModel(client: stub, projectId: "p-app")
        await model.load()
        XCTAssertEqual(model.rows?.map(\.id), ["r-assign", "r-remind"])
        let remind = model.rows![1]
        await model.setEnabled(remind, true)
        XCTAssertEqual(model.rows?.first { $0.id == "r-remind" }?.enabled, true)
        XCTAssertFalse(model.refused)

        await model.loadTemplates()
        model.start(model.templates!.first!)
        XCTAssertEqual(ProjectAutomations.shared.missingStatuses(d: model.draft!), ["Ready for QA"])
        let refusedSave = await model.save()
        XCTAssertFalse(refusedSave, "a status still to choose stops the create")
        model.choose(label: "Ready for QA", statusId: "s-review")
        let created = await model.save()
        XCTAssertTrue(created)
        XCTAssertEqual(stub.createdAutomations.count, 1)
    }

    func testARefusedSwitchSaysSoAndShowsTheServersState() async {
        let stub = StubProjectsClient()
        let model = AutomationsModel(client: stub, projectId: "p-app")
        await model.load()
        stub.failNext = .server
        await model.setEnabled(model.rows![0], false)
        XCTAssertTrue(model.refused)
        XCTAssertEqual(model.rows?.first { $0.id == "r-assign" }?.enabled, true)
    }
}
