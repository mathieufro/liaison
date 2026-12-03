// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation

/// The stand-in server's deletion (UI tests): code `123456` (the demo code it answers), or the
/// password `correct horse` (its profile offers the password);
/// with `-LiaisonStubSoleMember` the account delete is refused as the sole member's and
/// the workspace deletion succeeds.
extension StubServerClient: AccountDeleting {
    private var soleMember: Bool { ProcessInfo.processInfo.arguments.contains("-LiaisonStubSoleMember") }

    func requestDeletionCode() async throws(CoreFailure) -> String? {
        if offline { throw .offline }
        try? await Task.sleep(for: .milliseconds(150))
        return "123456"
    }

    func deleteAccount(code: String) async throws(CoreFailure) -> AccountDeleteAnswer {
        if offline { throw .offline }
        guard code == "123456" else { throw .rejected(status: 422, code: nil) }
        // The stand-in says its timing as a server does: a Cloud host closes, any other deletes now.
        if soleMember { return .soleMember(address.isLiaisonCloud ? .deferred(days: 30) : .immediate) }
        hasSession = false
        return .deleted(.accountDeleted)
    }

    func deleteAccount(password: String) async throws(CoreFailure) -> AccountDeleteAnswer {
        guard password == "correct horse" else { throw .rejected(status: 422, code: nil) }
        return try await deleteAccount(code: "123456")
    }

    func deleteWorkspaceAndAccount(password: String) async throws(CoreFailure) -> DeletionOutcome {
        guard password == "correct horse" else { throw .rejected(status: 422, code: nil) }
        return try await deleteWorkspaceAndAccount(code: "123456")
    }

    func deleteWorkspaceAndAccount(code: String) async throws(CoreFailure) -> DeletionOutcome {
        if offline { throw .offline }
        guard code == "123456" else { throw .rejected(status: 422, code: nil) }
        hasSession = false
        return address.isLiaisonCloud
            ? .workspaceClosed(deleteAfter: ISO8601DateFormatter().string(from: Date().addingTimeInterval(30 * 86_400)))
            : .workspaceDeleting
    }
}
#endif
