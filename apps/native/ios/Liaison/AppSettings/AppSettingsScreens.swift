// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit
@preconcurrency import LiaisonCore

/// The built-in apps whose settings the phone draws (P4); bundled apps join with P6.
@MainActor
enum NativeSettingsApps {
    static let all: [(app: String, title: LocalizedStringKey, systemImage: String)] = [
        ("tickets", "kernel.nav.tickets", "tray.full"),
        ("mail", "kernel.nav.mail", "envelope"),
        ("calendar", "kernel.nav.calendar", "calendar"),
        ("projects", "kernel.nav.projects", "folder"),
    ]
}

/// You > Settings > Apps: one row per app, each opening its settings page. The page and its
/// sections are path values (`AppDestination.appSettings`), never views the rows push: on the
/// iPad a page pushed as a view stayed in the detail over the next screen the menu opened, and
/// a path value pushed above it was dropped (P8-F48, P8-F49, P8-F57).
struct AppSettingsAppsScreen: View {
    /// The add-ons of the session: those with a settings page get a row (S30).
    var addOns: AddOnsModel? = nil

    var body: some View {
        List {
            ForEach(NativeSettingsApps.all, id: \.app) { entry in
                NavigationLink(value: AppDestination.appSettings(app: entry.app, section: nil)) {
                    Label(entry.title, systemImage: entry.systemImage)
                }
                .accessibilityIdentifier("app-settings-app-\(entry.app)")
            }
            ForEach(addOns?.directory?.withSettings(except: NativeSettingsApps.all.map(\.app)) ?? [], id: \.name) { addOn in
                NavigationLink(value: AppDestination.appSettings(app: addOn.name, section: nil)) {
                    Label { Text(verbatim: addOn.displayName) } icon: { Image(systemName: "square.stack.3d.up") }
                }
                .accessibilityIdentifier("app-settings-app-\(addOn.name)")
            }
        }
        .listStyle(.insetGrouped)
        .task { await addOns?.ensureLoaded() }
        .navigationTitle(Text("native.appSettings.title"))
        .accessibilityIdentifier("app-settings-apps")
    }
}

/// One app's settings: the sections the person may see, user sections first, each a pushed screen.
struct AppSettingsPageScreen: View {
    @State var model: AppSettingsPageModel

    var body: some View {
        List {
            if let failure = model.loadFailure {
                switch SettingsLoadFailure(failure) {
                case .appOff:
                    EmptyState(title: "kernel.settingsPage.appUnavailable", systemImage: "app.dashed", id: "app-settings-load-error")
                case .unavailable:
                    EmptyState(title: "kernel.settingsPage.noSettings", systemImage: "slider.horizontal.3", id: "app-settings-load-error")
                case .offline:
                    ErrorState(title: "native.appSettings.loadOffline", id: "app-settings-load-error") { Task { await model.load() } }
                case .rateLimited:
                    ErrorState(title: "kernel.settingsPage.loadRateLimited", id: "app-settings-load-error") { Task { await model.load() } }
                case .failed:
                    ErrorState(title: "kernel.settingsPage.loadFailed", id: "app-settings-load-error") { Task { await model.load() } }
                }
            } else if model.loaded && model.sections.isEmpty {
                EmptyState(title: "kernel.settingsPage.noSettings", systemImage: "slider.horizontal.3", id: "app-settings-empty")
            }
            if model.loaded && model.needsUpdate {
                // What this build knows, plus one calm row (S30): never a compatibility mode.
                AddOnUpdateRow(text: "native.addons.updateSettings").listRowInsets(EdgeInsets())
            }
            ForEach(model.sections) { section in
                // A path value, as the page itself (P8-F57).
                NavigationLink(value: AppDestination.appSettings(app: model.app, section: section.id)) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(verbatim: SettingsText.of(section.titleKey, section.title))
                            Spacer()
                            ScopeBadge(scope: section.scope)
                        }
                        if let d = section.description {
                            Text(verbatim: SettingsText.of(section.descriptionKey, d)).font(.footnote).foregroundStyle(.secondary)
                                .lineLimit(3)
                        }
                    }
                }
                .accessibilityIdentifier("app-settings-section-\(section.id)")
            }
        }
        .listStyle(.insetGrouped)
        .overlay { if !model.loaded { ProgressView() } }
        .navigationTitle(Text(verbatim: model.title))
        .task { if !model.loaded { await model.load() } }
        .refreshable { await model.load() }
        // Back online after a load that found no network: load again by itself.
        .onChange(of: model.isOffline) { _, offline in
            if !offline, model.loadFailure.map({ SettingsLoadFailure($0) == .offline }) == true { Task { await model.load() } }
        }
        .accessibilityIdentifier("app-settings-page-\(model.app)")
    }
}

