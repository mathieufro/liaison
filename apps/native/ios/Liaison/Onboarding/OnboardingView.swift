// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Onboarding and sign-in: pushed screens in one stack (cognitive work is never a popup).
struct OnboardingView: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        NavigationStack(path: $model.path) {
            Group {
                switch model.root {
                case .cloud: CloudEmailScreen(model: model)
                case .address: ServerAddressScreen(model: model)
                }
            }
            .toolbar {
                if model.canCancel {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("kernel.common.cancel") { model.cancel() }
                            .accessibilityIdentifier("onboarding-cancel")
                    }
                }
            }
            .navigationDestination(for: OnboardingStep.self) { step in
                switch step {
                case .cloudCode:
                    CodeScreen(model: model, resend: { await model.resendCloudCode() }, verify: { await model.submitCloudCode() })
                case .cloudWorkspaces: CloudWorkspacesScreen(model: model)
                case .cloudPassword: PasswordScreen(model: model, askWorkspace: true)
                case .signIn: SignInScreen(model: model)
                case .code:
                    CodeScreen(model: model, resend: { await model.resendCode() }, verify: { await model.submitCode() })
                case .password: PasswordScreen(model: model, askWorkspace: false)
                case .totp: TotpScreen(model: model)
                case .confirmAccount: ConfirmAccountScreen(model: model)
                case .join: JoinScreen(model: model)
                case .resetRequest: ResetRequestScreen(model: model)
                case .resetLink: ResetLinkScreen(model: model)
                case .resetConfirm: ResetConfirmScreen(model: model)
                case .resetDone: ResetDoneScreen(model: model)
                }
            }
        }
        .accessibilityIdentifier("onboarding")
    }
}

// ---- building blocks ---------------------------------------------------------------

/// A centred, scrollable column (the keyboard never hides the last control).
private struct OnboardingPage<Content: View>: View {
    let id: String
    @ViewBuilder var content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                content()
            }
            .frame(maxWidth: 440, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.vertical, 32)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(LiaisonColor.screenBackground.ignoresSafeArea())
        .accessibilityIdentifier(id)
    }
}

/// The app's icon over the screen's centred title (d35 #22): the first thing App Review
/// sees. The icon is the AppIcon artwork itself (`BrandIcon` holds a copy of its 1024 px
/// source), on the system's continuous icon corners; VoiceOver reads it as the app's name.
private struct BrandHeader: View {
    let title: LocalizedStringKey
    @ScaledMetric(relativeTo: .title) private var side: CGFloat = 64

    var body: some View {
        VStack(spacing: 16) {
            Image("BrandIcon")
                .resizable()
                .interpolation(.high)
                .frame(width: side, height: side)
                .clipShape(RoundedRectangle(cornerRadius: side * 0.225, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: side * 0.225, style: .continuous)
                        .strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5)
                }
                .accessibilityLabel(Text("native.home.title"))
                .accessibilityIdentifier("onboarding-brand-mark")
            Text(title)
                .font(.title.weight(.semibold))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        }
        .frame(maxWidth: .infinity, alignment: .center)
        .padding(.bottom, 8)
    }
}

/// A text field on a quiet well.
private struct FieldWell: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.body)
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
    }
}

private extension View {
    func fieldWell() -> some View { modifier(FieldWell()) }
}

/// A notice under a field: what went wrong and what to do; calm, never an alarm colour.
private struct NoticeLine: View {
    let notice: OnboardingNotice?
    var retryAfter: Int? = nil

    var body: some View {
        if let notice {
            label(notice)
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("onboarding-notice")
        }
    }

    /// "Too many attempts. Try again in about 59 minutes." when the server named the wait.
    @ViewBuilder private func label(_ notice: OnboardingNotice) -> some View {
        if notice == .tooManyAttempts, let retryAfter {
            Label(SharedText.format("kernel.auth.tooManyAttempts", RetryDelayText.text(seconds: retryAfter)), systemImage: "exclamationmark.circle")
        } else {
            Label(LocalizedStringKey(notice.rawValue), systemImage: "exclamationmark.circle")
        }
    }
}


/// A secondary text action (one tap to the other way of signing in): footnote, secondary
/// colour, so the primary leads; still a 44 pt target.
private struct LinkAction: View {
    let title: LocalizedStringKey
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(.borderless)
        .frame(maxWidth: .infinity)
        .frame(minHeight: 44)
        .accessibilityIdentifier(id)
    }
}

private struct BusyPrimary: View {
    let title: LocalizedStringKey
    let id: String
    let busy: Bool
    let action: () async -> Void

