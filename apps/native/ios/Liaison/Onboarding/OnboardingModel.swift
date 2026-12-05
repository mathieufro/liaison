// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import Observation

/// The first screen: Liaison Cloud (email first) or a self-hosted server address.
enum OnboardingRoot: Hashable, Sendable {
    case cloud
    case address
}

/// The screens pushed during sign-in.
enum OnboardingStep: Hashable, Sendable, CaseIterable {
    /// Cloud: the code Control emailed.
    case cloudCode
    /// Cloud: the email belongs to several workspaces.
    case cloudWorkspaces
    /// Cloud: a password in a named workspace.
    case cloudPassword
    /// Self-hosted: the email of the account on `server`.
    case signIn
    /// The server's emailed code.
    case code
    case password
    case totp
    /// A handoff answer: the workspace and account, then Continue.
    case confirmAccount
    /// An invitation (S13a): the new member's name, then the account.
    case join
    /// Forgot password: the email a reset link goes to.
    case resetRequest
    /// The reset link was sent: pasted here from the email.
    case resetLink
    /// A new password, typed twice.
    case resetConfirm
    /// The password was reset: sign in with it.
    case resetDone
}

/// What a screen says went wrong, as a catalog key (always a next step in the copy).
enum OnboardingNotice: String, Equatable, Sendable {
    case addressInvalid = "native.onboarding.addressInvalid"
    case addressUnreachable = "native.onboarding.addressUnreachable"
    case workspaceInvalid = "native.onboarding.cloudInvalid"
    case workspaceNotFound = "native.onboarding.cloudNotFound"
    case emailInvalid = "native.onboarding.emailInvalid"
    case didNotWork = "kernel.auth.didNotWork"
    case tooManyAttempts = "native.onboarding.tooManyAttempts"
    case signInExpired = "native.onboarding.signInExpired"
    case totpCodesExhausted = "native.onboarding.totpCodesExhausted"
    case offline = "kernel.cannotReachTheServer"
    case cloudUnavailable = "native.onboarding.cloudUnavailable"
    case codeExpired = "native.onboarding.codeExpired"
    case checkNotFinished = "native.onboarding.checkNotFinished"
    case somethingWentWrong = "kernel.auth.somethingWentWrong"
}

/// Onboarding and sign-in (S12): Cloud email first by default, a self-hosted server one
/// tap away, email code with the password one tap away, the TOTP step, and the handoff
/// confirm. A server is saved only once it answered as a Liaison (as the Capacitor app).
@Observable
@MainActor
final class OnboardingModel {
    static let cloudDomain = "liaison.sh"
    static let cloudSuffix = "." + cloudDomain

    private let servers: ServerStore
    private let cloud: CloudSignIn

    var root: OnboardingRoot = .cloud
    var path: [OnboardingStep] = []
    var busy = false
    var notice: OnboardingNotice? {
        didSet { if notice != .tooManyAttempts { retryAfterSeconds = nil } }
    }
    /// The wait the server named with a 429 (its Retry-After), shown with `.tooManyAttempts`.
    var retryAfterSeconds: Int?
    /// Onboarding opened from a signed-in app (a link, a sign-out with another server left).
    var canCancel = false

    // Inputs
    var email = ""
    var code = ""
    var password = ""
    var totpCode = ""
    var useRecoveryCode = false
    var addressInput = ""
    var workspaceInput = ""
    /// An address a link offered: prefilled with the confirm line, never applied by itself.
    private(set) var offeredAddress: ServerAddress?
    /// The invitation being accepted, and whether its link is still good (nil: being checked).
    private(set) var inviteToken: String?
    private(set) var inviteValid: Bool?
    var joinName = ""
    // Password reset: the pasted link, its token and the new password.
    var resetLinkInput = ""
    private(set) var resetToken: String?
    var newPassword = ""
    var newPasswordAgain = ""
    /// A refusal the core names by its catalog key (join, password reset).
    private(set) var problem: String?

