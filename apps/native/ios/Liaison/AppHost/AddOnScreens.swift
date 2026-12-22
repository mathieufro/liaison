// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

extension EnvironmentValues {
    /// The add-ons of the current session (kernel screens draw their slot cards from it).
    @Entry var addOns: AddOnsModel? = nil
}

/// The calm row an app that needs a newer Liaison gets (S30): never a compatibility mode.
struct AddOnUpdateRow: View {
    let text: LocalizedStringKey

    var body: some View {
        Label(text, systemImage: "arrow.down.app")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("addons-update-row")
    }
}

/// Opens the add-on view [resolve] finds in the person's directory; while the list loads, a
/// spinner; when no add-on here draws it, [fallback] (the item on the web, as before P6).
struct AddOnViewHost<Fallback: View>: View {
    let app: AppModel
    let resolve: (AddOnDirectory) -> AddOnView?
    @ViewBuilder let fallback: () -> Fallback
    @State private var tried = false

    var body: some View {
        Group {
            if let addOns = app.addOns, let directory = addOns.directory, let view = resolve(directory) {
                AddOnContainer(app: app, addOns: addOns, view: view)
            } else if let addOns = app.addOns, addOns.directory == nil, addOns.loading || !tried {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityIdentifier("addons-view-loading")
            } else {
                fallback()
            }
        }
        .task {
            await app.addOns?.ensureLoaded()
            tried = true
        }
    }
}

/// One add-on view in the container, with the update row when the app needs a newer host API.
struct AddOnContainer: View {
    let app: AppModel
    let addOns: AddOnsModel
    let view: AddOnView
    @Environment(\.colorScheme) private var scheme
    @State private var made: (controller: AppHostController, navigation: AddOnNavigation)?