    var body: some View {
        PrimaryButton(title: title, id: id, fullWidth: true) { Task { await action() } }
            .disabled(busy)
            .overlay(alignment: .trailing) {
                if busy { ProgressView().padding(.trailing, 16) }
            }
    }
}

private struct EmailField: View {
    @Binding var email: String
    var submit: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("kernel.auth.email").font(.subheadline.weight(.semibold))
            TextField(text: $email, prompt: Text(verbatim: String(localized: "kernel.auth.emailPlaceholder"))) {
                Text("kernel.auth.email")
            }
                .textContentType(.username)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.continue)
                .onSubmit(submit)
                .fieldWell()
                .accessibilityIdentifier("onboarding-email")
        }
    }
}

// ---- Liaison Cloud -----------------------------------------------------------------

/// The default first screen: the work email, then one code.
struct CloudEmailScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-cloud") {
            BrandHeader(title: "native.onboarding.cloudPrompt")
            Text("native.onboarding.cloudEmailHelper")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .fixedSize(horizontal: false, vertical: true)
            EmailField(email: $model.email) { Task { await model.submitCloudEmail() } }
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "kernel.auth.continueWithEmail", id: "onboarding-continue", busy: model.busy) {
                await model.submitCloudEmail()
            }
            LinkAction(title: "kernel.auth.signInWithPassword", id: "onboarding-use-password") { model.showPassword() }
            Divider()
            LinkAction(title: "native.onboarding.cloudSelfHosted", id: "onboarding-self-hosted") { model.useSelfHosted() }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Several workspaces for one email: pick one, no second code.
struct CloudWorkspacesScreen: View {
    let model: OnboardingModel

    var body: some View {
        List {
            Section {
                ForEach(model.workspaces) { workspace in
                    Button {
                        Task { await model.pick(workspace) }
                    } label: {
                        ListRow(id: "workspace-\(workspace.slug)", title: workspace.name, subtitle: workspace.host) {
                            Avatar(name: workspace.name, baseSize: 36)
                        }
                    }
                    .buttonStyle(.plain)
                    .disabled(model.busy)
                }
            } header: {
                Text("native.onboarding.cloudPickMessage")
            } footer: {
                NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            }
        }
        .navigationTitle("native.onboarding.cloudPickTitle")
        .accessibilityIdentifier("onboarding-workspaces")
    }
}

// ---- self-hosted -------------------------------------------------------------------

/// "Use a self-hosted server": the Capacitor app's address screen and copy.
struct ServerAddressScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-address") {
            BrandHeader(title: "native.onboarding.addressPrompt")
            TextField(text: $model.addressInput, prompt: Text(verbatim: String(localized: "native.onboarding.addressPlaceholder"))) {
                Text("native.onboarding.addressPrompt")
            }
                .textContentType(.URL)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { Task { await model.submitAddress() } }
                .fieldWell()
                .accessibilityIdentifier("onboarding-address-input")
            Text("native.onboarding.addressHelper")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if model.offeredAddress != nil {
                Text("native.onboarding.deepLinkConfirm").font(.callout).accessibilityIdentifier("onboarding-offered")
            }
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "native.onboarding.connectAction", id: "onboarding-connect", busy: model.busy) {
                await model.submitAddress()
            }
            LinkAction(title: "native.onboarding.useCloud", id: "onboarding-use-cloud") { model.useCloud() }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// A server's sign-in: email code first, password one tap away.
struct SignInScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-sign-in") {
            Text("kernel.signInToYourWorkspace")
                .font(.title2.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            if let host = model.server?.label {
                Label {
                    BreakableText(host)
                } icon: {
                    Image(systemName: "server.rack")
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("onboarding-server-host")
            }
            EmailField(email: $model.email) { Task { await model.submitEmail() } }
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "kernel.auth.continueWithEmail", id: "onboarding-send-code", busy: model.busy) {
                await model.submitEmail()
            }
            LinkAction(title: "kernel.auth.signInWithPassword", id: "onboarding-use-password") { model.showPassword() }
            Divider()
            LinkAction(title: "native.onboarding.changeServer", id: "onboarding-change-server") { model.reset(for: nil) }
        }
        .navigationTitle("kernel.auth.signIn")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The emailed 6-digit code (server or Cloud).
