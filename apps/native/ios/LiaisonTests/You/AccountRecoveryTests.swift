// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// Join from an invitation, reset a password and the two-step gate on iOS, over the stand-in
/// server (web Register with a token, ResetPassword, ResetPasswordConfirm, ProtectedRoute's gate).
@MainActor
final class AccountRecoveryTests: XCTestCase {
    private let address = ServerAddress(origin: "https://liaison.example.com", host: "liaison.example.com", isLiaisonCloud: false)
    private var store: StubServerStore!
    private var onboarding: OnboardingModel!
    private var signedIn: [ServerAddress] = []

    override func setUp() {
        super.setUp()
        store = StubServerStore(signedIn: false)
        onboarding = OnboardingModel(servers: store, cloud: StubCloudSignIn())
        signedIn = []
        onboarding.onSignedIn = { [unowned self] in self.signedIn.append($0) }
    }

    func testATappedInvitationOpensTheJoinScreenAndTheNameMakesTheAccount() async {
        await onboarding.beginJoin(address, token: "invite-token-for-tests-0000")
        XCTAssertEqual(onboarding.path, [.signIn, .join])
        XCTAssertEqual(onboarding.inviteValid, true)
        onboarding.joinName = "Taken"
        await onboarding.submitJoin()
        XCTAssertEqual(onboarding.problem, JoinProblem.accountExists.key)
        XCTAssertTrue(signedIn.isEmpty)
        onboarding.joinName = "Ada Lovelace"
        await onboarding.submitJoin()
        XCTAssertNil(onboarding.problem)
        XCTAssertEqual(signedIn, [address])
    }

    func testAnExpiredInvitationSaysSo() async {
        await onboarding.beginJoin(address, token: "expired-token-for-tests-00")
        XCTAssertEqual(onboarding.inviteValid, false)
    }

    func testForgotPasswordSendsTheLinkThenTheLinkSetsANewPasswordAndReturnsToSignIn() async {
        onboarding.reset(for: address)
        onboarding.email = "ada@example.com"
        onboarding.showPassword()
        XCTAssertEqual(onboarding.path, [.signIn, .password])
        onboarding.forgotPassword()
        await onboarding.submitResetRequest()
        XCTAssertEqual(onboarding.path.last, .resetLink)
        onboarding.resetLinkInput = "https://liaison.example.com/login"
        onboarding.submitResetLink()
        XCTAssertEqual(onboarding.problem, "kernel.invalidResetLink")
        onboarding.resetLinkInput = "https://liaison.example.com/reset-password/confirm?token=reset-token-for-tests-00000"
        onboarding.submitResetLink()
        XCTAssertEqual(onboarding.path.last, .resetConfirm)
        onboarding.newPassword = "short"
        onboarding.newPasswordAgain = "short"
        await onboarding.submitNewPassword()
        XCTAssertEqual(onboarding.problem, PasswordProblem.tooShort.key)
        onboarding.newPassword = "correct horse battery"
        onboarding.newPasswordAgain = "correct horse battery"
        await onboarding.submitNewPassword()
        XCTAssertEqual(onboarding.path, [.signIn, .password, .resetDone], "the reset screens left the stack")
        onboarding.signInAfterReset()
        XCTAssertEqual(onboarding.path, [.signIn, .password])
    }

    func testTheGateFlowTurnsTwoStepOnForTheSession() async {
        let client = StubServerClient(address: address)
        let flow = client.gateTwoFactorFlow()
        XCTAssertFalse(client.stubYou.secondFactorOn)
        await flow.sendCode()
        await flow.submitEmailCode("123456")
        flow.codesSaved()
        await flow.confirm("123456")
        XCTAssertEqual(flow.state.step, .done)
        XCTAssertTrue(client.stubYou.secondFactorOn, "the gate opens once it is on")
    }
}