    var body: some View {
        Group {
            if let made {
                AppHostScreen(
                    controller: made.controller, pool: addOns.pool,
                    notice: SwiftAddOns.shared.needsNewerHost(app: view.app) ? "native.addons.updateView" : nil,
                    panel: view.panel)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .onAppear {
            guard made == nil else { return }
            // The navigation lives as long as the screen (the controller holds it weakly).
            let navigation = AddOnNavigation(model: app, app: view.app.name)
            made = (addOns.controller(view: view, navigation: navigation, dark: scheme == .dark, profile: app.profile), navigation)
        }
    }
}

/// An add-on view drawn inline in a native screen (a settings page's own block, S30): as tall
/// as the frame reports, the host's approval sheet over it, its own failure line.
struct AddOnInlineFrame: View {
    let app: AppModel?
    let addOns: AddOnsModel
    let view: AddOnView
    @Environment(\.colorScheme) private var scheme
    @State private var made: (controller: AppHostController, navigation: AddOnNavigation?)?
    @State private var attempt = 0

    var body: some View {
        Group {
            if let controller = made?.controller {
                switch controller.phase {
                case .failed, .missingExport:
                    Text("native.appHost.loadFailedTitle")
                        .font(.footnote).foregroundStyle(.secondary)
                        .accessibilityIdentifier("addons-inline-failed-\(view.exportName)")
                case .loading, .shown:
                    AppHostFrameView(controller: controller, pool: addOns.pool)
                        .id(attempt)
                        .frame(height: min(max(controller.height, 48), 4000))
                        .overlay { if controller.phase == .loading { ProgressView() } }
                        .accessibilityIdentifier("addons-inline-frame-\(view.exportName)")
                        .modifier(AppHostDecisionAlert(controller: controller))
                }
            } else {
                ProgressView().frame(height: 48)
            }
        }
        .onAppear {
            if let controller = made?.controller {
                if controller.isClosed { controller.prepareRetry(); attempt += 1 }
                return
            }
            let navigation = app.map { AddOnNavigation(model: $0, app: view.app.name) }
            made = (addOns.controller(view: view, navigation: navigation, dark: scheme == .dark, profile: app?.profile), navigation)
        }
        .onDisappear { made?.controller.close() }
    }
}

/// The contributions apps make to [slot] of the record [entityId], as a section of cards that
/// each open the contributing app's view in a pushed screen (D30). Nothing when there are none.
/// The screen that shows it reads the slot with `.addOnSlot(_:forTool:)`.
struct AddOnSlotCards: View {
    let slot: String
    let entityId: String
    var hostKey: String? = nil
    var forTool: String? = nil
    var panelProps: String? = nil
    /// One "3 apps" row that unfolds the cards (a screen whose own content comes first).
    var collapsed = false
    /// Drawn on its own rounded card, for a screen that is a scroll view rather than a list.
    var boxed = false
    @Environment(\.addOns) private var addOns

    var body: some View {
        let cards = addOns?.cards[AddOnsModel.slotKey(slot, forTool)] ?? []
        if let addOns, !cards.isEmpty {
            let list = AddOnSlotCardList(cards: cards, collapsed: collapsed) { c in
                addOns.open(.addOnSlot(app: c.app.name, component: c.component, label: c.label, entityId: entityId, hostKey: hostKey, panelProps: panelProps))
            }
            if boxed {
                VStack(alignment: .leading, spacing: 12) { list }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(.background.secondary, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            } else {
                list
            }
        }
    }
}

/// The slot's cards as small buttons in a screen's header (a board has no list to hold a section).
struct AddOnSlotChips: View {
    let slot: String
    let entityId: String
    @Environment(\.addOns) private var addOns

    var body: some View {
        let cards = addOns?.cards[AddOnsModel.slotKey(slot, nil)] ?? []
        if let addOns, !cards.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(cards, id: \.id) { c in
                        Button {
                            addOns.open(.addOnSlot(app: c.app.name, component: c.component, label: c.label, entityId: entityId, hostKey: nil))
                        } label: {
                            Label { Text(verbatim: c.label) } icon: { Image(systemName: "square.grid.2x2") }
                        }
                        .buttonStyle(.bordered).controlSize(.small)
                        .accessibilityLabel(Text(verbatim: String(format: String(localized: "native.addons.slotOpen"), c.label, addOnName(c.app))))
                        .accessibilityIdentifier("addons-slot-\(c.app.name)-\(c.id)")
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("addons-slots")
        }
    }
}

/// The cards themselves (screenshot tests draw this).
struct AddOnSlotCardList: View {
    let cards: [AddOnSlotCard]
    var collapsed = false
    let onOpen: (AddOnSlotCard) -> Void
    @State private var expanded = false

    var body: some View {
        if collapsed {
            Section {
                Button {
                    withAnimation { expanded.toggle() }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "square.grid.2x2").foregroundStyle(.tint).accessibilityHidden(true)
                        Text(verbatim: String.localizedStringWithFormat(NSLocalizedString("native.addons.slotsCount", comment: ""), cards.count))
                            .foregroundStyle(.primary)
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.forward")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("addons-slots-disclosure")
                if expanded { rows }
            }
        } else {
            Section {
                rows
            } header: {
                Text("native.addons.slotsHeader").accessibilityIdentifier("addons-slots")
            }
        }
    }

    private var rows: some View {
        ForEach(cards, id: \.id) { c in
            Button { onOpen(c) } label: {
                HStack(spacing: 12) {
                    Image(systemName: "square.grid.2x2").foregroundStyle(.tint).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: c.label).foregroundStyle(.primary)
                        Text(verbatim: addOnName(c.app)).font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.forward").font(.footnote).foregroundStyle(.tertiary).accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: String(format: String(localized: "native.addons.slotOpen"), c.label, addOnName(c.app))))
            .accessibilityIdentifier("addons-slot-\(c.app.name)-\(c.id)")
        }
    }
}

extension View {
    /// Reads [slot]'s contributions for the cards an `AddOnSlotCards` of this screen draws.
    func addOnSlot(_ slot: String, forTool: String? = nil) -> some View {
        modifier(AddOnSlotLoader(slot: slot, forTool: forTool))
    }
}

private struct AddOnSlotLoader: ViewModifier {
    let slot: String
    let forTool: String?
    @Environment(\.addOns) private var addOns

    func body(content: Content) -> some View {
        content.task(id: AddOnsModel.slotKey(slot, forTool)) { await addOns?.loadCards(slot: slot, forTool: forTool) }
    }
}

/// You > Apps (S32): the person's add-ons with their views; each opens here and shares its
/// universal link. No App store on iOS (D2).
struct AppsIndexScreen: View {
    let app: AppModel

    var body: some View {
        Group {
            if let addOns = app.addOns {
                AppsIndexList(addOns: addOns, onOpen: { app.select(.appView(path: $0.path), in: .appsIndex, on: app.selectedTab) })
                    .task { await addOns.load() }
            } else {
                EmptyState(title: "native.addons.appsEmptyTitle", systemImage: "square.grid.2x2", id: "addons-index-empty")
            }
        }
        .navigationTitle(Text("native.addons.appsTitle"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The index's list over a loaded (or loading, or failed) directory.
struct AppsIndexList: View {
    let addOns: AddOnsModel
    let onOpen: (AddOnView) -> Void

    var body: some View {
        let directory = addOns.directory
        let entries = directory?.index() ?? []
        List {
            if directory == nil && addOns.failed {
                ErrorState(title: "native.addons.appsFailed", id: "addons-index-failed") { Task { await addOns.load() } }
            } else if directory != nil {
                Section {
                    Text("native.addons.appsIntro").font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if entries.isEmpty {
                    EmptyState(title: "native.addons.appsEmptyTitle", systemImage: "square.grid.2x2",
                               message: "native.addons.appsEmptyBody", id: "addons-index-empty")
                }
                ForEach(entries, id: \.app.name) { entry in
                    Section {
                        ForEach(SwiftAddOns.shared.views(entry: entry), id: \.path) { view in
                            AppsIndexRow(view: view, link: URL(string: addOns.serverOrigin + view.path), onOpen: onOpen)
                        }
                    } header: {
                        HStack(spacing: 10) {
                            AppGlyph(appId: entry.app.name, systemImage: "square.grid.2x2")
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: addOnName(entry.app))
                                Text(verbatim: AddOnText.publisher(entry.app)).textCase(nil).font(.caption)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("addons-index-app-\(entry.app.name)")
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .overlay { if directory == nil && !addOns.failed { ProgressView().accessibilityIdentifier("addons-index-loading") } }
        .refreshable { await addOns.load() }
        .accessibilityIdentifier("addons-index")
    }
}

/// One view of an app: opens in the container; its universal link shares.
private struct AppsIndexRow: View {
    let view: AddOnView
    let link: URL?
    let onOpen: (AddOnView) -> Void

    var body: some View {
        HStack(spacing: 12) {
            Button { onOpen(view) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: view.title).foregroundStyle(.primary)
                    Text(verbatim: view.path).font(.footnote.monospaced()).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: String(format: String(localized: "native.addons.openView"), view.title)))
            .accessibilityIdentifier("addons-index-view-\(view.path)")
            if let link {
                ShareLink(item: link) {
                    Image(systemName: "square.and.arrow.up")
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(Text(verbatim: String(format: String(localized: "native.addons.shareView"), view.title)))
                .accessibilityIdentifier("addons-index-share-\(view.path)")
            }
        }
    }
}

enum AddOnText {
    /// Who made the app: Liaison, its author, or the workspace itself.
    static func publisher(_ app: AddOn) -> String {
        if app.byLiaison { return String(localized: "native.addons.byLiaison") }
        if let author = app.author, !author.isEmpty { return String(format: String(localized: "native.addons.byAuthor"), author) }
        return String(localized: "native.addons.byWorkspace")
    }
}

/// The add-on's name as the web's `appLabel` reads it (the catalog's for a French reader, else the manifest's).
func addOnName(_ app: AddOn) -> String {
    let english = (Bundle.main.preferredLocalizations.first ?? "en").hasPrefix("en")
    return AppNames.shared.addOn(app: app.name, manifestName: app.displayName, english: english, text: { SearchLabels.localized($0) })
}
