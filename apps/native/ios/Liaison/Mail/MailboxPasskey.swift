// SPDX-License-Identifier: FSL-1.1-ALv2
import AuthenticationServices
import CryptoKit
import Foundation
import UIKit

/// The mailbox passkey on iOS: a WebAuthn assertion through AuthenticationServices with the PRF
/// extension (iOS 18+; this app's minimum is newer), the web's `evaluatePrfSecret`
/// (passkey-ceremony.ts). The wrap's own credential id is the only one allowed and the wrap's own
/// salt is the PRF input, so the authenticator answers the secret it gave the web. User
/// verification is required, as on the web.
///
/// The relying party is the server's host: the passkey people registered on the web there. The
/// app may use it once that domain lists the app under `webcredentials` (the server's
/// apple-app-site-association) and the app's associated domains name it.
///
/// Answers the PRF output in base64 (the shape the core's session takes), or throws: the screen
/// says the passkey prompt was cancelled or gave nothing, and offers the password.
@MainActor
final class MailboxPasskey: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    enum Failure: Error, Equatable {
        case incompleteWrap
        case cancelled
        /// The authenticator answered without a PRF output (a key or provider without PRF).
        case noPrf
        case failed
    }

    private var continuation: CheckedContinuation<ASAuthorization, Error>?
    private var controller: ASAuthorizationController?

    /// The assertion request the ceremony runs (tests read it).
    static func request(rpId: String, credentialId: Data, salt: Data) -> ASAuthorizationPlatformPublicKeyCredentialAssertionRequest {
        var challenge = Data(count: 32)
        _ = challenge.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        let request = provider.createCredentialAssertionRequest(challenge: challenge)
        request.allowedCredentials = [ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: credentialId)]
        request.userVerificationPreference = .required
        request.prf = .inputValues(.init(saltInput1: salt))
        return request
    }

    /// The PRF output (base64) for the wrap's credential and salt.
    func prfSecret(rpId: String, credentialIdBase64: String?, saltBase64: String?) async throws -> String {
        guard let credentialIdBase64, let saltBase64,
            let credentialId = Data(base64Encoded: credentialIdBase64), let salt = Data(base64Encoded: saltBase64)
        else { throw Failure.incompleteWrap }
        let request = Self.request(rpId: rpId, credentialId: credentialId, salt: salt)
        let authorization: ASAuthorization
        do {
            authorization = try await withCheckedThrowingContinuation { continuation in
                self.continuation = continuation
                let controller = ASAuthorizationController(authorizationRequests: [request])
                controller.delegate = self
                controller.presentationContextProvider = self
                self.controller = controller
                controller.performRequests()
            }
        } catch let error as ASAuthorizationError where error.code == .canceled {
            throw Failure.cancelled
        } catch {
            throw Failure.failed
        }
        guard let assertion = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
            assertion.credentialID == credentialId
        else { throw Failure.failed }
        guard let first = assertion.prf?.first else { throw Failure.noPrf }
        return first.withUnsafeBytes { Data($0).base64EncodedString() }
    }

    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        MainActor.assumeIsolated {
            continuation?.resume(returning: authorization)
            continuation = nil
            self.controller = nil
        }
    }

    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        MainActor.assumeIsolated {
            continuation?.resume(throwing: error)
            continuation = nil
            self.controller = nil
        }
    }

    nonisolated func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
        }
    }
}
