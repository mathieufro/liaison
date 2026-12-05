// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The window: launch, onboarding, the tabs, or a gate. The app lock's cover is not here:
/// `LockWindow` draws it in its own window above everything this view presents.
struct RootView: View {
    @Bindable var model: AppModel
    let lock: AppLock
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        content
        // A live call's surfaces stay whatever the window shows: a sign-in to add a
        // server, an update gate (CALI-8), not only the tabs.
        .callSurfaces(app: model)
        .liaisonTheme()
        .sheet(item: $model.pendingServerSwitch) { pending in
            ServerSwitchConfirmView(
                pending: pending, onConnect: { model.confirmServerSwitch() }, onCancel: { model.cancelServerSwitch() }
            )
            .presentationDetents([.medium, .large])
        }
        .sheet(item: $model.deletionNotice) { notice in
            DeletionDoneView(notice: notice) { model.deletionNotice = nil }
        }
        .onChange(of: scenePhase) { _, phase in
            model.scenePhaseChanged(active: phase == .active, background: phase == .background)
        }
        // The app lock engaging locks the private mailbox: its keys are zeroed with it.
        .onChange(of: lock.isLocked) { _, locked in
            if locked { model.lockMail() }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .launching:
            Color(uiColor: .systemBackground).ignoresSafeArea()
        case .onboarding:
            OnboardingView(model: model.onboarding)
        case .signedIn:
            ShellView(model: model, lock: lock)
                .environment(lock)
                .environment(\.unreachableWorkspace, model.unreachableHost.map { host in
                    UnreachableWorkspace(host: host) { Task { await model.refreshAll() } }
                })
        case .clientUpdateRequired:
            ClientUpdateRequiredView()
        case .serverUpdateRequired(let host):
            ServerUpdateRequiredView(host: host) { model.chooseAnotherServer() }
        case .orgSuspended(let info):
            OrgSuspendedView(info: info, retry: { model.retrySuspended() }, signOut: { Task { await model.signOut() } })
        case .secondFactorRequired(let address):
            SecondFactorGateView(model: model, address: address)
        }
    }
}

/// 426: this version is below the server's minimum.
struct ClientUpdateRequiredView: View {
    var body: some View {
        ContentUnavailableView {
            Label("native.update.requiredTitle", systemImage: "arrow.down.app")
        } description: {
            Text("native.update.requiredBody")
        } actions: {
            PrimaryButton(title: "native.update.requiredAction", id: "update-required-action") {
                UIApplication.shared.open(AppStore.pageURL)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("client-update-required")
    }
}

/// The server predates native mode.
struct ServerUpdateRequiredView: View {
    let host: String
    let chooseAnother: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("native.update.serverTitle", systemImage: "server.rack")
        } description: {
            Text(String(format: String(localized: "native.update.serverBody"), host))
        } actions: {
            SecondaryButton(title: "native.update.chooseServer", id: "server-update-choose", action: chooseAnother)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("server-update-required")
    }
}

/// The workspace is suspended or closed for billing (web OrgSuspendedPage): one sentence,
/// the billing contact the server sent, and for an admin while access remains the date until
/// which the data can be exported (on the web). No Billing and nothing about paying (S14).
struct OrgSuspendedView: View {
    let info: OrgSuspensionInfo
    let retry: () -> Void
    let signOut: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("cloud-limits.suspended.title")
                    .font(.title2.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Text("cloud-limits.suspended.sentence")
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let until = info.adminUntil {
                    Text(String(format: String(localized: "cloud-limits.native.adminUntil"), until.formatted(date: .long, time: .omitted)))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("org-suspended-until")
                }
                if let contact = info.contact, let mail = URL(string: "mailto:\(contact)") {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("cloud-limits.suspended.contact")
                        Link(contact, destination: mail)
                            .accessibilityIdentifier("org-suspended-contact")
                    }
                }
                PrimaryButton(title: "native.kit.retry", id: "org-suspended-retry", fullWidth: true, action: retry)
                SecondaryButton(title: "cloud-limits.suspended.signOut", id: "org-suspended-sign-out", fullWidth: true, action: signOut)
            }
            .padding(24)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org-suspended")
    }
}

/// The app lock's cover: nothing of the app shows behind it, nor in the app switcher.
struct LockView: View {
    let lock: AppLock

    var body: some View {
        ZStack {
            Rectangle().fill(.regularMaterial).ignoresSafeArea()
            VStack(spacing: 16) {
                Image(systemName: "lock.fill")
                    .font(.largeTitle)
                    .foregroundStyle(LiaisonColor.accent)
                    .accessibilityHidden(true)
                Text("kernel.appLockTitle")
                    .font(.title2.weight(.semibold))
                    .multilineTextAlignment(.center)
                if lock.failed {
                    Text("kernel.appLockFailed")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                if lock.isLocked {
                    PrimaryButton(title: "kernel.appLockUnlock", systemImage: "faceid", id: "app-lock-unlock") {
                        Task { await lock.unlock() }
                    }
                }
            }
            .padding(24)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("app-lock")
    }
}

/// A link named another server: show its host, never switch silently (S12).
struct ServerSwitchConfirmView: View {
    let pending: PendingServerSwitch
    let onConnect: () -> Void
    let onCancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(pending.target.isLiaisonCloud ? "native.onboarding.cloudDeepLinkConfirm" : "native.onboarding.deepLinkConfirm")
                .font(.title3.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            BreakableText(pending.target.label)
                .font(.body.monospaced())
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
                .accessibilityIdentifier("server-switch-host")
            if !pending.target.isLiaisonCloud {
                Label("native.onboarding.notCloudHint", systemImage: "info.circle")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("server-switch-not-cloud")
            }
            Spacer(minLength: 0)
            PrimaryButton(title: "native.onboarding.connectAction", id: "server-switch-connect", fullWidth: true, action: onConnect)
            SecondaryButton(title: "kernel.common.cancel", id: "server-switch-cancel", fullWidth: true, action: onCancel)
        }
        .padding(24)
        // Contain, or the container's id replaces every control's own (P2W-13).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("server-switch-confirm")
    }
}

/// The App Store page the Update action opens: Liaison's record (the same App ID as 1.0).
enum AppStore {
    static let appID = "6812669320"
    static let pageURL = URL(string: "https://apps.apple.com/app/id\(appID)")!
}

/// Before the tabs, for an admin whose workspace requires two-step verification (web
/// ProtectedRoute's gate): its setup, and a way out.
struct SecondFactorGateView: View {
    let model: AppModel
    let address: ServerAddress

    var body: some View {
        NavigationStack {
            if let gate = model.servers.client(for: address) as? AccountRecovering {
                TwoFactorSetupView(model: TwoFactorSetupModel(flow: gate.gateTwoFactorFlow()), gated: true) {
                    Task { await model.secondFactorDone(on: address) }
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("kernel.servers.signOut") { Task { await model.leaveSecondFactorGate(on: address) } }
                            .accessibilityIdentifier("you.twoFactor.gate.signOut")
                    }
                }
            }
        }
        .accessibilityIdentifier("you.twoFactor.gate")
    }
}
