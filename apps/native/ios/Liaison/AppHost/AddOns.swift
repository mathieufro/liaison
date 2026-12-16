// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import Observation

/// What the add-on surfaces (T6.3) need from the server: the person's add-on list (D27, as the
/// core's `AddOnDirectory`), a slot's contributions, and a controller for one view in the
/// container. iOS reads only the list and the slots; it never calls the App store routes
/// (the catalogue, install, upgrade, roll back: D2, Android only).
@MainActor
protocol AddOnsService: AnyObject {
    var serverOrigin: String { get }
    func directory() async throws -> AddOnDirectory
    func slotCards(slot: String, forTool: String?, in directory: AddOnDirectory) async -> [AddOnSlotCard]
    func controller(view: AddOnView, navigation: AppHostNavigation?, theme: String, locale: String, contextText: String?,
                    storage: AppHostStorage?) -> AppHostController
}

/// The live service over the session's typed client: the frame client (access token only),
/// the kernel half of the typed calls, entity changes over the realtime socket and the
/// hash-checked bundle cache of this server.
@MainActor
final class LiveAddOnsService: AddOnsService {
    private let client: LiveServerClient
    private var api: LiaisonApi { client.connection.api }
    private lazy var cache = SwiftAddOns.shared.bundleCache(server: api.server, root: AppHostFiles.bundleRoot.path)
    private lazy var http: FrameHttpClient = {
        let agent = api.nativeHeaders(traceId: TraceId.shared.next())["User-Agent"] ?? "Liaison-iOS"
        return SwiftAppHost.shared.httpClient(api: api, userAgent: agent)
    }()
    private lazy var kernel = SwiftAppHost.shared.kernel(api: api)
    private var changes: (session: RealtimeSession, source: EntityChangeSource)?

    init(client: LiveServerClient) { self.client = client }

    var serverOrigin: String { client.address.origin }

    func directory() async throws -> AddOnDirectory { try await SwiftAddOns.shared.load(api: api) }

    func slotCards(slot: String, forTool: String?, in directory: AddOnDirectory) async -> [AddOnSlotCard] {
        let cards = (try? await SwiftAddOns.shared.slotCards(api: api, directory: directory, slot: slot, forTool: forTool)) ?? []
        return SwiftAddOns.shared.labelled(cards: cards, text: { SettingsText.catalog($0) })
    }

    /// Entity changes over the session's socket (rebuilt when the socket is a new one).
    private var entityChanges: EntityChangeSource? {
        guard let session = client.realtimeSession else { return nil }
        if let changes, changes.session === session { return changes.source }
        let source = SwiftAddOns.shared.entityChanges(session: session)
        changes = (session, source)
        return source
    }

    func controller(view: AddOnView, navigation: AppHostNavigation?, theme: String, locale: String, contextText: String?,
                    storage: AppHostStorage?) -> AppHostController {
        let made = AppHostController(
            spec: AddOnSpecs.spec(view, origin: serverOrigin, theme: theme, locale: locale, contextText: contextText, storage: storage,
                                  bundle: SwiftAddOns.shared.bundle(cache: cache, app: view.app)),
            http: http, kernel: kernel, entityChanges: entityChanges, navigation: navigation)
        made.discussions = client
        return made
    }
}

enum AddOnSpecs {
    /// One view's frame: the export, its props, the path the frame is told, the app's hosts.
    static func spec(_ view: AddOnView, origin: String, theme: String, locale: String, contextText: String?, storage: AppHostStorage?,
                     bundle: SwiftBundle) -> AppHostSpec {
        AppHostSpec(
            app: view.app.name, title: view.title, exportName: view.exportName, externalHosts: view.app.externalHosts,
            serverOrigin: origin, propsText: SwiftAddOns.shared.propsText(view: view), locale: locale, theme: theme,
            path: view.path, contextText: contextText, slotsText: SwiftAddOns.shared.slotsText(view: view), entities: view.app.entities,
            bundle: bundle, storage: storage)
    }

