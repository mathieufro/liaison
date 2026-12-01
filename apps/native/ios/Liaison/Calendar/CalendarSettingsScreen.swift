// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// Calendar accounts: each connected Google account with whose it is and its health, Retry for a
/// failed import, connect / reconnect / disconnect in the system browser (D15, never an embedded
/// web view), and "Calendars to sync": one switch per calendar, rolled back when Google refuses.
@MainActor
@Observable
final class CalendarSettingsModel {
    let client: CalendarClient
    private(set) var accounts: [CalendarAccount] = []
    private(set) var calendars: [CalendarInfo] = []
    private(set) var loaded = false
    private(set) var failure: String?
    /// Per calendar: "Saved", "Waiting for approval", or "Not saved" with the message.
    private(set) var fieldState: [String: FieldState] = [:]
    var isOffline: Bool
    var toast: ToastMessage?
    private(set) var abilities: CalendarAbilities
    private let keys = RequestKeys()

    enum FieldState: Equatable {
        case saving, saved, pending
        case failed(String)
    }

    init(client: CalendarClient, isOffline: Bool) {
        self.client = client
        self.isOffline = isOffline
        abilities = client.abilities
        accounts = client.cachedAccounts() ?? []
        calendars = client.cachedCalendars() ?? []
        loaded = client.cachedAccounts() != nil
    }

    func load() async {
        abilities = await client.loadAbilities()
        do {
            accounts = try await client.accounts()
            calendars = try await client.calendars()
            failure = nil
        } catch {
            failure = String(format: String(localized: "calendar.accountsLoadFailed"), CalendarText.failure(error))
        }
        loaded = true
    }

    func calendars(of account: CalendarAccount) -> [CalendarInfo] {
        calendars.filter { $0.accountId == account.id || ($0.accountId == nil && accounts.count == 1) }
    }

    func setSelected(_ calendar: CalendarInfo, _ selected: Bool) async {
        guard !isOffline else { toast = CalendarText.offlineToast(); return }
        guard fieldState[calendar.id] != .saving else { return }
        let before = calendars
        calendars = calendars.map { c in
            var c = c
            if c.id == calendar.id { c.selected = selected }
            return c
        }
        fieldState[calendar.id] = .saving
        let action = "select:\(calendar.id)"
        do {
            let result = try await client.setSelected(
                calendarId: calendar.id, selected: selected, key: keys.key(action: action, payload: "\(selected)"))
            keys.answered(action: action)
            if result == .pending {
                calendars = before
                fieldState[calendar.id] = .pending
            } else {
                fieldState[calendar.id] = .saved
            }
        } catch {
            keys.failed(action, error.core)
            calendars = before
            fieldState[calendar.id] = .failed(CalendarText.failure(error))
        }
    }

    func retry(_ account: CalendarAccount) async {
        guard !isOffline else { toast = CalendarText.offlineToast(); return }
        let action = "retry:\(account.id)"
        do {
            try await client.retryImport(accountId: account.id, key: keys.key(action: action, payload: ""))
            keys.answered(action: action)
            toast = ToastMessage(text: String(localized: "calendar.retryQueued"))
            await load()
        } catch {
            keys.failed(action, error.core)
            toast = ToastMessage(text: CalendarText.failure(error), systemImage: "exclamationmark.circle")
        }
    }
}

struct CalendarSettingsDestination: View {
    let app: AppModel

    var body: some View {
        if let client = app.client?.calendar {
            CalendarSettingsScreen(model: CalendarSettingsModel(client: client, isOffline: app.isOffline), offline: app.isOffline)
        } else {
            EmptyState(title: "kernel.nav.calendar", systemImage: "calendar", id: "calendar-unavailable")
        }
    }
}

