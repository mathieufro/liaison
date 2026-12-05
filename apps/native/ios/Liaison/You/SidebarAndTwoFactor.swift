// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// You > Sidebar: which Work rows show (a display preference; a hidden app still opens from
/// search and links). Each switch saves the whole list; a refused save puts it back.
struct SidebarSettingsScreen: View {
    let service: YouSettingsService
    let origin: String
    @State private var failed = false
    private var store: SidebarStore { SidebarStore.shared }

    var body: some View {
        Form {
            Section {
                if let hidden = store.hidden[origin] {
                    ForEach(SidebarApps.shared.WORK_ENTRIES, id: \.self) { id in
                        Toggle(isOn: Binding(
                            get: { SidebarApps.shared.shown(id: id, hidden: hidden) },
                            set: { show in Task { await toggle(id, show: show, from: hidden) } }
                        )) {
                            Text(verbatim: SidebarApps.shared.labelKey(id: id).map { CNT.textOr($0, id) } ?? id)
                        }
                        .accessibilityIdentifier(YouSettingsIds.sidebar(id))
                    }
                } else {
                    ProgressView()
                }
            } header: {
                Text("kernel.sidebarSettings.intro")
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    if failed { Text("kernel.sidebarSettings.saveFailed").foregroundStyle(.red) }
                    Text("kernel.sidebarSettings.note")
                }
            }
        }
        .navigationTitle("kernel.sidebarSettings.title")
        .accessibilityIdentifier(YouSettingsIds.sidebar)
        .task { await store.load(origin: origin, service: service) }
    }

    private func toggle(_ id: String, show: Bool, from hidden: [String]) async {
        let next = SidebarApps.shared.toggled(hidden: hidden, id: id, show: show)
        store.hidden[origin] = next
        do {
            store.hidden[origin] = try await service.saveHiddenSidebarApps(next)
            failed = false
        } catch {
            store.hidden[origin] = hidden
            failed = true
        }
    }
}

/// Two-step verification setup (web SecondFactorEnrollment): an emailed code, then the
/// authenticator (opened on this phone through its `otpauth://` link, or the secret typed in), the
/// recovery codes kept, and a code from the app. [gated]: the server asks an admin to set it up
/// before anything else. [onDone] runs once it is on.
@MainActor
@Observable
final class TwoFactorSetupModel {
    let flow: TwoFactorFlow
    private(set) var state: TwoFactorState
    var emailCode = ""
    var appCode = ""

    init(flow: TwoFactorFlow) {
        self.flow = flow
        state = flow.state
    }

    func sendCode() async { await run { await flow.sendCode() } }
    func submitEmailCode() async { await run { await flow.submitEmailCode(emailCode) } }
    func codesSaved() { flow.codesSaved(); state = flow.state }
    func confirm() async { await run { await flow.confirm(appCode) } }

    private func run(_ step: () async -> Void) async {
        guard !state.busy else { return }
        await step()
        state = flow.state
    }
}

struct TwoFactorSetupView: View {
    @State var model: TwoFactorSetupModel
    var gated = false
    var onDone: () -> Void = {}
    @Environment(\.openURL) private var openURL

    var body: some View {
        Form {
            if gated { Section { Text("kernel.secondFactorRequired.desc") } }
            switch model.state.step {
            case .verify: verify
            case .scan: scan
            case .confirm: confirm
            case .done:
                Section { Text("kernel.twoFactorAuthenticationIsEnabled").accessibilityIdentifier(YouSettingsIds.twoFactorDone) }
            }
            if let e = model.state.error {
                Section { Text(verbatim: CNT.text(e.key)).foregroundStyle(.red).accessibilityIdentifier(YouSettingsIds.twoFactorError) }
            }
        }
        .navigationTitle("kernel.secondFactorRequired.title")
        // A large title cut this one ("Set up two-step verifi…") on a phone; the body explains it.
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier(YouSettingsIds.twoFactor)
        .onChange(of: model.state.step) { if model.state.step == .done { onDone() } }
    }

    @ViewBuilder private var verify: some View {
        Section {
            if !model.state.codeSent {
                Button("kernel.settingsUi.emailMeACode") { Task { await model.sendCode() } }
                    .disabled(model.state.busy)
                    .accessibilityIdentifier(YouSettingsIds.twoFactorSend)
            } else {
                codeField("native.twoFactor.emailCode", text: $model.emailCode, id: YouSettingsIds.twoFactorEmailCode)
                Button("kernel.common.continue") { Task { await model.submitEmailCode() } }
                    .disabled(model.state.busy || model.emailCode.count != 6)
                    .accessibilityIdentifier(YouSettingsIds.twoFactorContinue)
                Button("kernel.settingsUi.resendCode") { Task { await model.sendCode() } }
                    .disabled(model.state.busy)
                    .accessibilityIdentifier("you.twoFactor.resend")
            }
        }
    }

    @ViewBuilder private var scan: some View {
        Section {
            Text("native.twoFactor.addToApp")
            if let uri = model.state.otpauthUri, let url = URL(string: uri) {
                Button("native.twoFactor.openApp") { openURL(url) }.accessibilityIdentifier(YouSettingsIds.twoFactorOpenApp)
            }
            if let secret = model.state.secret {
                LabeledContent("native.twoFactor.secretLabel") {
                    Text(verbatim: Self.grouped(secret)).font(.body.monospaced()).textSelection(.enabled)
                        .accessibilityIdentifier(YouSettingsIds.twoFactorSecret)
                }
            }
        }
        if !model.state.recoveryCodes.isEmpty {
            Section {
                Text(verbatim: model.state.recoveryCodes.joined(separator: "\n")).font(.body.monospaced()).textSelection(.enabled)
            } header: {
                Text("kernel.recoveryCodes")
            } footer: {
                Text("kernel.settingsUi.saveTheseCodesSecurelyYouCan")
            }
        }
        Section {
            Button("kernel.settingsUi.iVeSavedMyRecoveryCodes") { model.codesSaved() }.accessibilityIdentifier(YouSettingsIds.twoFactorSaved)
        }
    }

    @ViewBuilder private var confirm: some View {
        Section {
            codeField("native.twoFactor.appCode", text: $model.appCode, id: YouSettingsIds.twoFactorCode)
            Button("kernel.settingsUi.verifyAndEnable") { Task { await model.confirm() } }
                .disabled(model.state.busy || model.appCode.count != 6)
                .accessibilityIdentifier(YouSettingsIds.twoFactorConfirm)
        }
    }

    private func codeField(_ label: LocalizedStringKey, text: Binding<String>, id: String) -> some View {
        TextField(label, text: text)
            .keyboardType(.numberPad)
            .textContentType(.oneTimeCode)
            .onChange(of: text.wrappedValue) { text.wrappedValue = String(text.wrappedValue.filter(\.isNumber).prefix(6)) }
            .accessibilityIdentifier(id)
    }

    /// The secret in groups of four, easier to type into an authenticator.
    static func grouped(_ secret: String) -> String {
        stride(from: 0, to: secret.count, by: 4).map { i in
            let start = secret.index(secret.startIndex, offsetBy: i)
            return String(secret[start..<secret.index(start, offsetBy: min(4, secret.count - i))])
        }.joined(separator: " ")
    }
}
