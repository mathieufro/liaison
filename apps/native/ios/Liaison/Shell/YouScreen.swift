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

    var body: some View {
        List {
            Section {
                ProfileHeader(profile: model.profile, host: model.current?.host)
            }
            Section("kernel.common.settings") {
                NavigationLink {
                    NotificationSettingsScreen(push: model.push)
                } label: {
                    Label("kernel.shellUi.notifications", systemImage: "bell.badge")
                }
                .accessibilityIdentifier("settings-notifications")
                NavigationLink {
                    SecuritySettingsScreen(lock: lock)
                } label: {
                    Label("kernel.security", systemImage: "lock.shield")
                }
                .accessibilityIdentifier("settings-security")
                AppLockToggle(lock: lock)
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                } label: {
                    LabeledContent {
                        Image(systemName: "arrow.up.forward").foregroundStyle(.tertiary)
                    } label: {
                        Label("kernel.settings.language", systemImage: "globe")
                    }
                }
                .foregroundStyle(.primary)
                .accessibilityIdentifier("settings-language")
                NavigationLink {
                    AboutScreen(host: model.current?.origin)
                } label: {
                    Label("native.settings.about", systemImage: "info.circle")
                }
                .accessibilityIdentifier("settings-about")
            }
            Section {
                Button(role: .destructive) {
                    confirmingSignOut = true
                } label: {
                    Label("kernel.servers.signOut", systemImage: "rectangle.portrait.and.arrow.right")
                }
                .accessibilityIdentifier("settings-sign-out")
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("native.shell.you")
        .confirmationDialog(
            "native.settings.signOutTitle", isPresented: $confirmingSignOut, titleVisibility: .visible
        ) {
            Button("kernel.servers.signOut", role: .destructive) { Task { await model.signOut() } }
                .accessibilityIdentifier("settings-sign-out-confirm")
            Button("kernel.common.cancel", role: .cancel) {}
        } message: {
            Text(String(format: String(localized: "native.settings.signOutMessage"), model.current?.host ?? ""))
        }
        .accessibilityIdentifier("you-screen")
    }
}

/// The signed-in person: picture or initials, name, email and the server.
struct ProfileHeader: View {
    let profile: Profile?
    let host: String?

    var body: some View {
        HStack(spacing: 14) {
            Avatar(name: profile?.name ?? host ?? "", baseSize: 56)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: profile?.name ?? "")
                    .font(.title3.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                if let email = profile?.email, !email.isEmpty {
                    Text(verbatim: email).font(.subheadline).foregroundStyle(.secondary)
                }
                if let host {
                    Text(verbatim: host).font(.footnote).foregroundStyle(.tertiary)
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("profile-header")
    }
}

/// App lock: asks for Face ID before it turns on.
struct AppLockToggle: View {
    let lock: AppLock

    var body: some View {
        Toggle(isOn: Binding(get: { lock.isEnabled }, set: { value in Task { await lock.setEnabled(value) } })) {
            Label("native.settings.appLock", systemImage: "faceid")
        }
        .accessibilityIdentifier("settings-app-lock")
    }
}

struct SecuritySettingsScreen: View {
    let lock: AppLock

    var body: some View {
        Form {
            Section {
                AppLockToggle(lock: lock)
            } footer: {
                Text("native.settings.appLockFooter")
            }
        }
        .navigationTitle("kernel.security")
        .accessibilityIdentifier("security-screen")
    }
}

/// Notifications: the system permission, managed in the Settings app.
struct NotificationSettingsScreen: View {
    let push: PushCoordinator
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
        }
        .navigationTitle("native.settings.about")
        .accessibilityIdentifier("about-screen")
    }
}