    // Flow state
    /// The server being signed in to (self-hosted, or the Cloud workspace once chosen).
    private(set) var server: ServerAddress?
    private(set) var challengeId: String?
    private(set) var totpChallenge: String?
    private(set) var confirmation: (workspaceName: String, accountEmail: String)?
    private(set) var workspaces: [CloudWorkspace] = []
    private(set) var resendAvailableAt: Date?
    private var cloudRequest: CloudCodeRequest?
    private var cloudSelectToken: String?
    private var pkce: Pkce?
    /// The challenge the current code went out with (tests: the verifier that will redeem).
    var pendingChallenge: String? { pkce?.challenge }

    var onSignedIn: ((ServerAddress) -> Void)?
    /// A failure the whole app answers (426, server too old); true when it took over.
    var onGate: ((CoreFailure, ServerAddress?) -> Bool)?
    var onCancel: (() -> Void)?

    init(servers: ServerStore, cloud: CloudSignIn) {
        self.servers = servers
        self.cloud = cloud
    }

    /// Back to the first screen; for a known server, straight to its sign-in.
    func reset(for address: ServerAddress?) {
        path = []
        notice = nil
        busy = false
        code = ""
        password = ""
        totpCode = ""
        challengeId = nil
        totpChallenge = nil
        confirmation = nil
        workspaces = []
        offeredAddress = nil
        server = nil
        if let address {
            server = address
            if address.isLiaisonCloud {
                root = .cloud
                workspaceInput = Self.slug(of: address) ?? ""
            } else {
                root = .address
                addressInput = address.typed
            }
            path = [.signIn]
        } else {
            root = .cloud
        }
    }

    func useSelfHosted() {
        notice = nil
        root = .address
        path = []
    }

    func useCloud() {
        notice = nil
        root = .cloud
        path = []
    }

    func cancel() { onCancel?() }

    /// The TOTP step's switch between an authenticator code and a recovery code: a fresh
    /// field, and no notice about the code typed for the other one (P2W-10).
    func toggleRecoveryCode() {
        useRecoveryCode.toggle()
        totpCode = ""
        notice = nil
    }

    // ---- self-hosted ---------------------------------------------------------------

    /// A confirmed `liaison://connect` link: the address screen, then the server's sign-in.
    func beginSelfHosted(_ address: ServerAddress) {
        reset(for: nil)
        root = address.isLiaisonCloud ? .cloud : .address
        addressInput = address.isLiaisonCloud ? (Self.slug(of: address) ?? address.host) : address.typed
        workspaceInput = Self.slug(of: address) ?? ""
        Task { await connect(to: address) }
    }

    /// Prefills an address a link named; the user still taps Connect.
    func offer(_ address: ServerAddress) {
        offeredAddress = address
        root = address.isLiaisonCloud ? .cloud : .address
        addressInput = address.typed
        workspaceInput = Self.slug(of: address) ?? ""
    }

    func submitAddress() async {
        // An invitation link pasted here (S13a): its join screen, over that server's sign-in.
        if let invite = servers.invite(addressInput) {
            await connect(to: invite.address)
            if server == invite.address { await openJoin(invite.token) }
            return
        }
        guard let address = servers.parse(addressInput) else {
            notice = .addressInvalid
            return
        }
        await connect(to: address)
    }

    // ---- join an invitation, reset a password ----------------------------------------

    private var recovery: AccountRecovering? { server.map(servers.client(for:)) as? AccountRecovering }

    /// A tapped invitation link (S13a): that server's sign-in, then its join screen.
    func beginJoin(_ address: ServerAddress, token: String) async {
        reset(for: address)
        servers.add(address, name: nil)
        await openJoin(token)
    }

    private func openJoin(_ token: String) async {
        inviteToken = token
        inviteValid = nil
        joinName = ""
        problem = nil
        push(.join)
        inviteValid = (try? await recovery?.inviteIsValid(token: token)) ?? false
    }

    func submitJoin() async {
        guard let recovery, let token = inviteToken, let address = server else { return }
        problem = nil
        var refused: String?
        await run { [self] () throws(CoreFailure) in refused = try await recovery.join(token: token, name: joinName) }
        if let refused { problem = refused } else if notice == nil { onSignedIn?(address) }
    }

    /// "Forgot password?" on the password screen.
    func forgotPassword() {
        problem = nil
        push(.resetRequest)
    }