    /// The org and person a frame is told (never a token).
    static func context(_ profile: Profile?, locale: String) -> String? {
        guard let profile else { return nil }
        let object: [String: Any] = [
            "orgId": profile.orgId, "orgName": "", "locale": locale,
            "user": ["id": profile.id, "name": profile.name, "locale": locale],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

/// The add-ons of the current session: the directory (loaded once, read again when a bundle
/// token is about to expire), a slot's cards, the web view pool, and where a card opens.
@MainActor
@Observable
final class AddOnsModel {
    let service: AddOnsService
    private(set) var directory: AddOnDirectory?
    private(set) var loading = false
    private(set) var failed = false
    @ObservationIgnored let pool = AppHostPool()
    /// Pushes a screen on the selected tab (set by the app model).
    @ObservationIgnored var open: (AppDestination) -> Void = { _ in }
    @ObservationIgnored private var inFlight: Task<Void, Never>?

    init(service: AddOnsService) { self.service = service }

    var serverOrigin: String { service.serverOrigin }

    /// Reads the list again (the Apps index on open, Retry).
    func load() async {
        if let inFlight { return await inFlight.value }
        let task = Task { @MainActor in
            loading = true
            failed = false
            do {
                directory = try await service.directory()
            } catch {
                failed = true
            }
            loading = false
        }
        inFlight = task
        await task.value
        inFlight = nil
    }

    /// Loads the list unless it is loaded with bundle tokens good for a while yet.
    func ensureLoaded() async {
        if let directory, !SwiftAddOns.shared.tokensExpireSoon(directory: directory) { return }
        await load()
    }

    /// The cards of each slot read so far (by [slotKey]): a kernel screen draws them at once.
    private(set) var cards: [String: [AddOnSlotCard]] = [:]

    static func slotKey(_ slot: String, _ forTool: String?) -> String { forTool.map { "\(slot)|\($0)" } ?? slot }

    /// Reads [slot]'s contributions for this person (none while the list is not loaded).
    func loadCards(slot: String, forTool: String?) async {
        await ensureLoaded()
        guard let directory else { return }
        cards[Self.slotKey(slot, forTool)] = await service.slotCards(slot: slot, forTool: forTool, in: directory)
    }

    /// A controller for [view] answering its frame's navigation with [navigation].
    func controller(view: AddOnView, navigation: AppHostNavigation?, dark: Bool, profile: Profile?) -> AppHostController {
        let locale = Locale.current.language.languageCode?.identifier ?? "en"
        // The app's own store: this person in this org of this server (none before the profile is read).
        let storage = profile.map { AppHostFiles.storage(origin: serverOrigin, orgId: $0.orgId, userId: $0.id) }
        return service.controller(view: view, navigation: navigation, theme: dark ? "dark" : "light", locale: locale,
                                  contextText: AddOnSpecs.context(profile, locale: locale), storage: storage)
    }

    /// Sign-out, server switch: prewarmed views go.
    func close() { pool.drain() }

    #if DEBUG
    func setForTest(_ directory: AddOnDirectory) { self.directory = directory }
    #endif
}

/// Where a frame's navigation calls go: the app's own router and stacks.
@MainActor
final class AddOnNavigation: AppHostNavigation {
    private weak var model: AppModel?
    private let app: String

    init(model: AppModel, app: String) {
        self.model = model
        self.app = app
    }

    func navigate(_ path: String) {
        guard let model, let origin = model.current?.origin else { return }
        guard case .open(_, let tab, let stack, _) = CoreRouting.route(link: origin + path, current: model.current, signedIn: model.signedInServers)
        else {
            // An app's own page with a query (its filter, `/shipping/shipments?status=in-transit`): links from
            // outside never carry one (the router refuses them), but the app moving its own page does.
            if path.contains("?"), model.addOns?.directory?.resolve(path: path) != nil { model.push(.appView(path: path)) }
            return
        }
        if let last = stack.last { model.push(last) } else { model.selectedTab = tab }
    }

    /// A frame names a tab type as the web registry does, `<app>:<type>`, and only its own app's.
    func openTab(type: String, entityId: String, label: String) -> Bool {
        guard let model, model.addOns?.directory?.frameTab(app: app, type: type, entityId: entityId, label: label) != nil else { return false }
        let own = String(type.dropFirst("\(app):".count))
        model.push(.addOnTab(app: app, type: own, entityId: entityId, title: label.isEmpty ? nil : label))
        return true
    }

    func ownsTabPath(_ path: String) -> Bool { model?.addOns?.directory?.ownsTabPath(app: app, path: path) ?? false }

    func openRecord(app: String, entity: String, id: String) {
        model?.push(.detail(app: app, entity: entity, entityId: id, orderId: nil))
    }

    func openApprovals() { model?.push(.approvalsList) }

    func setOpenRecord(tabType: String, entityId: String?) {}

    /// The slot's panels for this person, then the anchor's own: pushed as the contribution's view.
    func openSlot(_ anchor: SlotAnchor) {
        guard let model, let addOns = model.addOns else { return }
        Task { @MainActor in
            var found: AddOnSlotCard?
            for slot in anchor.panelSlots where found == nil {
                await addOns.loadCards(slot: slot, forTool: nil)
                found = addOns.directory?.slotAnchorCard(anchor: anchor, cards: addOns.cards[AddOnsModel.slotKey(slot, nil)] ?? [])
            }
            guard let card = found else { return }
            model.push(.addOnSlot(app: card.app.name, component: card.component, label: card.label, entityId: anchor.entityId, hostKey: nil))
        }
    }

    func close() {
        guard let model else { return }
        var path = model.path(for: model.selectedTab)
        if !path.isEmpty { path.removeLast() }
        model.setPath(path, for: model.selectedTab)
    }
}

/// The add-ons service of the current server: the live core, or the stand-in in stub launches.
@MainActor
enum AddOnsServices {
    static func make(_ client: ServerClient?) -> AddOnsService? {
        #if DEBUG
        if AppEnvironment.isStub { return StubAddOnsService() }
        #endif
        return (client as? LiveServerClient).map { LiveAddOnsService(client: $0) }
    }
}
