// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// You > Security > Delete my account (charter ui:account-delete). A pushed screen, not a
/// popup: the one modal is the last trivial confirm.
struct AccountDeletionScreen: View {
    @State var model: AccountDeletionModel
    @State private var confirming = false
    @FocusState private var codeFocused: Bool
    @FocusState private var passwordFocused: Bool

    var body: some View {
        Form {
            switch model.step {
            case .lastAdmin:
                Section {
                    Label("native.account.lastAdminTitle", systemImage: "person.badge.key")
                        .font(.headline)
                    Text("native.account.lastAdminBody")
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("account-delete-last-admin")
                }
            case .intro, .code, .password:
                explanation
                if model.step == .code { codeSection }
                if model.step == .password { passwordSection }
                actions
            }
        }
        // One short title in both modes: the workspace mode's own title is the section header.
        .navigationTitle("kernel.deleteAccount.title")
        .navigationBarTitleDisplayMode(.inline)
        .disabled(model.working)
        .accessibilityIdentifier("account-delete-screen")
    }

    // ---- sections ------------------------------------------------------------------

    @ViewBuilder
    private var explanation: some View {
        if model.mode == .workspace {
            Section {
                Text("native.account.workspaceIntro").fixedSize(horizontal: false, vertical: true)
                Text(verbatim: model.timingText)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("account-delete-workspace-timing")
            } header: {
                Text("native.account.workspaceTitle")
            }
        } else {
            Section("kernel.deleteAccount.deletedHeading") {
                Text("kernel.deleteAccount.deleted").fixedSize(horizontal: false, vertical: true)
                // The last admin learns it here, before a code is sent for nothing.
                Text("native.account.adminsFirst")
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("account-delete-admins-first")
            }
            Section("kernel.deleteAccount.staysHeading") {
                Text("kernel.deleteAccount.stays").fixedSize(horizontal: false, vertical: true)
                Text("kernel.deleteAccount.otherOrgs").fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var codeSection: some View {
        Section {
            Text(verbatim: model.codeSentText)
                .font(.footnote)
                .foregroundStyle(.secondary)
            if let demo = model.demoCode {
                Text(String(format: String(localized: "kernel.deleteAccount.demoCode"), demo))
                    .font(.footnote)
                    .accessibilityIdentifier("account-delete-demo-code")
            }
            TextField("kernel.deleteAccount.codeLabel", text: $model.code)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .focused($codeFocused)
                .accessibilityIdentifier("account-delete-code")
                .onAppear { codeFocused = true }
            Button("kernel.deleteAccount.resend") { Task { await model.sendCode() } }
                .accessibilityIdentifier("account-delete-resend")
        } header: {
            Text("kernel.deleteAccount.codeLabel")
        }
    }

    private var passwordSection: some View {
        Section {
            Text("kernel.deleteAccount.passwordStep")
                .font(.footnote)
                .foregroundStyle(.secondary)
            SecureField("kernel.deleteAccount.passwordLabel", text: $model.password)
                .textContentType(.password)
                .focused($passwordFocused)
                .accessibilityIdentifier("account-delete-password")
                .onAppear { passwordFocused = true }
            Button("kernel.deleteAccount.useCode") { model.useCode() }
                .accessibilityIdentifier("account-delete-use-code")
        } header: {
            Text("kernel.deleteAccount.passwordLabel")
        }
    }

    private var actions: some View {
        Section {
            if model.step == .intro {
                Text("kernel.deleteAccount.codeStep").font(.footnote).foregroundStyle(.secondary)
                Button("kernel.deleteAccount.sendCode") { Task { await model.sendCode() } }
                    .accessibilityIdentifier("account-delete-send-code")
                // Only for an account that may confirm with its password: never a password field otherwise.
                if model.passwordOffered {
                    Button("kernel.deleteAccount.usePassword") { model.usePassword() }
                        .accessibilityIdentifier("account-delete-use-password")
                }
            } else {
                Button(confirmLabel, role: .destructive) { confirming = true }
                    .disabled(!model.canDelete)
                    .accessibilityIdentifier("account-delete-confirm")
                    // On the button, so the dialog points at it, not at the top of the form (P2W-6).
                    .confirmationDialog(finalTitle, isPresented: $confirming, titleVisibility: .visible) {
                        Button(confirmLabel, role: .destructive) { Task { await model.delete() } }
                            .accessibilityIdentifier("account-delete-final-confirm")
                        Button("kernel.deleteAccount.cancel", role: .cancel) {}
                    } message: {
                        Text(finalMessage)
                    }
            }
            if let key = model.errorKey {
                Text(LocalizedStringKey(key))
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("account-delete-error")
            }
            if model.working { ProgressView() }
        }
    }

    private var confirmLabel: LocalizedStringKey {
        model.mode == .workspace ? "native.account.workspaceConfirm" : "kernel.deleteAccount.confirm"
    }

    private var finalTitle: LocalizedStringKey {
        model.mode == .workspace ? "native.account.workspaceFinalTitle" : "native.account.finalTitle"
    }

    private var finalMessage: String {
        if model.mode == .workspace {
            model.timingText
        } else {
            String(format: String(localized: "native.account.finalBody"), model.host)
        }
    }
}

/// Shown over sign-in once the account is gone: what happened, and when the workspace goes.
struct DeletionDoneView: View {
    let notice: DeletionNotice
    let done: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Label(notice.outcome.titleKey, systemImage: "checkmark.circle")
                        .font(.title2.weight(.semibold))
                    Text(String(format: String(localized: "native.account.doneBody"), notice.host))
                    switch notice.outcome {
                    case .accountDeleted:
                        EmptyView()
                    case .workspaceClosed(let deleteAfter):
                        Text(String(format: String(localized: "native.account.doneWorkspaceClosed"), DeletionOutcome.formatDeleteAfter(deleteAfter)))
                            .accessibilityIdentifier("account-deleted-workspace-date")
                    case .workspaceDeleting:
                        Text("native.account.doneWorkspaceDeleting")
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.done", action: done).accessibilityIdentifier("account-deleted-done")
                }
            }
        }
        .accessibilityIdentifier("account-deleted")
    }
}