    func submitResetRequest() async {
        guard let recovery else { return }
        guard Self.isEmail(email) else {
            notice = .emailInvalid
            return
        }
        problem = nil
        var refused: String?
        let address = normalizedEmail
        await run { [self] () throws(CoreFailure) in refused = try await recovery.requestPasswordReset(email: address) }
        if let refused { problem = refused } else if notice == nil {
            resetLinkInput = ""
            push(.resetLink)
        }
    }

    func submitResetLink() {
        guard let token = PasswordResetLink.shared.token(link: resetLinkInput) else {
            problem = "kernel.invalidResetLink"
            return
        }
        problem = nil
        resetToken = token
        newPassword = ""
        newPasswordAgain = ""
        push(.resetConfirm)
    }

    func submitNewPassword() async {
        guard let recovery, let token = resetToken else { return }
        problem = nil
        var refused: String?
        let (pw, again) = (newPassword, newPasswordAgain)
        await run { [self] () throws(CoreFailure) in refused = try await recovery.confirmPasswordReset(token: token, password: pw, confirm: again) }
        if let refused { problem = refused; return }
        guard notice == nil else { return }
        // The reset screens leave the stack: back from here is the password screen.
        newPassword = ""
        newPasswordAgain = ""
        resetToken = nil
        path.removeAll { $0 == .resetRequest || $0 == .resetLink || $0 == .resetConfirm }
        path.append(.resetDone)
    }

    /// After a reset: the password screen again, with the email.
    func signInAfterReset() {
        path.removeAll { $0 == .resetDone }
        password = ""
        if path.last != .password { path.append(.password) }
    }

    /// The address is good only once the server behind it answers (then it is saved).
    private func connect(to address: ServerAddress) async {
        notice = nil
        busy = true
        defer { busy = false }
        do {
            try await servers.client(for: address).checkServer()
        } catch {
            if onGate?(error, address) == true { return }
            notice = error == .offline || error == .server || error == .invalidAnswer || isNotFound(error)
                ? .addressUnreachable : .somethingWentWrong
            return
        }
        servers.add(address, name: nil)
        server = address
        offeredAddress = nil
        path = [.signIn]
    }

    private func isNotFound(_ failure: CoreFailure) -> Bool {
        if case .rejected = failure { return true }
        return false
    }

    /// The server's email code (primary sign-in).
    func submitEmail() async {
        guard let client = server.map(servers.client(for:)) else { return }
        guard Self.isEmail(email) else {
            notice = .emailInvalid
            return
        }
        await run { [self] () throws(CoreFailure) in
            challengeId = try await client.requestCode(email: normalizedEmail)
            code = ""
            resendAvailableAt = Date().addingTimeInterval(60)
            push(.code)
        }
    }

    func resendCode() async {
        guard let client = server.map(servers.client(for:)) else { return }
        await run { [self] () throws(CoreFailure) in
            challengeId = try await client.requestCode(email: normalizedEmail)
            resendAvailableAt = Date().addingTimeInterval(60)
        }
    }

    func submitCode(confirm: Bool = false) async {
        guard let client = server.map(servers.client(for:)), let challengeId else { return }
        let entered = code.filter(\.isNumber)
        await run { [self] () throws(CoreFailure) in
            settle(try await client.verifyCode(challengeId: challengeId, code: entered, confirm: confirm))
        }
    }

    func showPassword() {
        notice = nil
        push(root == .cloud && server == nil ? .cloudPassword : .password)
    }

    func submitPassword() async {
        if root == .cloud && server == nil || path.last == .cloudPassword {
            guard let slug = Self.slugFromInput(workspaceInput),
                  let address = servers.parse("\(slug).\(Self.cloudDomain)") else {
                notice = .workspaceInvalid
                return
            }
            server = address
        }
        guard let address = server else { return }
        let client = servers.client(for: address)
        await run { [self] () throws(CoreFailure) in
            settle(try await client.password(email: normalizedEmail, password: password))
        }
    }

    func submitTotp() async {
        guard let client = server.map(servers.client(for:)), let token = totpChallenge else { return }
        let entered = totpCode.trimmingCharacters(in: .whitespaces)
        await run { [self] () throws(CoreFailure) in
            do throws(CoreFailure) {
                settle(try await client.verifyTotp(
                    challengeToken: token,
                    code: useRecoveryCode ? nil : entered,
                    recoveryCode: useRecoveryCode ? entered : nil))
            } catch {
                if !totpRefused(error) { throw error }
            }
        }
    }

