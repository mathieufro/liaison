// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
import SwiftUI

/// What an in-app deletion did (the core's `AccountDeletion`, S15). The local session is
/// already gone when one is answered.
enum DeletionOutcome: Equatable, Sendable {
    /// The account is deleted; the workspace stays with its other members.
    case accountDeleted
    /// Liaison Cloud: the workspace is closed now and deleted at `deleteAfter` (the
    /// server's ISO 8601 text, shown as a date when it parses, as itself otherwise).
    case workspaceClosed(deleteAfter: String)
    /// Self-hosted: the workspace's deletion started now.
    case workspaceDeleting
}

/// When deleting a workspace takes effect on a server, as the server says it (the
/// SOLE_MEMBER refusal's `workspaceDeletion`), never guessed from the host name.
enum WorkspaceTiming: Equatable, Sendable {
    /// Closed now, deleted with its data `days` later.
    case deferred(days: Int)
    /// Deleted at once.
    case immediate
}

/// What "Delete my account" answered: done, or the sole member's way to the workspace deletion.
enum AccountDeleteAnswer: Equatable, Sendable {
    case deleted(DeletionOutcome)
    /// 409 SOLE_MEMBER: delete the workspace with the account instead, with this timing
    /// (nil from a server that does not say it).
    case soleMember(WorkspaceTiming?)
}

/// The deletion calls of one server (S15): the emailed step-up code, then the delete; or the
/// account's password instead of the code, when the profile allows it.
@MainActor
protocol AccountDeleting: AnyObject {
    /// Emails the code (purpose `account_delete`). Answers the demo code a demo server shows.
    func requestDeletionCode() async throws(CoreFailure) -> String?
    func deleteAccount(code: String) async throws(CoreFailure) -> AccountDeleteAnswer
    func deleteWorkspaceAndAccount(code: String) async throws(CoreFailure) -> DeletionOutcome
    func deleteAccount(password: String) async throws(CoreFailure) -> AccountDeleteAnswer
    func deleteWorkspaceAndAccount(password: String) async throws(CoreFailure) -> DeletionOutcome
}

/// The notice shown over sign-in once the account is gone.
struct DeletionNotice: Identifiable, Equatable {
    let id = UUID()
    let host: String
    let outcome: DeletionOutcome
}

/// You > Security > Delete my account (S15, App Store 5.1.1(v)): explain, email a code,
/// enter it, confirm once, delete. The sole member is moved to "delete this workspace and
/// my account" with the same code (the server refuses before it spends the code).
@MainActor
@Observable
final class AccountDeletionModel {
    enum Mode: Equatable { case account, workspace }

    enum Step: Equatable {
        /// What is deleted and when; "Email me a code".
        case intro
        /// The code was sent: enter it.
        case code
        /// The person chose to confirm with the account's password instead of a code.
        case password
        /// The last admin with other members: the way out, nothing else to do here.
        case lastAdmin
    }

    let host: String
    /// The account's address, or "" when no profile is loaded (the screen then says
    /// "your email address").
    let email: String

    private(set) var mode: Mode = .account
    /// The workspace deletion's timing on this server, from its SOLE_MEMBER refusal.
    private(set) var workspaceTiming: WorkspaceTiming?
    private(set) var step: Step = .intro
    private(set) var working = false
    /// The sentence under the field (a localization key), or nil.
    private(set) var errorKey: String?
    private(set) var demoCode: String?
    var code = ""
    var password = ""
    /// The profile says this account may confirm with its password: offered beside the code.
    private(set) var passwordOffered: Bool

    private let deleter: AccountDeleting
    private let isOffline: () -> Bool
    private let onDeleted: (DeletionOutcome) -> Void
    private let onUnconfirmed: () -> Void

    /// `onUnconfirmed`: the delete went out but no answer came back; the app checks
    /// whether the session still exists (a deleted account then reads as deleted).
    init(
        host: String, email: String, deleter: AccountDeleting,
        isOffline: @escaping () -> Bool, onDeleted: @escaping (DeletionOutcome) -> Void,
        onUnconfirmed: @escaping () -> Void = {}, passwordOffered: Bool = false
    ) {
        self.host = host
        self.email = email
        self.passwordOffered = passwordOffered
        self.deleter = deleter
        self.isOffline = isOffline
        self.onDeleted = onDeleted
        self.onUnconfirmed = onUnconfirmed
    }

    /// A six-digit code is typed (or a password, on the password step).
    var canDelete: Bool {
        !working && (step == .password ? !password.isEmpty : code.filter(\.isNumber).count == 6)
    }

    /// The password instead of a code (only when `passwordOffered`).
    func usePassword() {
        guard passwordOffered, !working else { return }
        errorKey = nil
        step = .password
    }

    /// Back to the emailed code from the password step.
    func useCode() {
        guard !working else { return }
        password = ""
        errorKey = nil
        step = .intro
    }

    func sendCode() async {
        guard !working else { return }
        guard !isOffline() else { errorKey = "native.account.offline"; return }
        working = true
        defer { working = false }
        do {
            demoCode = try await deleter.requestDeletionCode()
            errorKey = nil
            step = .code
        } catch {
            errorKey = Self.sendErrorKey(error)
        }
    }

