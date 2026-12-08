// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import SwiftUI
import XCTest
@testable import Liaison

/// T6.3 on iOS: links, detail links and frame `openTab`s resolve to add-on views through the
/// shared `AddOnDirectory`; every bundled app's view path is a universal link the router opens
/// in the container; settings pages of an add-on draw its own block in its frame and show the
/// one update row when the app needs more (N+1); and the iOS app never calls the App store
/// routes (D2: DPLA 3.3.1(B)(c), install stays on Android and the web).
@MainActor
final class AddOnsTests: XCTestCase {
    private let dir = StubAddOns.directory
    private static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() // ios/
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() // repo root

    // MARK: Router resolution

    func testAViewLinkResolvesToItsTabTypeAndAParamPatternCapturesTheId() {
        let calls = dir.resolve(path: "/parity-fixture/calls")
        XCTAssertEqual(calls?.app.name, "parity-fixture")
        XCTAssertEqual(calls?.exportName, "Fixture")
        XCTAssertEqual(calls?.title, "Host calls")
        let run = dir.resolve(path: "/parity-fixture/run/r-42")
        XCTAssertEqual(run?.path, "/parity-fixture/run/r-42")
        XCTAssertEqual(run.map { SwiftAddOns.shared.propsText(view: $0) }, #"{"entityId":"r-42"}"#)
        XCTAssertNil(dir.resolve(path: "/no-ui"), "an add-on with nothing to draw here stays on the web")
        XCTAssertNil(dir.resolve(path: "/tickets"), "a kernel path is not an add-on's")
        // An app's own filter in the page URL keeps its view, and the frame reads the query (P8-F93).
        XCTAssertEqual(dir.resolve(path: "/parity-fixture/calls?x=1")?.path, "/parity-fixture/calls?x=1")
        XCTAssertNil(dir.resolve(path: "/parity-fixture/calls?x=<b>"), "a query outside URL-safe characters")
    }

    func testDetailAndOpenTabGoThroughTheSameDirectory() {
        let detail = dir.detail(app: "parity-fixture", entity: "item", id: "i 1", orderId: nil)
        XCTAssertEqual(detail?.path, "/detail/parity-fixture/item/i%201")
        XCTAssertEqual(detail?.exportName, "Fixture")
        XCTAssertNil(dir.detail(app: "parity-fixture", entity: "unknown", id: "x", orderId: nil))
        // A frame's openTab names the type as the web registry does: `<app>:<type>`, its own app only.
        XCTAssertEqual(dir.frameTab(app: "parity-fixture", type: "parity-fixture:run", entityId: "r1", label: nil)?.path, "/parity-fixture/run/r1")
        XCTAssertNil(dir.frameTab(app: "parity-fixture", type: "run", entityId: "r1", label: nil))
        XCTAssertNil(dir.frameTab(app: "parity-fixture", type: "other-app:run", entityId: "r1", label: nil))
        let tab = dir.tab(app: "parity-fixture", type: "run", entityId: "r1", label: "Run r1")
        XCTAssertEqual(tab?.path, "/parity-fixture/run/r1")
        XCTAssertEqual(tab?.title, "Run r1")
        XCTAssertNil(dir.tab(app: "parity-fixture", type: "missing", entityId: "x", label: nil))
        XCTAssertTrue(dir.ownsTabPath(app: "parity-fixture", path: "/parity-fixture/hostile"))
        XCTAssertFalse(dir.ownsTabPath(app: "next-fixture", path: "/parity-fixture/hostile"))
    }

    func testALinkToAnAddOnViewOpensTheContainerDestination() {
        let server = ServerAddress(origin: "https://acme.liaison.sh", host: "acme.liaison.sh", isLiaisonCloud: true)
        let route = CoreRouting.route(link: "https://acme.liaison.sh/parity-fixture/calls", current: server, signedIn: [server])
        guard case .open(_, _, let path, _) = route else { return XCTFail("\(route)") }
        XCTAssertEqual(path.last, .appView(path: "/parity-fixture/calls"))
    }

    func testSlotCardsKeepOnlyAppsDrawnHere() {
        let cards = SwiftAddOns.shared.slotCards(directory: dir, panelsJson: StubAddOns.panelsJSON, text: { _ in nil })
        XCTAssertEqual(cards.map(\.id), ["fixture-panel"])
        let view = dir.slotView(card: cards[0], entityId: "t1", hostProps: ["ticketId": "t1"])
        XCTAssertEqual(SwiftAddOns.shared.propsText(view: view), #"{"ticketId":"t1","entityId":"t1"}"#)
    }

    /// A card's label is the app's string behind the panel's labelKey in the reader's language (as
    /// the web's slot panels), else the manifest's label: never a bare key.
    func testSlotCardLabelsAreTheCatalogsStringInTheReadersLanguageNeverAKey() throws {
        let panels = #"""
        [{"app":"parity-fixture","id":"a","label":"Fixture a","labelKey":"kernel.nav.calendar","component":"Fixture"},
         {"app":"parity-fixture","id":"b","label":"Fixture b","labelKey":"fixture.panel.unknown","component":"Fixture"},
         {"app":"parity-fixture","id":"c","label":"Fixture c","component":"Fixture"}]
        """#
        func labels(_ bundle: Bundle) -> [String] {
            SwiftAddOns.shared.slotCards(directory: dir, panelsJson: panels, text: { SettingsText.catalog($0, bundle: bundle) }).map(\.label)
        }
        let en = try XCTUnwrap(Bundle.main.path(forResource: "en", ofType: "lproj").flatMap(Bundle.init(path:)))
        let fr = try XCTUnwrap(Bundle.main.path(forResource: "fr", ofType: "lproj").flatMap(Bundle.init(path:)))
        XCTAssertEqual(labels(en), ["Calendar", "Fixture b", "Fixture c"])
        XCTAssertEqual(labels(fr), ["Agenda", "Fixture b", "Fixture c"])
    }

    /// Frames follow the app's theme and Dynamic Type: 1.0 at the default size, larger with it.
    func testFrameAppearanceFollowsThemeAndDynamicType() {
        XCTAssertEqual(AppHostAppearance.scale(.large), 1.0)
        XCTAssertLessThan(AppHostAppearance.scale(.xSmall), 1.0)
        XCTAssertGreaterThan(AppHostAppearance.scale(.accessibility5), 2.5, "AX5 body text is ~2.8x the default")
        var env = EnvironmentValues()
        env.colorScheme = .dark
        env.dynamicTypeSize = .xxxLarge
        let dark = AppHostAppearance(env)
        XCTAssertEqual(dark.theme, "dark")
        XCTAssertEqual(dark.fontScale, AppHostAppearance.scale(.xxxLarge))
        env.colorScheme = .light
        XCTAssertEqual(AppHostAppearance(env).theme, "light")
    }

    func testTheAppsIndexListsEachDrawnAppWithItsViewsAndPublisher() {
        let index = dir.index()
        XCTAssertEqual(index.map(\.app.name), ["next-fixture", "parity-fixture"])
        let fixture = SwiftAddOns.shared.views(entry: index[1]).map(\.path)
        XCTAssertEqual(fixture, ["/parity-fixture", "/parity-fixture/calls", "/parity-fixture/hostile"])
        XCTAssertEqual(AddOnText.publisher(index[1].app), String(localized: "native.addons.byLiaison"))
        XCTAssertTrue(AddOnText.publisher(index[0].app).contains("Fixture Labs"))
        XCTAssertTrue(SwiftAddOns.shared.needsNewerHost(app: index[0].app), "next-fixture needs host ^2")
        XCTAssertFalse(SwiftAddOns.shared.needsNewerHost(app: index[1].app))
    }

    // MARK: Universal links (AASA)

    /// Every view path of the bundled apps and the fixture is a link the iOS router opens in the
    /// container (the server's apple-app-site-association covers it: well-known-routes.test.ts).
    func testEveryBundledAppViewPathOpensTheContainer() throws {
        let fm = FileManager.default
        let bundled = Self.repo.appendingPathComponent("bundled-apps")
        var files = try fm.contentsOfDirectory(atPath: bundled.path).map { bundled.appendingPathComponent($0).appendingPathComponent("app.manifest.json") }
        files.append(Self.repo.appendingPathComponent("apps/native/parity/fixture-app/app.manifest.json"))
        let pattern = try NSRegularExpression(pattern: #""urlPattern":\s*"([^"]+)""#)
        var patterns: [String] = []
        for file in files where fm.fileExists(atPath: file.path) {
            let text = try String(contentsOf: file, encoding: .utf8)
            for m in pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                if let r = Range(m.range(at: 1), in: text) { patterns.append(String(text[r])) }
            }
        }
        XCTAssertGreaterThanOrEqual(patterns.count, 40, "the bundled apps' and the fixture's view patterns")
        let server = ServerAddress(origin: "https://acme.liaison.sh", host: "acme.liaison.sh", isLiaisonCloud: true)
        let param = try NSRegularExpression(pattern: ":[A-Za-z_][A-Za-z0-9_]*")
        for p in patterns {
            let path = param.stringByReplacingMatches(in: p, range: NSRange(p.startIndex..., in: p), withTemplate: "x-1")
            let route = CoreRouting.route(link: "https://acme.liaison.sh\(path)", current: server, signedIn: [server])
            guard case .open(_, _, let stack, _) = route else { XCTFail("\(path): \(route)"); continue }
            XCTAssertEqual(stack.last, .appView(path: path), path)
        }
    }

    // MARK: Settings (S30)

    func testAnAddOnsOwnBlockDrawsInItsFrameAndANewerPageShowsTheUpdateRow() async {
        let service = StubAppSettingsService()
        let directory = dir
        let fixture = AppSettingsPageModel(app: "parity-fixture", service: service, addOn: directory.addOn(name: "parity-fixture"))
        await fixture.load()
        XCTAssertTrue(fixture.addOn)
        XCTAssertEqual(fixture.title, "Parity fixture")
        XCTAssertFalse(fixture.needsUpdate, "the format this build knows, every block drawn")
        XCTAssertTrue(fixture.sections[0].blocks.contains(.frame(component: "Fixture", fallback: nil)))

        // N+1: the app needs settings format 2 and has a block this build does not know.
        let next = AppSettingsPageModel(app: "next-fixture", service: service, addOn: directory.addOn(name: "next-fixture"))
        await next.load()
        XCTAssertTrue(next.needsUpdate)
        XCTAssertEqual(next.sections[0].blocks.first, next.sections[0].blocks.first { if case .field = $0 { true } else { false } },
                       "what it knows is still drawn")

        // The same custom block of a built-in page is not a frame (no add-on to draw it).
        let json = JSONValue.parse(#"{"sections":[{"id":"a","title":"A","scope":"user","blocks":[{"block":"custom","component":"Fixture"}]}]}"#)!
        XCTAssertEqual(SettingsMapping.page(app: "x", json: json).first?.blocks, [.custom(component: "Fixture", fallback: nil)])
        XCTAssertEqual(SettingsMapping.page(app: "x", json: json, frames: true).first?.blocks, [.frame(component: "Fixture", fallback: nil)])
    }

    func testTheSettingsFormatOnlyRowComesFromTheRequiredSchema() {
        let field = JSONValue.parse(#"{"sections":[{"id":"a","title":"A","scope":"user","blocks":[{"block":"field","key":"k","type":"text","label":"K"}]}]}"#)!
        let sections = SettingsMapping.page(app: "x", json: field).compactMap(\.core)
        XCTAssertFalse(SwiftAppSettings.shared.needsUpdate(app: "x", sections: sections, requiredSchema: nil))
        XCTAssertFalse(SwiftAppSettings.shared.needsUpdate(app: "x", sections: sections, requiredSchema: 1))
        XCTAssertTrue(SwiftAppSettings.shared.needsUpdate(app: "x", sections: sections, requiredSchema: 2))
    }

    // MARK: No App store on iOS (D2)

    /// The App store routes exist in the shared core (Android uses them); no iOS source names
    /// one, so the iOS app can never install, upgrade or roll back an app.
    func testTheIOSAppNeverCallsTheAppStoreRoutes() throws {
        let routes = Routes.shared
        let store = [
            routes.listAppStoreCatalog, routes.installAppStoreApp, routes.getAppStoreInstallPermission, routes.getAppStoreOutbound,
            routes.setAppStoreOutbound, routes.rollbackAppStoreApp, routes.setAppStoreUiApproval, routes.applyAppStoreUpgrade,
            routes.previewAppStoreUpgrade,
        ]
        XCTAssertEqual(store.count, 9)
        let forbidden = store.map(\.operationId) + ["/api/app-catalog/catalog", "/install-permission", "/upgrade/apply", "/upgrade/preview", "/rollback", "/ui-approval", "/outbound"]
        let roots = [Self.repo.appendingPathComponent("apps/native/ios"), Self.repo.appendingPathComponent("apps/native/core/src/iosMain")]
        var scanned = 0
        for root in roots {
            let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
            while let url = walker?.nextObject() as? URL {
                guard ["swift", "kt"].contains(url.pathExtension), url.lastPathComponent != "AddOnsTests.swift" else { continue }
                let text = try String(contentsOf: url, encoding: .utf8)
                scanned += 1
                for name in forbidden where text.contains(name) {
                    XCTFail("\(url.lastPathComponent) names the App store route \(name) (D2: no install on iOS)")
                }
            }
        }
        XCTAssertGreaterThan(scanned, 200, "the iOS sources were read")
    }
}