/// "Just you" or "Organization": whose settings a section changes.
struct ScopeBadge: View {
    let scope: SettingsScope
    var body: some View {
        Text(scope == .user ? "kernel.settingsPage.justYou" : "kernel.settingsPage.organization")
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Capsule().fill(Color.secondary.opacity(0.15)))
            .accessibilityHint(Text(scope == .user ? "kernel.settingsPage.justYouHint" : "kernel.settingsPage.organizationHint"))
            .accessibilityIdentifier("app-settings-scope-badge")
    }
}

/// One section: its description and badge, then its blocks as iOS grouped rows.
struct AppSettingsSectionScreen: View {
    let model: AppSettingsPageModel
    let section: SettingsSection
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    @Environment(\.addOns) private var addOns
    @State private var confirmLeave = false

    var body: some View {
        List {
            Section {
                if let d = section.description {
                    Text(verbatim: SettingsText.of(section.descriptionKey, d)).font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack { ScopeBadge(scope: section.scope); Spacer() }
            }
            // Consecutive fields share one group, as in Settings; every other block is its own group.
            ForEach(groups, id: \.first) { group in
                Section { ForEach(group, id: \.self) { index in blockView(section.blocks[index], index: index) } }
            }
            if model.isUnit(section), model.unsavedCount(section) > 0 || model.unitState[section.id] != nil {
                Section {
                    if model.unsavedCount(section) > 0 {
                        DirtyBar(count: model.unsavedCount(section), saving: model.unitState[section.id] == .saving,
                                 id: "app-settings-unit-\(section.id)",
                                 save: { model.saveUnit(section) }, discard: { model.discardUnit(section) })
                    }
                    FieldStateLine(state: model.unitState[section.id] == .saving ? nil : model.unitState[section.id],
                                   id: "app-settings-unit-\(section.id)-line") { model.saveUnit(section) }
                }
            }
        }
        .listStyle(.insetGrouped)
        // A block's anchor row (BlockAnchor) takes no height.
        .environment(\.defaultMinListRowHeight, 1)
        .navigationTitle(Text(verbatim: SettingsText.of(section.titleKey, section.title)))
        .navigationBarBackButtonHidden(model.unsavedCount(section) > 0)
        .toolbar {
            if model.unsavedCount(section) > 0 {
                ToolbarItem(placement: .topBarLeading) {
                    Button { confirmLeave = true } label: { Image(systemName: "chevron.backward") }
                        .accessibilityLabel(Text("kernel.settingsPage.connectors.back"))
                        .accessibilityIdentifier("app-settings-back")
                }
            }
        }
        .safeAreaInset(edge: .top) { if model.isOffline { OfflineBanner() } }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("kernel.settingsPage.done") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                }
                .accessibilityIdentifier("app-settings-keyboard-done")
            }
        }
        .confirmationDialog("kernel.settingsPage.discardTitle", isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("kernel.settingsPage.discard", role: .destructive) { model.discardUnit(section); dismiss() }
                .accessibilityIdentifier("app-settings-discard-confirm")
            Button("kernel.settingsPage.keepEditing", role: .cancel) {}
        } message: {
            Text("kernel.settingsPage.discardBody")
        }
        .toast(Binding(get: { model.toast }, set: { model.toast = $0 }))
        .accessibilityIdentifier("app-settings-section-screen-\(section.id)")
    }

    @ViewBuilder private func blockView(_ block: SettingsBlock, index: Int) -> some View {
        let id = "app-settings-\(section.id)-\(index)"
        switch block {
        case .field(let f):
            FieldBlockRow(model: model, section: section, field: f)
        case .list(let l):
            if toolsAvailable([l.list] + [l.create, l.update, l.archive].compactMap { $0 }) {
                SettingsListBlockView(model: { let m = forwarding(SettingsListModel(app: model.app, block: l, service: model.service, isOffline: { [model] in model.isOffline })); m.now = model.now; return m }(), id: id)
            } else {
                UnsupportedBlockRow(fallback: l.fallback, id: id, open: openPath)
            }
        case .tree(let t):
            if toolsAvailable([t.list, t.create, t.update, t.reorder, t.archive]) {
                SettingsTreeBlockView(model: forwarding(SettingsTreeModel(app: model.app, block: t, service: model.service, isOffline: { [model] in model.isOffline })), id: id)
            } else {
                UnsupportedBlockRow(fallback: t.fallback, id: id, open: openPath)
            }
        case .connections(let c):
            // The app's accounts on the native connector page (T5.7), with Connect and Disconnect.
            ConnectionsBlockRow(app: model.app, appModel: model.appModel, fallback: c.fallback, id: id) { openPath(c.fallback?.href ?? "/settings/apps/\(model.app)") }
        case .custom(let component, _) where model.app == "calendar" && component == "CalendarChoices":
            // The calendars to sync and Retry live on the native Calendars screen.
            // A destination view, not a path value: the section itself was pushed as a view, and a
            // path value pushed above views pushed that way is dropped (nothing opened, P8-F48).
            NavigationLink {
                if let app = model.appModel { DestinationScreen(model: app, destination: .calendarSettings) }
            } label: {
                Label("calendar.calendarsToSync", systemImage: "calendar")
            }
            .accessibilityIdentifier("settings-calendar-choices")
        case .custom(let component, _) where model.app == "mail" && component == "MailAccounts":
            // The mailboxes, Sync Now, Disconnect and Connect live on the native mail accounts page.
            // A destination view, not a path value: the section was pushed as a view (P8-F48).
            NavigationLink {
                if let app = model.appModel { DestinationScreen(model: app, destination: .mailAccounts) }
            } label: {
                Label("native.connections.manageAccounts", systemImage: "envelope")
            }
            .accessibilityIdentifier("settings-mail-accounts")
        case .custom(let component, let fallback) where model.app == "mail" && component == "GoogleClientCard":
            // The source and the client id's tail read here, Remove behind a confirm; the client is set on the web.
            if let service = model.appModel?.youSettings {
                GoogleClientView(service: service, enabled: !model.isOffline) { openPath(fallback?.href ?? "/settings/apps/mail?section=\(section.id)") }
            } else {
                BrowserBlockRow(fallback: fallback, id: id) { openPath(fallback?.href ?? "/settings/apps/\(model.app)") }
            }
        case .custom(let component, _) where model.app == "tickets" && component == "TicketsIdSegments":
            TicketsIdSegmentsView(model: TicketsIdSegmentsModel(service: model.service, isOffline: { [model] in model.isOffline }))
        case .custom(let component, _) where model.app == "tickets" && component == "TicketsInboxRouting":
            TicketsInboxRoutingView(model: forwarding(TicketsInboxRoutingModel(service: model.service, isOffline: { [model] in model.isOffline }))) {
                openPath("/settings/apps/tickets")
            }
        case .frame(let component, let fallback):
            // The add-on's own block, inline in its frame when its interface is served here.
            if let addOns, let addOn = model.addOnApp, addOn.drawable {
                AddOnInlineFrame(
                    app: model.appModel, addOns: addOns,
                    view: SwiftAddOns.shared.inlineView(app: addOn, exportName: component, path: "/settings/apps/\(addOn.name)", title: addOn.displayName))
            } else {
                BrowserBlockRow(fallback: fallback, id: id) { openPath(fallback?.href ?? "/settings/apps/\(model.app)") }
            }
        case .custom(_, let fallback):
            // A web screen this build has no native counterpart for: the manifest's fallback line
            // and link when it declares one, else the server's own page.
            BrowserBlockRow(fallback: fallback, id: id) { openPath(fallback?.href ?? "/settings/apps/\(model.app)") }
        case .appSecrets(_, let fallback):
            // The secrets are typed on the web (write-only); this section's page there, as on Android.
            BrowserBlockRow(fallback: fallback, id: id) {
                openPath(fallback?.href ?? "/settings/apps/\(model.app)?section=\(section.id)")
            }
        case .unsupported(_, let fallback):
            UnsupportedBlockRow(fallback: fallback, id: id, open: openPath)
        }
    }

    /// Block indexes grouped: a run of field blocks together, any other block alone.
    private var groups: [[Int]] {
        var out: [[Int]] = []
        for (i, b) in section.blocks.enumerated() {
            if case .field = b, let last = out.last?.last, case .field = section.blocks[last] {
                out[out.count - 1].append(i)
            } else {
                out.append([i])
            }
        }
        return out
    }

    /// A block model whose toasts the section screen shows.
    private func forwarding<M: ToastForwarding>(_ m: M) -> M {
        m.onToast = { [model] in model.toast = $0 }
        return m
    }

    private func toolsAvailable(_ tools: [String]) -> Bool { tools.allSatisfy { model.service.hasTool(app: model.app, tool: $0) } }

    /// A path on this server, in the system browser (never an embedded web view, D15).
    private func openPath(_ path: String) {
        guard let origin = model.service.serverOrigin else { return }
        let full = path.hasPrefix("#") ? "/settings/apps/\(model.app)\(path)" : path
        if let url = URL(string: origin + full) { openURL(url) }
    }
}

