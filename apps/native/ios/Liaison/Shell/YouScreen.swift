// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit
import UserNotifications

/// You: the profile header and the Settings root (S15/S19 basics). No plan, billing or
/// purchase row on iOS (S14).
struct YouScreen: View {
    let model: AppModel
    let lock: AppLock

    @State private var confirmingSignOut = false
    @State private var adminVisible = false

    var body: some View {
        List {
            Section {
                ProfileHeader(profile: model.profile, host: model.current?.label)
                if let host = model.current?.label {
                    // The server on its own row, as Settings lists an account's details.
                    LabeledContent("native.settings.server") {
                        BreakableText(host).foregroundStyle(.secondary).multilineTextAlignment(.trailing)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("profile-server")
                }
            }
            Section("kernel.common.settings") {
                NavigationLink(value: AppDestination.youPage(.notifications)) {
                    SettingsLabel("kernel.shellUi.notifications", systemImage: "bell.badge.fill", tint: .red)
                }
                .accessibilityIdentifier("settings-notifications")
                NavigationLink(value: AppDestination.youPage(.security)) {
                    SettingsLabel("kernel.security", systemImage: "lock.shield.fill", tint: .grey)
                }
                .accessibilityIdentifier("settings-security")
                if model.youSettings != nil {
                    NavigationLink(value: AppDestination.youPage(.sidebar)) {
                        SettingsLabel("kernel.sidebarSettings.title", systemImage: "sidebar.left", tint: .teal)
                    }
                    .accessibilityIdentifier(YouSettingsIds.sidebarRow)
                }
                AppLockToggle(lock: lock)
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                } label: {
                    LabeledContent {
                        Image(systemName: "arrow.up.forward").foregroundStyle(.tertiary)
                    } label: {
                        SettingsLabel("kernel.settings.language", systemImage: "globe", tint: .blue)
                    }
                }
                .foregroundStyle(.primary)
                .accessibilityIdentifier("settings-language")
                NavigationLink(value: AppDestination.youPage(.appSettings)) {
                    SettingsLabel("native.appSettings.title", systemImage: "square.grid.2x2.fill", tint: .orange)
                }
                .accessibilityIdentifier("settings-apps")
                if model.connections != nil { ConnectionsYouRow(app: model) }
                if adminVisible { AdminYouRow(app: model) }
                // The add-ons and their views (S32); no App store on iOS (D2).
                NavigationLink(value: AppDestination.appsIndex) {
                    SettingsLabel("native.addons.appsRow", systemImage: "square.stack.3d.up.fill", tint: .indigo)
                }
                .accessibilityIdentifier("you.row.apps")
                NavigationLink(value: AppDestination.youPage(.servers)) {
                    SettingsLabel("native.servers.row", systemImage: "server.rack", tint: .grey)
                }
                .accessibilityIdentifier("settings-servers")
                NavigationLink(value: AppDestination.youPage(.about)) {
                    SettingsLabel("native.settings.about", systemImage: "info", tint: .grey)
                }
                .accessibilityIdentifier("settings-about")
            }
            Section {
                Button {
                    model.bugReportShown = true
                } label: {
                    SettingsLabel("kernel.bugReport.title", systemImage: "ladybug.fill", tint: .green)
                }
                .foregroundStyle(.primary)
                .accessibilityIdentifier("settings-bug-report")
            }
            Section {
                Button(role: .destructive) {
                    confirmingSignOut = true
                } label: {
                    Label("kernel.servers.signOut", systemImage: "rectangle.portrait.and.arrow.right")
                }
                .accessibilityIdentifier("settings-sign-out")
                // On the button, so the dialog (a popover on iPad and on iOS 26) points at it,
                // not at the top of the list (P2W-6).
                .confirmationDialog(
                    "native.settings.signOutTitle", isPresented: $confirmingSignOut, titleVisibility: .visible
                ) {
                    Button("kernel.servers.signOut", role: .destructive) { Task { await model.signOut() } }
                        .accessibilityIdentifier("settings-sign-out-confirm")
                    Button("kernel.common.cancel", role: .cancel) {}
                } message: {
                    Text(String(format: String(localized: "native.settings.signOutMessage"), model.current?.label ?? ""))
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("native.shell.you")
        .accessibilityIdentifier("you-screen")
        .task(id: model.current) { adminVisible = await AdminYouRow.visible(model) }
    }
}

/// The signed-in person: picture or initials, name and email (the server has its own row below).
/// At accessibility
/// text sizes the picture goes above the text, which then has the row's whole width
/// (P2W-12); VoiceOver reads the name once (the picture is decoration here, P2W-11).
struct ProfileHeader: View {
    let profile: Profile?
    let host: String?

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(spacing: 14))
        layout {
            Avatar(name: profile?.name ?? host ?? "", seed: profile?.id, baseSize: 56)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: profile?.name ?? "")
                    .font(.title3.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                if let email = profile?.email, !email.isEmpty {
                    // One line, shortened in the middle so both ends of the address stay; at
                    // accessibility sizes it wraps by character instead (never mid-word hyphens).
                    if typeSize.isAccessibilitySize {
                        BreakableText(email).font(.subheadline).foregroundStyle(.secondary)
                    } else {
                        Text(verbatim: email)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("profile-header")
    }
}

/// App lock: asks for Face ID before it turns on. On a device without a passcode the
/// switch cannot turn on, and the row says what to do instead of staying silently off (P2W-7).
struct AppLockToggle: View {
    let lock: AppLock
    @Environment(\.scenePhase) private var scenePhase
    @State private var available = true

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: Binding(get: { lock.isEnabled }, set: { value in Task { await lock.setEnabled(value) } })) {
                SettingsLabel("native.settings.appLock", systemImage: "faceid", tint: .blue)
            }
            .disabled(!available && !lock.isEnabled)
            .accessibilityIdentifier("settings-app-lock")
            if !available && !lock.isEnabled {
                Text("native.you.appLockUnavailable")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("app-lock-unavailable")
            }
        }
        .onAppear { available = lock.isAvailable }
        .onChange(of: scenePhase) { _, phase in if phase == .active { available = lock.isAvailable } }
    }
}

struct SecuritySettingsScreen: View {
    let model: AppModel
    let lock: AppLock