    /// The delete, after the person confirmed it once.
    func delete() async {
        guard canDelete else { return }
        guard !isOffline() else { errorKey = "native.account.offline"; return }
        working = true
        defer { working = false }
        let entered = code.filter(\.isNumber)
        let byPassword = step == .password
        do {
            let answer: AccountDeleteAnswer = switch (mode, byPassword) {
            case (.account, false): try await deleter.deleteAccount(code: entered)
            case (.account, true): try await deleter.deleteAccount(password: password)
            case (.workspace, false): .deleted(try await deleter.deleteWorkspaceAndAccount(code: entered))
            case (.workspace, true): .deleted(try await deleter.deleteWorkspaceAndAccount(password: password))
            }
            switch answer {
            case .deleted(let outcome):
                errorKey = nil
                onDeleted(outcome)
            case .soleMember(let timing):
                // Same code: the refusal came before the server checked it.
                mode = .workspace
                workspaceTiming = timing
                errorKey = nil
            }
        } catch {
            if case .offline = error {
                // The delete may have reached the server and only its answer got lost.
                errorKey = "native.account.checkDeleted"
                onUnconfirmed()
            } else {
                apply(byPassword ? Self.passwordRefusal(error) : Self.refusal(error))
            }
        }
    }

    private func apply(_ refusal: Refusal) {
        switch refusal {
        case .soleMember:
            mode = .workspace
            errorKey = nil
        case .lastAdmin:
            step = .lastAdmin
            errorKey = nil
        case .codeOnly:
            passwordOffered = false
            password = ""
            step = .intro
            errorKey = "kernel.deleteAccount.codeOnly"
        case .notSoleMember:
            mode = .account
            errorKey = "kernel.deleteAccount.failed"
        case .message(let key):
            errorKey = key
        }
    }

    enum Refusal: Equatable {
        case soleMember, lastAdmin, notSoleMember
        /// The server refuses this account's password (the profile changed): back to the code.
        case codeOnly
        case message(String)
    }

    /// How a refused delete reads (server codes from account-delete.ts).
    static func refusal(_ failure: CoreFailure) -> Refusal {
        switch failure {
        case .rejected(409, "SOLE_MEMBER"): .soleMember
        case .rejected(409, "LAST_ADMIN"): .lastAdmin
        case .rejected(409, "NOT_SOLE_MEMBER"): .notSoleMember
        case .rejected(409, "OPERATOR_ORG"): .message("native.account.operatorOrg")
        case .rejected(409, "WORKSPACE_BUSY"): .message("native.account.busy")
        case .rejected(_, "WORKSPACE_CLOSE_UNAVAILABLE"): .message("native.account.closeUnavailable")
        case .rejected(422, "STEP_UP_CODE_VOIDED"): .message("kernel.deleteAccount.tooManyWrong")
        case .rejected(422, _), .rejected(400, _): .message("kernel.deleteAccount.wrongCode")
        case .rateLimited(_, "STEP_UP_CODES_EXHAUSTED"): .message("native.account.tooManyWrongToday")
        case .rateLimited: .message("kernel.deleteAccount.tooManyAttempts")
        case .offline: .message("native.account.offline")
        default: .message("kernel.deleteAccount.failed")
        }
    }

    /// A refused password: wrong (422/400) or locked by the sign-in's limits (429); the
    /// rest as for a code.
    static func passwordRefusal(_ failure: CoreFailure) -> Refusal {
        switch failure {
        case .rejected(409, _): refusal(failure)
        case .rejected(400, _): .codeOnly
        case .rejected(422, _): .message("kernel.deleteAccount.wrongPassword")
        case .rateLimited: .message("kernel.deleteAccount.passwordLocked")
        default: refusal(failure)
        }
    }

    static func sendErrorKey(_ failure: CoreFailure) -> String {
        switch failure {
        case .offline: "native.account.offline"
        case .rateLimited(_, "STEP_UP_CODES_EXHAUSTED"): "native.account.tooManyWrongToday"
        case .rateLimited: "kernel.deleteAccount.tooManyAttempts"
        default: "kernel.deleteAccount.sendFailed"
        }
    }
}

extension AccountDeletionModel {
    /// What deleting the workspace means on this server, in the person's language. A
    /// server that does not say gets the "at once" sentence: never a promised delay.
    var timingText: String {
        switch workspaceTiming {
        case .deferred(let days):
            String.localizedStringWithFormat(NSLocalizedString("native.account.workspaceWhenDeferred", comment: ""), days)
        case .immediate, nil:
            String(localized: "native.account.workspaceWhenSelfHosted")
        }
    }

    /// "We sent a code to …", or "your email address" when the profile is not loaded.
    var codeSentText: String {
        email.isEmpty
            ? String(localized: "kernel.deleteAccount.codeSent")
            : String(format: String(localized: "native.account.codeSentTo"), email)
    }
}

extension DeletionOutcome {
    /// The done screen's title: a closed workspace is not a deleted account yet.
    var titleKey: LocalizedStringKey {
        if case .workspaceClosed = self { "native.account.doneClosedTitle" } else { "native.account.doneTitle" }
    }

    /// The server's `deleteAfter` as a long date, or the text itself when it does not parse.
    static func formatDeleteAfter(_ text: String) -> String {
        guard let date = ISO8601.parse(text) else { return text }
        return date.formatted(date: .long, time: .omitted)
    }
}