/// A field block: control, help and state, bound to the page model.
struct FieldBlockRow: View {
    let model: AppSettingsPageModel
    let section: SettingsSection
    let field: SettingsField
    @State private var toolOptions: [SettingsOption] = []

    var body: some View {
        let id = "app-settings-field-\(section.id)-\(field.key)"
        SettingsFieldRow(
            field: field, value: model.value(section, field), state: model.state(section, field),
            readError: model.readError(section, field), options: toolOptions, id: id,
            commit: { model.commit(section, field, $0) }, retry: { model.retry(section, field) })
        .disabled(model.isOffline && !model.isUnit(section))
        .task {
            guard let tool = field.optionsTool, toolOptions.isEmpty, model.service.hasTool(app: model.app, tool: tool),
                  case .done(let data)? = try? await model.service.run(app: model.app, tool: tool, params: [:], write: false)
            else { return }
            toolOptions = SettingsOptions.of(data)
        }
    }
}

enum SettingsOptions {
    /// Options out of an options tool's answer (core `SettingsValues.optionsOf`: `[{value,label}]`, `[string]`, `{ options }`).
    static func of(_ data: JSONValue) -> [SettingsOption] {
        SwiftAppSettings.shared.options(dataText: data.compactText).map { o in
            SettingsOption(value: AgentCoreMapping.json(o.value) ?? .null, label: o.label, labelKey: nil)
        }
    }
}

