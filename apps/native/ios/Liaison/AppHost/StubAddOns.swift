// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// The stand-in add-ons of stub launches (UI tests, screenshots) and unit tests, in the shape
/// of the conformance fixture (apps/native/parity/fixture-app): `parity-fixture` (views, a
/// detail view, slot cards, a settings page with its own block in its frame), `next-fixture`
/// (needs the next host API and settings format: the N+1 rows) and `no-ui` (nothing to draw
/// here). Views draw the stand-in bundle ([AppHostStub.source]); no request leaves the device.
enum StubAddOns {
    static let manifestsJSON = #"""
    {"data":[
     {"name":"parity-fixture","firstParty":true,"uiBundleUrl":"/api/apps/parity-fixture/0.1.0/ui.js","externalHosts":["fixture.example"],
      "manifest":{"name":"parity-fixture","displayName":"Parity fixture","version":"0.1.0","host":"^1","requires":{"settingsSchema":1},
       "entities":{"item":{}},
       "views":{"activityBar":{"tabAction":{"type":"home","entityId":"home","label":"Parity fixture"}},
        "tabTypes":{
         "home":{"component":"Fixture","label":"Fixture home","urlPattern":"/parity-fixture"},
         "calls":{"component":"Fixture","label":"Host calls","urlPattern":"/parity-fixture/calls"},
         "hostile":{"component":"Hostile","label":"Hostile","urlPattern":"/parity-fixture/hostile"},
         "run":{"component":"Fixture","label":"Run","urlPattern":"/parity-fixture/run/:runId"}},
        "detail":{"item":{"component":"Fixture"}}},
       "settings":{"sections":[{"id":"preferences","title":"Your fixture preferences","scope":"user","blocks":[{"block":"field","key":"density","type":"text","label":"Density"}]}]}}},
     {"name":"next-fixture","uiBundleUrl":"/api/apps/next-fixture/2.0.0/ui.js",
      "manifest":{"name":"next-fixture","displayName":"Next fixture","author":"Fixture Labs","version":"2.0.0","host":"^2","requires":{"settingsSchema":2},
       "views":{"tabTypes":{"board":{"component":"Fixture","label":"Board","urlPattern":"/next-fixture"}}},
       "settings":{"sections":[{"id":"general","title":"General","scope":"user","blocks":[{"block":"field","key":"mode","type":"text","label":"Mode"}]}]}}},
     {"name":"no-ui","uiBundleUrl":null,"manifest":{"name":"no-ui"}}
    ],"unavailableApps":[]}
    """#

    /// The add-ons' settings sections as the server answers them (by app).
    static let settingsJSON = #"""
    {"parity-fixture":[
      {"id":"preferences","title":"Your fixture preferences","scope":"user","blocks":[
       {"block":"field","key":"density","type":"text","label":"Density"},
       {"block":"custom","component":"Fixture"}]}],
     "next-fixture":[
      {"id":"general","title":"General","scope":"user","blocks":[
       {"block":"field","key":"mode","type":"text","label":"Mode"},
       {"block":"timeline","source":"history"}]}]}
    """#

    /// The panels every kernel screen's slot gets: one card of the fixture, one of an app not drawn here.
    static let panelsJSON = #"""
    [{"app":"parity-fixture","id":"fixture-panel","label":"Fixture panel","component":"Fixture"},
     {"app":"no-ui","id":"hidden","label":"Not here","component":"Hidden"}]
    """#

    static var directory: AddOnDirectory { SwiftAddOns.shared.directory(json: manifestsJSON) }
}

/// The add-ons service of stub launches: the stand-in list and slots, views on the stand-in bundle.
@MainActor
final class StubAddOnsService: AddOnsService {
    var serverOrigin: String { AppHostStub.serverOrigin }
    /// The list read fails (the index's error state).
    var failing = ProcessInfo.processInfo.arguments.contains("-LiaisonStubAddOnsFailed")
    private(set) var slotReads: [String] = []
    /// Slot cards answer after a server's delay (a screen's add-on chips arrive after it is drawn).
    var slowSlots = ProcessInfo.processInfo.arguments.contains("-LiaisonStubSlowSlots")
    let kernel = StubAppHostKernel()

    func directory() async throws -> AddOnDirectory {
        if failing { throw CancellationError() }
        return StubAddOns.directory
    }

    func slotCards(slot: String, forTool: String?, in directory: AddOnDirectory) async -> [AddOnSlotCard] {
        slotReads.append(slot)
        if slowSlots { try? await Task.sleep(for: .seconds(1.5)) }
        return SwiftAddOns.shared.slotCards(directory: directory, panelsJson: StubAddOns.panelsJSON, text: { SettingsText.catalog($0) })
    }

    func controller(view: AddOnView, navigation: AppHostNavigation?, theme: String, locale: String, contextText: String?,
                    storage: AppHostStorage?) -> AppHostController {
        AppHostController(
            spec: AddOnSpecs.spec(view, origin: serverOrigin, theme: theme, locale: locale, contextText: contextText, storage: storage,
                                  bundle: SwiftAppHost.shared.inlineBundle(source: AppHostStub.source)),
            http: SwiftAppHost.shared.signedOutHttpClient(origin: serverOrigin, userAgent: "Liaison-iOS-stub")!,
            kernel: SwiftAppHost.shared.kernel(calls: kernel), navigation: navigation)
    }
}
#endif