struct CalendarSettingsScreen: View {
    @State var model: CalendarSettingsModel
    var offline = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        List {
            Section {
                Text("calendar.settingsPage.accounts.description").font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let failure = model.failure {
                    Text(verbatim: failure).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("calendar-settings-failed")
                    Button("calendar.retry") { Task { await model.load() } }.accessibilityIdentifier("calendar-settings-retry")
                } else if model.loaded && model.accounts.isEmpty {
                    Text("calendar.noConnections").foregroundStyle(.secondary).accessibilityIdentifier("calendar-settings-empty")
                }
                ForEach(model.accounts) { account in accountRow(account) }
            } header: {
                HStack {
                    Text("calendar.settingsPage.accounts.title")
                    Spacer()
                    Text("kernel.settingsPage.justYou").font(.caption2.weight(.semibold))
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .background(Capsule().fill(Color.secondary.opacity(0.15)))
                }
            }
            Section {
                Button { openWeb() } label: { Label("calendar.connectPersonal", systemImage: "person.crop.circle.badge.plus") }
                    .accessibilityIdentifier("calendar-settings-connect-personal")
                if model.abilities.manageOrg {
                    Button { openWeb() } label: { Label("calendar.connectOrg", systemImage: "building.2") }
                        .accessibilityIdentifier("calendar-settings-connect-org")
                }
            } footer: {
                Text("native.calendar.connectInBrowser")
            }
            if !model.calendars.isEmpty {
                Section {
                    ForEach(model.calendars) { cal in calendarRow(cal) }
                } header: {
                    Text("calendar.calendarsToSync")
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(Text("calendar.connectionsSettingsLabel"))
        .navigationBarTitleDisplayMode(.inline)
        .toast($model.toast)
        .task { await model.load() }
        .refreshable { await model.load() }
        .onChange(of: offline) { _, now in model.isOffline = now }
        .accessibilityElement(children: .contain)
            .accessibilityIdentifier("calendar-settings")
    }

    private func accountRow(_ account: CalendarAccount) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: account.identifier).font(.body).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 6) {
                Text(account.isOrg ? "calendar.orgWide" : "calendar.personal")
                Text(verbatim: "·")
                Text(LocalizedStringKey("calendar.connectionStatus.\(account.status)"))
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            if account.failed, let error = account.lastSyncError {
                Text(verbatim: error).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 16) {
                if account.failed && (!account.isOrg || model.abilities.manageOrg) {
                    Button("calendar.retryImport") { Task { await model.retry(account) } }
                        .accessibilityIdentifier("calendar-settings-retry-\(account.id)")
                }
                if account.needsReconnect || account.failed {
                    Button("kernel.settingsPage.reconnect") { openWeb() }
                        .accessibilityIdentifier("calendar-settings-reconnect-\(account.id)")
                }
                Button("calendar.disconnect", role: .destructive) { openWeb() }
                    .accessibilityIdentifier("calendar-settings-disconnect-\(account.id)")
            }
            .buttonStyle(.borderless)
            .font(.footnote.weight(.semibold))
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar-settings-account-\(account.id)")
    }

    private func calendarRow(_ cal: CalendarInfo) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Toggle(isOn: Binding(get: { cal.selected }, set: { on in Task { await model.setSelected(cal, on) } })) {
                Label {
                    Text(verbatim: cal.name)
                } icon: {
                    Circle().fill(Color(hex: cal.color) ?? LiaisonColor.accent).frame(width: 12, height: 12)
                }
            }
            .disabled(model.fieldState[cal.id] == .saving)
            .accessibilityIdentifier("calendar-settings-select-\(cal.id)")
            switch model.fieldState[cal.id] {
            case .saved?: Text("kernel.settingsPage.saved").font(.caption).foregroundStyle(.secondary)
            case .pending?: Text("native.agent.waitingForApproval").font(.caption).foregroundStyle(.secondary)
            case .failed(let message)?:
                VStack(alignment: .leading, spacing: 2) {
                    Text("kernel.settingsPage.notSaved").font(.caption.weight(.semibold))
                    Text(verbatim: message).font(.caption).fixedSize(horizontal: false, vertical: true)
                    Button("calendar.retry") { Task { await model.setSelected(cal, !cal.selected) } }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.borderless)
                }
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("calendar-settings-select-error-\(cal.id)")
            case .saving?, nil: EmptyView()
            }
        }
    }

    /// Connect, reconnect and disconnect run on the server's calendar settings page, in the system browser.
    private func openWeb() {
        guard let origin = model.client.serverOrigin, let url = URL(string: origin + "/settings/apps/calendar") else { return }
        openURL(url)
    }
}