/// The accounts of an app's connections: on the native connector page when [app] is given
/// (Connect, Disconnect, OAuth in the system browser), else on the server's settings page in
/// the system browser (D15).
struct ConnectionsBlockRow: View {
    var app: String? = nil
    /// Draws the connector page in place (a destination view, as the section was pushed: P8-F48).
    var appModel: AppModel? = nil
    var fallback: SettingsFallback? = nil
    let id: String
    let open: () -> Void
    var body: some View {
        if let app, let appModel {
            NavigationLink {
                DestinationScreen(model: appModel, destination: .connection(section: "connectors", itemId: app))
            } label: {
                Label("native.connections.manageAccounts", systemImage: "person.crop.circle.badge.checkmark")
            }
            .accessibilityIdentifier("\(id)-accounts")
        } else {
            web
        }
    }

    private var web: some View {
        VStack(alignment: .leading, spacing: 6) {
            Group {
                if let fallback { Text(verbatim: fallback.text) } else { Text("native.appSettings.accountsOnWeb") }
            }
            .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Button(action: open) { Label("kernel.settingsPage.fallbackOpen", systemImage: "arrow.up.forward.app") }
                .accessibilityIdentifier("\(id)-open")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(id)-connections")
    }
}

/// A part whose screen lives on the server's settings page.
struct BrowserBlockRow: View {
    var fallback: SettingsFallback? = nil
    let id: String
    let open: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Group {
                if let fallback { Text(verbatim: fallback.text) } else { Text("native.appSettings.otherBlock") }
            }
            .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Button(action: open) { Label("kernel.settingsPage.fallbackOpen", systemImage: "arrow.up.forward.app") }
                .accessibilityIdentifier("\(id)-open")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(id)-browser")
    }
}