struct CodeScreen: View {
    @Bindable var model: OnboardingModel
    let resend: () async -> Void
    let verify: () async -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        OnboardingPage(id: "onboarding-code") {
            Text("kernel.auth.signInCode").font(.title2.weight(.semibold))
            Text(verbatim: String(format: String(localized: "kernel.auth.codeSent"), BreakableText.breakable(model.email)))
                .accessibilityLabel(Text(verbatim: String(format: String(localized: "kernel.auth.codeSent"), model.email)))
                .font(.body)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            TextField("native.onboarding.codePlaceholder", text: $model.code)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .font(.title2.monospacedDigit())
                .fieldWell()
                .onChange(of: model.code) { _, value in
                    if value.filter(\.isNumber).count == 6 && !model.busy { Task { await verify() } }
                }
                .accessibilityIdentifier("onboarding-code-input")
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "kernel.auth.verifyCode", id: "onboarding-verify-code", busy: model.busy) { await verify() }
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let wait = max(0, Int((model.resendAvailableAt ?? .distantPast).timeIntervalSince(context.date).rounded(.up)))
                if wait > 0 {
                    Text(String(format: String(localized: "kernel.auth.resendCodeIn"), "\(wait)"))
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .accessibilityIdentifier("onboarding-resend-wait")
                } else {
                    LinkAction(title: "kernel.auth.resendCode", id: "onboarding-resend") { Task { await resend() } }
                }
            }
            LinkAction(title: "kernel.auth.useDifferentEmail", id: "onboarding-different-email") { dismiss() }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Password sign-in; on Cloud it also names the workspace.
