// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Joining from an invitation, a password reset and the two-step gate, before any session (the
/// core's SignIn.inviteIsValid/join/requestPasswordReset/confirmPasswordReset and
/// TokenScopes.secondFactorRequired). A refusal is the catalog key the core names.
@MainActor
protocol AccountRecovering: AnyObject {
    func inviteIsValid(token: String) async throws(CoreFailure) -> Bool
    /// The account is made (passwordless) and its session stored; nil, or why not.
    func join(token: String, name: String) async throws(CoreFailure) -> String?
    /// The reset link went out (or the address is unknown: the same answer); nil, or why not.
    func requestPasswordReset(email: String) async throws(CoreFailure) -> String?
    /// The new password is set; nil, or why not.
    func confirmPasswordReset(token: String, password: String, confirm: String) async throws(CoreFailure) -> String?
    /// The stored session must set up two-step verification before anything else.
    func secondFactorRequired() async -> Bool
    /// A fresh two-step setup on this session (the gate's).
    func gateTwoFactorFlow() -> TwoFactorFlow
}

extension ServerStore {
    /// A pasted or tapped invitation link (`<server>/register?token=<token>`): its server and token.
    func invite(_ input: String) -> (address: ServerAddress, token: String)? {
        guard let link = InviteLink.companion.parse(input: input, allowEmulatorHost: false),
              let address = parse(link.server.origin) else { return nil }
        return (address, link.token)
    }
}

extension LiveServerClient: AccountRecovering {
    private func signIn<T>(_ call: () async throws -> T) async throws(CoreFailure) -> T {
        do { return try await call() } catch { throw CoreFailure.from(error) }
    }

    func inviteIsValid(token: String) async throws(CoreFailure) -> Bool {
        let valid = try await signIn { try await connection.signIn.inviteIsValid(token: token, traceId: TraceId.shared.next()) }
        return valid == true
    }

    func join(token: String, name: String) async throws(CoreFailure) -> String? {
        let outcome = try await signIn { try await connection.signIn.join(token: token, name: name, traceId: TraceId.shared.next()) }
        return switch onEnum(of: outcome) {
        case .joined: nil
        case .refused(let r): r.problem.key
        }
    }

    func requestPasswordReset(email: String) async throws(CoreFailure) -> String? {
        let r = try await signIn { try await connection.signIn.requestPasswordReset(email: email, orgSlug: nil, traceId: TraceId.shared.next()) }
        return r == .sent ? nil : r.key
    }

    func confirmPasswordReset(token: String, password: String, confirm: String) async throws(CoreFailure) -> String? {
        let outcome = try await signIn {
            try await connection.signIn.confirmPasswordReset(token: token, password: password, confirm: confirm, traceId: TraceId.shared.next())
        }
        return switch onEnum(of: outcome) {
        case .done: nil
        case .refused(let r): r.problem.key
        }
    }

    func secondFactorRequired() async -> Bool {
        (try? await connection.auth.secondFactorRequired()) == true
    }

    func gateTwoFactorFlow() -> TwoFactorFlow { twoFactorFlow() }
}