    /// The server's named TOTP refusals (P8-F35): a spent challenge (expired, or the lockout
    /// that spends it) cannot be retried here, so back to the step before it (a new code or
    /// the password again) with the reason and the wait; the day's wrong-code ceiling keeps
    /// the challenge, so the step turns to a recovery code.
    private func totpRefused(_ failure: CoreFailure) -> Bool {
        switch failure {
        case .rejected(_, let code) where code == TotpRefusalCodes.shared.CHALLENGE_EXPIRED:
            leaveTotp(.signInExpired, retryAfter: nil)
        case .rateLimited(let wait, let code) where code == TotpRefusalCodes.shared.LOCKED:
            leaveTotp(.tooManyAttempts, retryAfter: wait)
        case .rateLimited(_, let code) where code == TotpRefusalCodes.shared.CODES_EXHAUSTED:
            useRecoveryCode = true
            totpCode = ""
            notice = .totpCodesExhausted
        default:
            return false
        }
        return true
    }

    private func leaveTotp(_ reason: OnboardingNotice, retryAfter: Int?) {
        totpChallenge = nil
        totpCode = ""
        if path.last == .totp { path.removeLast() }
        notice = reason
        retryAfterSeconds = retryAfter
    }

    func confirmAccount() async { await submitCode(confirm: true) }

    private func settle(_ step: SignInStep) {
        switch step {
        case .session:
            guard let address = server else { return }
            password = ""
            totpCode = ""
            onSignedIn?(address)
        case .totp(let token):
            totpChallenge = token
            totpCode = ""
            push(.totp)
        case .confirm(let workspaceName, _, let accountEmail, _):
            confirmation = (workspaceName, accountEmail)
            push(.confirmAccount)
        }
    }

    // ---- Liaison Cloud -------------------------------------------------------------

    func submitCloudEmail() async {
        guard Self.isEmail(email) else {
            notice = .emailInvalid
            return
        }
        // One PKCE pair per code (the core's, S12): Control gets the challenge, the
        // workspace's verify gets the verifier. It is this code's only once the request went out.
        let pair = Pkce.companion.create()
        server = nil
        await runCloud { [self] () throws(CloudSignInError) in
            cloudRequest = try await cloud.requestCode(
                email: normalizedEmail, codeChallenge: pair.challenge, locale: Self.locale)
            pkce = pair
            code = ""
            resendAvailableAt = Date().addingTimeInterval(TimeInterval(cloudRequest?.resendAfterSeconds ?? 60))
            push(.cloudCode)
        }
    }

    /// A fresh pair for the new code, kept only when the resend went out: a refused resend
    /// (rate limit, check not finished, offline) leaves the first code and its pair (P2S-1, P2S-2).
    func resendCloudCode() async {
        guard pkce != nil else { return }
        let pair = Pkce.companion.create()
        await runCloud { [self] () throws(CloudSignInError) in
            cloudRequest = try await cloud.requestCode(
                email: normalizedEmail, codeChallenge: pair.challenge, locale: Self.locale)
            pkce = pair
            resendAvailableAt = Date().addingTimeInterval(TimeInterval(cloudRequest?.resendAfterSeconds ?? 60))
        }
    }

    /// One code; then the workspace list (only now, after the code is verified).
    func submitCloudCode() async {
        guard let request = cloudRequest else { return }
        let entered = code.filter(\.isNumber)
        await runCloud { [self] () throws(CloudSignInError) in
            let verified = try await cloud.verify(requestId: request.requestId, email: normalizedEmail, code: entered)
            cloudSelectToken = verified.selectToken
            workspaces = verified.workspaces
            if verified.workspaces.count == 1, let only = verified.workspaces.first {
                await pick(only)
            } else if verified.workspaces.isEmpty {
                notice = .didNotWork
            } else {
                push(.cloudWorkspaces)
            }
        }
    }

