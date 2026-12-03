// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// S15 on the core: `SignIn.requestDeletionCode` / `deleteAccount` /
/// `deleteWorkspaceAndAccount`, and their `…WithPassword` forms. The core forgets this
/// server's session after a delete.
extension LiveServerClient: AccountDeleting {
    func requestDeletionCode() async throws(CoreFailure) -> String? {
        do {
            return try await connection.signIn.requestDeletionCode(traceId: TraceId.shared.next()).demoCode
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func deleteAccount(code: String) async throws(CoreFailure) -> AccountDeleteAnswer {
        try await accountDelete { try await self.connection.signIn.deleteAccount(stepUpCode: code, traceId: TraceId.shared.next()) }
    }

    func deleteAccount(password: String) async throws(CoreFailure) -> AccountDeleteAnswer {
        try await accountDelete {
            try await self.connection.signIn.deleteAccountWithPassword(password: password, traceId: TraceId.shared.next())
        }
    }

    func deleteWorkspaceAndAccount(password: String) async throws(CoreFailure) -> DeletionOutcome {
        do {
            return Self.outcome(
                try await connection.signIn.deleteWorkspaceAndAccountWithPassword(password: password, traceId: TraceId.shared.next()))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    private func accountDelete(_ call: () async throws -> AccountDeletion) async throws(CoreFailure) -> AccountDeleteAnswer {
        do {
            return .deleted(Self.outcome(try await call()))
        } catch {
            // The sole member: the server says when its workspace deletion takes effect.
            if let http = (error as NSError).userInfo["KotlinException"] as? ApiError.Http,
               http.status == 409, http.code == "SOLE_MEMBER" {
                return .soleMember(Self.timing(http.workspaceDeletion))
            }
            throw CoreFailure.from(error)
        }
    }

    private static func timing(_ timing: WorkspaceDeletionTiming?) -> WorkspaceTiming? {
        guard let timing else { return nil }
        return switch onEnum(of: timing) {
        case .deferred(let d): .deferred(days: Int(d.afterDays))
        case .immediate: .immediate
        }
    }

    func deleteWorkspaceAndAccount(code: String) async throws(CoreFailure) -> DeletionOutcome {
        do {
            return Self.outcome(
                try await connection.signIn.deleteWorkspaceAndAccount(stepUpCode: code, traceId: TraceId.shared.next()))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    private static func outcome(_ deletion: AccountDeletion) -> DeletionOutcome {
        switch onEnum(of: deletion) {
        case .accountDeleted: .accountDeleted
        case .workspaceClosed(let closed): .workspaceClosed(deleteAfter: closed.deleteAfter)
        case .workspaceDeleting: .workspaceDeleting
        }
    }
}