/// A block this build cannot draw: its fallback line (with "Open in browser" when it names a
/// page), else the calm "update Liaison" row. Never a guessed control.
struct UnsupportedBlockRow: View {
    let fallback: SettingsFallback?
    let id: String
    let open: (String) -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let fallback {
                Text(verbatim: fallback.text).font(.footnote).foregroundStyle(.secondary)
                if let href = fallback.href {
                    Button { open(href) } label: { Label("kernel.settingsPage.fallbackOpen", systemImage: "arrow.up.forward.app") }
                        .accessibilityIdentifier("\(id)-fallback-open")
                }
            } else {
                Label("kernel.settingsPage.unsupported", systemImage: "arrow.down.app")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(id)-unsupported")
    }
}

/// A link to an app's settings (`/settings/apps/<app>`, `?section=<id>`): the page, or the
/// section itself once the page knows it (a section the person cannot see shows the page).
struct AppSettingsDestination: View {
    let model: AppModel
    let app: String
    let section: String?
    @State private var page: AppSettingsPageModel?
    /// No settings service on this session: nothing to load.
    @State private var unavailable = false

    var body: some View {
        Group {
            if let page {
                if let id = section, let s = page.sections.first(where: { $0.id == id }) {
                    AppSettingsSectionScreen(model: page, section: s)
                } else {
                    AppSettingsPageScreen(model: page)
                }
            } else if unavailable {
                EmptyState(title: "kernel.settingsPage.appUnavailable", systemImage: "app.dashed", id: "app-settings-unavailable")
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task {
            guard page == nil else { return }
            guard let service = AppSettingsServices.make(model.client) else {
                unavailable = true
                return
            }
            // Any app but the built-in pages is an add-on's (D28).
            let isAddOn = !NativeSettingsApps.all.contains { $0.app == app }
            if isAddOn { await model.addOns?.ensureLoaded() }
            let made = AppSettingsPageModel(
                app: app, service: service, isOffline: { [weak model] in model?.isOffline ?? false },
                addOn: isAddOn ? model.addOns?.directory?.addOn(name: app) : nil, isAddOn: isAddOn)
            made.appModel = model
            await made.load()
            page = made
        }
    }
}

/// A block model that hands its toasts to the page.
@MainActor
protocol ToastForwarding: AnyObject {
    var onToast: ((ToastMessage) -> Void)? { get set }
}

extension SettingsListModel: ToastForwarding {}
extension SettingsTreeModel: ToastForwarding {}
extension TicketsInboxRoutingModel: ToastForwarding {}

/// Why a settings page could not load, each with its own calm line (the core's `PageFailure`):
/// an app that is Off or a page that is not this person's has no Retry; no answer, a rate
/// limit or anything else can be tried again.
enum SettingsLoadFailure: Equatable {
    case offline, appOff, unavailable, rateLimited, failed

    init(_ f: SettingsFailure) {
        switch f.status {
        case 0: self = .offline
        case 410: self = .appOff
        case 403, 404: self = .unavailable
        case 429: self = .rateLimited
        default: self = .failed
        }
    }
}