    /// Picks a workspace: no second code; the token is redeemed at that workspace's cell.
    func pick(_ workspace: CloudWorkspace) async {
        guard let request = cloudRequest, let token = cloudSelectToken else { return }
        notice = nil
        busy = true
        defer { busy = false }
        let selection: CloudSelection
        do {
            selection = try await cloud.select(requestId: request.requestId, selectToken: token, slug: workspace.slug)
        } catch {
            notice = Self.notice(for: error)
            return
        }
        // The token must be for the picked workspace: another host is a mis-route (P2S-7).
        guard selection.host == workspace.host else {
            notice = .didNotWork
            return
        }
        guard let address = servers.parse(selection.host), address.isLiaisonCloud else {
            notice = .cloudUnavailable
            return
        }
        server = address
        let client = servers.client(for: address)
        let verifier = pkce?.verifier
        do {
            settle(try await client.redeemLinkToken(
                challengeId: selection.challengeId, token: selection.token, codeVerifier: verifier))
        } catch {
            if onGate?(error, address) == true { return }
            notice = Self.notice(for: error)
        }
    }

    // ---- helpers -------------------------------------------------------------------

    private var normalizedEmail: String { email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    private func push(_ step: OnboardingStep) {
        notice = nil
        if path.last != step { path.append(step) }
    }

    private func run(_ body: () async throws(CoreFailure) -> Void) async {
        notice = nil
        busy = true
        defer { busy = false }
        do {
            try await body()
        } catch {
            if onGate?(error, server) == true { return }
            notice = Self.notice(for: error)
            if case .rateLimited(let wait, _) = error { retryAfterSeconds = wait }
        }
    }

    private func runCloud(_ body: () async throws(CloudSignInError) -> Void) async {
        notice = nil
        busy = true
        defer { busy = false }
        do {
            try await body()
        } catch {
            notice = Self.notice(for: error)
        }
    }

    static func notice(for failure: CoreFailure) -> OnboardingNotice {
        switch failure {
        case .offline, .server: .offline
        case .rateLimited: .tooManyAttempts
        case .rejected: .didNotWork
        default: .somethingWentWrong
        }
    }

    static func notice(for failure: CloudSignInError) -> OnboardingNotice {
        switch failure {
        case .offline: .offline
        case .wrongCode: .didNotWork
        case .codeExpired: .codeExpired
        case .rateLimited: .tooManyAttempts
        case .checkNotFinished: .checkNotFinished
        case .refused: .cloudUnavailable
        }
    }

    static func isEmail(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.count <= 320, let at = t.firstIndex(of: "@") else { return false }
        let domain = t[t.index(after: at)...]
        return at != t.startIndex && domain.contains(".") && !domain.hasPrefix(".") && !domain.hasSuffix(".")
            && !t.contains(where: \.isWhitespace)
    }

    /// `acme`, `acme.liaison.sh` or `https://acme.liaison.sh/...` to `acme`, or nil.
    static func slugFromInput(_ input: String) -> String? {
        var t = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let r = t.range(of: "://") { t = String(t[r.upperBound...]) }
        if let slash = t.firstIndex(of: "/") { t = String(t[..<slash]) }
        if t.hasSuffix(".\(cloudDomain)") { t = String(t.dropLast(cloudDomain.count + 1)) }
        let allowed = Set("abcdefghijklmnopqrstuvwxyz0123456789-")
        guard (1...63).contains(t.count), t.allSatisfy(allowed.contains), !t.hasPrefix("-"), !t.hasSuffix("-") else {
            return nil
        }
        return t
    }

    static func slug(of address: ServerAddress) -> String? {
        guard address.isLiaisonCloud, address.host.hasSuffix(".\(cloudDomain)") else { return nil }
        return String(address.host.dropLast(cloudDomain.count + 1))
    }

    static var locale: String { Locale.current.language.languageCode?.identifier == "fr" ? "fr" : "en" }
}

/// The web's words for a Retry-After (core `RetryDelay`: seconds, then minutes, then hours).
enum RetryDelayText {
    static func text(seconds: Int?) -> String {
        let delay = RetryDelay.companion.of(seconds: seconds.map { KotlinLong(value: Int64($0)) })
        guard let n = delay.n else { return SharedText.text(delay.key) }
        return SharedText.format(delay.key, String(n.int64Value))
    }
}