struct PasswordScreen: View {
    @Bindable var model: OnboardingModel
    let askWorkspace: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        OnboardingPage(id: "onboarding-password") {
            Text("kernel.auth.signInWithPassword")
                .font(.title2.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            if askWorkspace {
                VStack(alignment: .leading, spacing: 6) {
                    Text("native.onboarding.cloudWorkspaceLabel").font(.subheadline.weight(.semibold))
                    HStack(spacing: 0) {
                        TextField("native.onboarding.cloudPlaceholder", text: $model.workspaceInput)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("onboarding-workspace")
                        Text(verbatim: OnboardingModel.cloudSuffix).foregroundStyle(.secondary)
                    }
                    .fieldWell()
                }
            } else if let host = model.server?.label {
                Label { BreakableText(host) } icon: { Image(systemName: "server.rack") }
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            EmailField(email: $model.email)
            VStack(alignment: .leading, spacing: 6) {
                Text("kernel.auth.password").font(.subheadline.weight(.semibold))
                SecureField("kernel.auth.password", text: $model.password)
                    .textContentType(.password)
                    .submitLabel(.go)
                    .onSubmit { Task { await model.submitPassword() } }
                    .fieldWell()
                    .accessibilityIdentifier("onboarding-password-input")
            }
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "kernel.auth.signIn", id: "onboarding-sign-in-password", busy: model.busy) {
                await model.submitPassword()
            }
            LinkAction(title: "kernel.auth.signInWithEmailCode", id: "onboarding-use-code") { dismiss() }
            if !askWorkspace {
                LinkAction(title: "kernel.auth.forgotPassword", id: "onboarding-forgot-password") { model.forgotPassword() }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// A refusal the core names (join, password reset), calm like the other notices.
private struct ProblemLine: View {
    let key: String?

    var body: some View {
        if let key {
            Label(CNT.text(key), systemImage: "exclamationmark.circle")
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("onboarding-problem")
        }
    }
}

private struct LabelledField: View {
    let label: LocalizedStringKey
    @Binding var text: String
    let id: String
    var secure = false
    var content: UITextContentType?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.subheadline.weight(.semibold))
            Group {
                if secure { SecureField(label, text: $text) } else { TextField(label, text: $text) }
            }
            .textContentType(content)
            .textInputAutocapitalization(secure ? .never : .words)
            .autocorrectionDisabled(secure)
            .fieldWell()
            .accessibilityIdentifier(id)
        }
    }
}

/// An invitation (S13a, web Register with a token): the new member's name, then the account.
struct JoinScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-join") {
            Text("kernel.createYourAccount").font(.title2.weight(.semibold))
            if let host = model.server?.label {
                Label { BreakableText(host) } icon: { Image(systemName: "server.rack") }
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            switch model.inviteValid {
            case false?:
                Text("kernel.thisInvitationLinkIsInvalidOr").accessibilityIdentifier("onboarding-join-invalid")
            case nil:
                ProgressView()
            case true?:
                LabelledField(label: "kernel.yourName", text: $model.joinName, id: "onboarding-join-name", content: .name)
                ProblemLine(key: model.problem)
                NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
                BusyPrimary(title: "kernel.auth.createAccount", id: "onboarding-join-submit", busy: model.busy) { await model.submitJoin() }
                    .disabled(model.joinName.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Forgot password (web ResetPassword): the email a reset link goes to.
struct ResetRequestScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-reset-request") {
            Text("kernel.resetPassword").font(.title2.weight(.semibold))
            EmailField(email: $model.email) { Task { await model.submitResetRequest() } }
            ProblemLine(key: model.problem)
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "kernel.auth.sendResetLink", id: "onboarding-reset-send", busy: model.busy) { await model.submitResetRequest() }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The reset link was sent: pasted here from the email (opening it on the web works too).
struct ResetLinkScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-reset-link") {
            Text("kernel.resetPassword").font(.title2.weight(.semibold))
            Text("kernel.auth.resetSent").fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 6) {
                Text("native.passwordReset.linkLabel").font(.subheadline.weight(.semibold))
                TextField("native.passwordReset.linkLabel", text: $model.resetLinkInput)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .onSubmit { model.submitResetLink() }
                    .fieldWell()
                    .accessibilityIdentifier("onboarding-reset-link-input")
            }
            ProblemLine(key: model.problem)
            PrimaryButton(title: "kernel.common.continue", id: "onboarding-reset-link-continue", fullWidth: true) { model.submitResetLink() }
                .disabled(model.resetLinkInput.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// A new password, typed twice (web ResetPasswordConfirm).
struct ResetConfirmScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-reset-confirm") {
            Text("kernel.setNewPassword").font(.title2.weight(.semibold))
            LabelledField(label: "kernel.auth.newPassword", text: $model.newPassword, id: "onboarding-reset-password", secure: true, content: .newPassword)
            LabelledField(label: "kernel.auth.confirmPassword", text: $model.newPasswordAgain, id: "onboarding-reset-password-again", secure: true, content: .newPassword)
            ProblemLine(key: model.problem)
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "kernel.resetPassword", id: "onboarding-reset-save", busy: model.busy) { await model.submitNewPassword() }
                .disabled(model.newPassword.isEmpty || model.newPasswordAgain.isEmpty)
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The password was reset (web passwordResetDone): back to the password screen.
struct ResetDoneScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-reset-done") {
            Text("kernel.resetPassword").font(.title2.weight(.semibold))
            Text("kernel.passwordResetDone").fixedSize(horizontal: false, vertical: true)
            PrimaryButton(title: "kernel.auth.signIn", id: "onboarding-reset-sign-in", fullWidth: true) { model.signInAfterReset() }
        }
        .navigationBarBackButtonHidden()
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The second factor.
struct TotpScreen: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage(id: "onboarding-totp") {
            Text("kernel.twoFactorAuthentication").font(.title2.weight(.semibold))
            Text(model.useRecoveryCode ? "kernel.auth.enterRecoveryCode" : "kernel.auth.enterAuthenticatorCode")
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            TextField(model.useRecoveryCode ? "kernel.recoveryCode" : "native.onboarding.codePlaceholder", text: $model.totpCode)
                .textContentType(.oneTimeCode)
                .keyboardType(model.useRecoveryCode ? .asciiCapable : .numberPad)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.title2.monospacedDigit())
                .fieldWell()
                .accessibilityIdentifier("onboarding-totp-input")
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "kernel.auth.verify", id: "onboarding-verify-totp", busy: model.busy) { await model.submitTotp() }
            LinkAction(
                title: model.useRecoveryCode ? "kernel.auth.useAuthenticatorCode" : "kernel.auth.useRecoveryCode",
                id: "onboarding-totp-switch"
            ) {
                model.toggleRecoveryCode()
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// A handoff link: which workspace and account, before any session is stored.
struct ConfirmAccountScreen: View {
    let model: OnboardingModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        OnboardingPage(id: "onboarding-confirm-account") {
            Text(String(format: String(localized: "native.onboarding.confirmAccountTitle"), model.confirmation?.workspaceName ?? ""))
                .font(.title2.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            Text(String(format: String(localized: "native.onboarding.confirmAccountMessage"), model.confirmation?.accountEmail ?? ""))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            NoticeLine(notice: model.notice, retryAfter: model.retryAfterSeconds)
            BusyPrimary(title: "kernel.common.continue", id: "onboarding-confirm-continue", busy: model.busy) {
                await model.confirmAccount()
            }
            LinkAction(title: "kernel.common.cancel", id: "onboarding-confirm-cancel") { dismiss() }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}