    var body: some View {
        Form {
            Section {
                AppLockToggle(lock: lock)
            } footer: {
                Text("native.settings.appLockFooter")
            }
            Section {
                if model.profile?.totpEnabled != true, model.youSettings != nil {
                    // Off: set it up here (web SecondFactorEnrollment).
                    NavigationLink(value: AppDestination.youPage(.twoFactor)) { twoFactorLine }
                        .accessibilityIdentifier("security-two-factor")
                } else {
                    twoFactorLine.accessibilityIdentifier("security-two-factor")
                }
            }
            Section {
                NavigationLink {
                    deletionScreen
                } label: {
                    Label("native.account.deleteRow", systemImage: "person.crop.circle.badge.xmark")
                        .foregroundStyle(.red)
                }
                .accessibilityIdentifier("security-delete-account")
            } footer: {
                Text("native.account.deleteHint")
            }
        }
        .navigationTitle("kernel.security")
        .accessibilityIdentifier("security-screen")
    }

    private var twoFactorLine: some View {
        LabeledContent("kernel.twoFactorAuthentication") {
            Text(LocalizedStringKey(model.profile?.totpEnabled == true ? "kernel.twoFactorAuthenticationIsEnabled" : "native.you.twoFactorOff"))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private var deletionScreen: some View {
        if let deleter = model.accountDeleting, let address = model.current {
            AccountDeletionScreen(model: AccountDeletionModel(
                host: address.label, email: model.profile?.email ?? model.client?.cachedProfile()?.email ?? "",
                deleter: deleter, isOffline: { [weak model] in model?.isOffline ?? true },
                onDeleted: { [weak model] outcome in model?.accountDeleted(outcome) },
                onUnconfirmed: { [weak model] in model?.checkUnconfirmedDeletion() },
                passwordOffered: model.profile?.passwordConfirmsDeletion == true))
        } else {
            ContentUnavailableView("native.account.unavailable", systemImage: "person.crop.circle.badge.exclamationmark")
                .accessibilityIdentifier("account-delete-unavailable")
        }
    }
}

/// Notifications: the system permission, managed in the Settings app, then the workspace's
/// preferences (kinds, digest, reminders, work hours, muted conversations, on call).
struct NotificationSettingsScreen: View {
    let push: PushCoordinator
    var preferences: YouSettingsService?
    @State private var status: UNAuthorizationStatus?

    var body: some View {
        Form {
            Section {
                LabeledContent("native.settings.notificationsStatus") {
                    Text(statusKey).foregroundStyle(.secondary)
                }
                if status == .notDetermined {
                    Button("native.push.offerAllow") {
                        Task {
                            await push.requestFromSettings()
                            status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
                        }
                    }
                    .accessibilityIdentifier("notifications-turn-on")
                } else {
                    Button("native.settings.openSystemSettings") {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    }
                    .accessibilityIdentifier("notifications-open-settings")
                }
            } footer: {
                Text("native.settings.notificationsFooter")
            }
            if let preferences {
                NotificationPreferencesSections(model: NotificationPreferencesModel(service: preferences))
            }
        }
        .navigationTitle("kernel.shellUi.notifications")
        .task { status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus }
        .accessibilityIdentifier("notifications-screen")
    }

    private var statusKey: LocalizedStringKey {
        switch status {
        case .authorized, .provisional, .ephemeral: "native.settings.notificationsOn"
        case .denied: "native.settings.notificationsOff"
        default: "native.settings.notificationsNotAsked"
        }
    }
}

struct AboutScreen: View {
    let host: String?

    var body: some View {
        Form {
            LabeledContent("native.settings.appVersion") { Text(verbatim: AppVersion.current) }
            LabeledContent("native.settings.coreVersion") { Text(verbatim: CoreVersion.current) }
                .accessibilityIdentifier("core-version")
            if let host {
                LabeledContent("native.settings.server") { Text(verbatim: host) }
            }
            Section {
                Link("native.about.privacy", destination: ProductLinks.privacy())
                    .accessibilityIdentifier("about-privacy")
                Link("native.about.terms", destination: ProductLinks.terms())
                    .accessibilityIdentifier("about-terms")
                NavigationLink("native.about.licences") { LicencesScreen() }
                    .accessibilityIdentifier("about-licences")
            }
        }
        .navigationTitle("native.settings.about")
        .accessibilityIdentifier("about-screen")
    }
}

/// One of You's settings pages, opened as a path value (`AppDestination.youPage`). The lock comes
/// from the environment, where the shell puts it.
struct YouPageScreen: View {
    let model: AppModel
    let page: YouPage
    @Environment(AppLock.self) private var lock

    var body: some View {
        switch page {
        case .notifications: NotificationSettingsScreen(push: model.push, preferences: model.youSettings)
        case .security: SecuritySettingsScreen(model: model, lock: lock)
        case .appSettings:
            AppSettingsAppsScreen(addOns: model.addOns)
        case .servers: ServersScreen(model: model)
        case .about: AboutScreen(host: model.current?.origin)
        case .sidebar:
            if let service = model.youSettings, let origin = model.current?.origin {
                SidebarSettingsScreen(service: service, origin: origin)
            }
        case .twoFactor:
            if let service = model.youSettings {
                TwoFactorSetupView(model: TwoFactorSetupModel(flow: service.twoFactorFlow())) {
                    Task { await model.refreshProfile() }
                }
            }
        }
    }
}
