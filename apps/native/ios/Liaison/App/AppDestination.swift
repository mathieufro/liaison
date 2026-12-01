// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The app's five top-level destinations (tab bar on iPhone, sidebar on iPad).
enum AppTab: String, CaseIterable, Hashable, Sendable {
    case home, threads, work, search, you
    /// Approvals: a sidebar item on iPad; on iPhone it opens from Home's decision queue.
    case approvals
}

/// A screen a tab's navigation stack can push: the core's `Destination` as a Swift value.
enum AppDestination: Hashable, Sendable {
    case home
    case threadsList
    case thread(id: String, replyRootId: String?, focusMessageId: String?)
    case sessionsList
    case session(id: String)
    case approvalsList
    case approval(id: String)
    case attentionEntity(app: String, entityType: String, entityId: String, threadId: String?, messageId: String?)
    case work
    case settings
    case search
    case help
    case appView(path: String)
    /// Chats' own pushed screens (no core link points at them).
    case newConversation(channel: Bool)
    case archivedThreads

    /// A tab's own root screen: opening it selects the tab instead of pushing.
    var rootTab: AppTab? {
        switch self {
        case .home: .home
        case .threadsList: .threads
        case .work: .work
        case .search: .search
        case .settings: .you
        default: nil
        }
    }

    init(_ destination: Destination) {
        switch onEnum(of: destination) {
        case .home: self = .home
        case .threadsList: self = .threadsList
        case .thread(let t): self = .thread(id: t.threadId, replyRootId: t.replyRootId, focusMessageId: t.focusMessageId)
        case .sessionsList: self = .sessionsList
        case .session(let s): self = .session(id: s.sessionId)
        case .approvalsList: self = .approvalsList
        case .approval(let a): self = .approval(id: a.approvalId)
        case .attentionEntity(let e):
            self = .attentionEntity(
                app: e.app, entityType: e.entityType, entityId: e.entityId, threadId: e.threadId, messageId: e.messageId)
        case .work: self = .work
        case .settings: self = .settings
        case .search: self = .search
        case .help: self = .help
        case .appView(let v): self = .appView(path: v.path)
        // An invitation (Android opens the server's join page); iOS gets https links once
        // its associated domains land, and shows the page's path like any other view.
        case .join(let j): self = .appView(path: "/register?token=\(j.token)")
        // Contacts, companies, Read and sign and app entity panels have no phone screen yet:
        // they show the web page's path like any other view until their screens land.
        case .contactsList: self = .appView(path: "/contacts")
        case .contact(let c): self = .appView(path: "/contacts/\(Self.segment(c.contactId))")
        case .companiesList: self = .appView(path: "/contacts/companies")
        case .company(let c): self = .appView(path: "/contacts/companies/\(Self.segment(c.companyId))")
        case .clientAction(let a): self = .appView(path: "/sign/\(Self.segment(a.actionId))")
        case .detail(let d):
            let id = d.orderId.map { "\(Self.segment($0)):\(Self.segment(d.entityId))" } ?? Self.segment(d.entityId)
            self = .appView(path: "/detail/\(Self.segment(d.app))/\(Self.segment(d.entity))/\(id)")
        }
    }

    /// One path segment, percent-encoded (an id may hold `/` or `:`, as a GID does).
    private static func segment(_ value: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/:")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }
}

/// Where a link or a push takes the app (the core Router's answer).
enum LinkRoute: Equatable, Sendable {
    /// Select `tab` and show `path` on it (root first is the tab itself).
    case open(server: ServerAddress?, tab: AppTab, path: [AppDestination], switchesServer: Bool)
    /// Another server: ask first, with its host (S12).
    case confirmServer(target: ServerAddress, known: Bool, then: OpenTarget?)
    case ignored

    struct OpenTarget: Equatable, Sendable {
        let tab: AppTab
        let path: [AppDestination]
    }
}

/// The core's Router, for Swift.
enum CoreRouting {
    static func route(link: String, current: ServerAddress?, signedIn: [ServerAddress]) -> LinkRoute {
        convert(Router.shared.route(link: link, context: context(current, signedIn)))
    }

    static func routePush(_ payload: [String: String], current: ServerAddress?, signedIn: [ServerAddress]) -> LinkRoute {
        convert(Router.shared.routePush(payload: payload, context: context(current, signedIn)))
    }

    /// Tab and pushed path for a back stack (root first).
    static func place(_ stack: [AppDestination]) -> LinkRoute.OpenTarget {
        guard let root = stack.first else { return .init(tab: .home, path: []) }
        if let tab = root.rootTab { return .init(tab: tab, path: Array(stack.dropFirst())) }
        // A list that is not a tab root (sessions, approvals) lives under Work / Home.
        let tab: AppTab = root == .sessionsList ? .work : .home
        return .init(tab: tab, path: stack)
    }

    private static func context(_ current: ServerAddress?, _ signedIn: [ServerAddress]) -> RouterContext {
        let origins = Set(signedIn.compactMap { origin($0) })
        return RouterContext(currentServer: current.flatMap(origin), signedInServers: origins, allowEmulatorHost: false)
    }

    private static func origin(_ address: ServerAddress) -> ServerOrigin? {
        ServerOrigin.companion.parse(input: address.origin, allowEmulatorHost: false)
    }

    private static func convert(_ result: RouteResult) -> LinkRoute {
        switch onEnum(of: result) {
        case .ignored: return .ignored
        case .open(let o):
            let target = place(o.backStack.map(AppDestination.init))
            return .open(
                server: o.server.map(LiveServerStore.address), tab: target.tab, path: target.path,
                switchesServer: o.switchesServer)
        case .confirmServerSwitch(let c):
            let then = c.then.map { place($0.backStack.map(AppDestination.init)) }
            return .confirmServer(target: LiveServerStore.address(c.target), known: c.known, then: then)
        }
    }
}
