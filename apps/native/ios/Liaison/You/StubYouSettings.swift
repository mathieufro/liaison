// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// You's in-place settings for the stand-in server of the debug builds and the tests, answered in
/// the server's shapes (decoded by the contract). Sample data only: not catalog copy.
/// `-LiaisonStubAdminMember`: on call is read-only and the Google client cannot be removed.
@MainActor
final class StubYouSettings {
    static let settingsJSON = #"""
    {"channels":["in_app","desktop","push","email"],
     "groups":[{"id":"direct","label":"Direct","labelKey":"notifications.groups.direct"},
               {"id":"mail","label":"Mail","labelKey":"notifications.groups.mail"},
               {"id":"session_done","label":"Done","labelKey":"notifications.groups.session_done"}],
     "sections":[{"id":"sessions","label":"Sessions","labelKey":"notifications.sections.sessions","groups":["session_done"]}],
     "grid":{"direct":{"in_app":true,"desktop":true,"push":true,"email":false},"mail":{"in_app":true,"desktop":false,"push":false,"email":false},"session_done":{"in_app":true,"desktop":false,"push":false,"email":false}},
     "defaults":{},
     "workHours":{"start":"08:00","end":"20:00","days":[1,2,3,4,5],"timezone":"Europe/Paris","explicit":false,"timezoneSource":"user","quiet":true},
     "digestCadence":"daily","approvalReminder":"daily","mutedGroups":["mail"],
     "kindModes":{"direct":"interrupt","mail":"off","session_done":"inbox"}}
    """#
    static let conversationsJSON = #"{"muted":[{"threadId":"t-muted","title":"Weekly numbers","type":"group"}],"allPosts":[{"threadId":"t-all","title":"Launch room","type":"channel"}]}"#
    static func onCallJSON(canEdit: Bool, ids: [String]) -> String {
        let people = [("u1", "Ada Lovelace"), ("u2", "Grace Hopper")]
        let members = people.map { #"{"id":"\#($0.0)","name":"\#($0.1)"}"# }.joined(separator: ",")
        let on = people.filter { ids.contains($0.0) }.map { #"{"id":"\#($0.0)","name":"\#($0.1)"}"# }.joined(separator: ",")
        return #"{"canEdit":\#(canEdit),"members":[\#(members)],"onCall":[\#(on)],"source":"\#(ids.isEmpty ? "admins" : "list")"}"#
    }

    let member = ProcessInfo.processInfo.arguments.contains("-LiaisonStubAdminMember")
    var settings: GetNotificationSettingsData = decode(GetNotificationSettingsData.companion.serializer(), settingsJSON)
    var muted = ["t-muted"]
    var allPosts = ["t-all"]
    var onCallIds: [String] = []
    var hidden: [String] = []
    var googleSource = "org"
    /// Two-step verification was set up on this session (the gate opens).
    var secondFactorOn = false
    var failNext = false
    private(set) var calls: [String] = []

    static func decode<T>(_ serializer: Kotlinx_serialization_coreKSerializer, _ json: String) -> T {
        // swiftlint:disable:next force_cast
        CommonKt.ContractJson.decodeFromString(deserializer: serializer, string: json) as! T
    }

    func call(_ name: String) throws(CoreFailure) {
        calls.append(name)
        if failNext {
            failNext = false
            throw .offline
        }
    }

    var conversations: GetNotificationConversationsData {
        let json = Self.conversationsJSON
        var data: GetNotificationConversationsData = Self.decode(GetNotificationConversationsData.companion.serializer(), json)
        data = GetNotificationConversationsData(
            allPosts: data.allPosts.filter { allPosts.contains($0.threadId) },
            muted: data.muted.filter { muted.contains($0.threadId) })
        return data
    }

    var onCall: GetOnCallData { Self.decode(GetOnCallData.companion.serializer(), Self.onCallJSON(canEdit: !member, ids: onCallIds)) }

    var google: GoogleClientSummary {
        let json = #"{"provider":"google","configured":true,"configurationSource":"\#(googleSource)","clientIdHint":"…apps.googleusercontent.com"}"#
        return GoogleClientSummary.companion.of(d: Self.decode(RemoveGoogleIntegrationData.companion.serializer(), json))
    }

    func settings(with mode: KindMode, group: String) -> GetNotificationSettingsData {
        NotificationKinds.shared.withMode(data: settings, group: group, mode: mode)
    }

    /// Re-reads the settings with one top-level field changed (the stub's own server).
    func patched(_ key: String, _ value: String) -> GetNotificationSettingsData {
        let current = CommonKt.ContractJson.encodeToString(serializer: GetNotificationSettingsData.companion.serializer(), value: settings)
        guard var object = (try? JSONSerialization.jsonObject(with: Data(current.utf8))) as? [String: Any] else { return settings }
        object[key] = (try? JSONSerialization.jsonObject(with: Data(value.utf8), options: .fragmentsAllowed)) ?? value
        guard let data = try? JSONSerialization.data(withJSONObject: object), let text = String(data: data, encoding: .utf8) else { return settings }
        return Self.decode(GetNotificationSettingsData.companion.serializer(), text)
    }
}

/// Two-step setup against the stand-in: code `123456` passes both steps.
@MainActor
final class StubTwoFactorFlow: TwoFactorFlow {
    var onDone: (() -> Void)?
    private(set) var state = TwoFactorState(
        step: .verify, codeSent: false, otpauthUri: nil, secret: nil, recoveryCodes: [], busy: false, error: nil)

    private func with(step: TwoFactorStep? = nil, codeSent: Bool? = nil, secret: String?? = nil, codes: [String]? = nil, error: TwoFactorProblem?) {
        state = TwoFactorState(
            step: step ?? state.step, codeSent: codeSent ?? state.codeSent,
            otpauthUri: (secret ?? state.secret).map { "otpauth://totp/Liaison:ada?secret=\($0)&issuer=Liaison" },
            secret: secret ?? state.secret, recoveryCodes: codes ?? state.recoveryCodes, busy: false, error: error)
    }

    func sendCode() async { with(codeSent: true, error: nil) }

    func submitEmailCode(_ code: String) async {
        guard code == "123456" else { return with(error: .invalidCode) }
        with(step: .scan, secret: .some("JBSWY3DPEHPK3PXP"), codes: ["abcd-efgh", "ijkl-mnop"], error: nil)
    }

    func codesSaved() { if state.step == .scan { with(step: .confirm, error: nil) } }

    func confirm(_ code: String) async {
        guard code == "123456" else { return with(error: .invalidCode) }
        with(step: .done, secret: .some(nil), codes: [], error: nil)
        onDone?()
    }
}

extension StubServerClient: YouSettingsService {
    func notificationSettings() async throws(CoreFailure) -> GetNotificationSettingsData {
        try stubYou.call("notificationSettings")
        return stubYou.settings
    }

    func setKindMode(group: String, mode: KindMode) async throws(CoreFailure) -> GetNotificationSettingsData {
        try stubYou.call("kindMode:\(group):\(mode.name.lowercased())")
        stubYou.settings = stubYou.settings(with: mode, group: group)
        return stubYou.settings
    }

    func setDigest(_ cadence: GetNotificationSettingsDataDigestCadence) async throws(CoreFailure) -> GetNotificationSettingsData {
        try stubYou.call("digest:\(cadence.wire)")
        stubYou.settings = stubYou.patched("digestCadence", "\"\(cadence.wire)\"")
        return stubYou.settings
    }

    func setApprovalReminder(_ frequency: GetNotificationSettingsDataApprovalReminder) async throws(CoreFailure) -> GetNotificationSettingsData {
        try stubYou.call("reminder:\(frequency.wire)")
        stubYou.settings = stubYou.patched("approvalReminder", "\"\(frequency.wire)\"")
        return stubYou.settings
    }

    func setWorkHours(_ draft: WorkHoursDraft) async throws(CoreFailure) -> GetNotificationSettingsData {
        let days = draft.days.map { Int(truncating: $0) }.sorted()
        try stubYou.call("workHours:\(draft.start)-\(draft.end):\(days.map(String.init).joined(separator: ","))")
        let hours = #"{"start":"\#(draft.start)","end":"\#(draft.end)","days":[\#(days.map(String.init).joined(separator: ","))],"timezone":"Europe/Paris","explicit":true,"timezoneSource":"user","quiet":true}"#
        stubYou.settings = stubYou.patched("workHours", hours)
        return stubYou.settings
    }

    func notificationConversations() async throws(CoreFailure) -> GetNotificationConversationsData {
        try stubYou.call("conversations")
        return stubYou.conversations
    }

    func unmute(threadId: String) async throws(CoreFailure) {
        try stubYou.call("unmute:\(threadId)")
        stubYou.muted.removeAll { $0 == threadId }
    }

    func mentionsOnly(threadId: String) async throws(CoreFailure) {
        try stubYou.call("mentionsOnly:\(threadId)")
        stubYou.allPosts.removeAll { $0 == threadId }
    }

    func onCall() async throws(CoreFailure) -> GetOnCallData {
        try stubYou.call("onCall")
        return stubYou.onCall
    }

    func setOnCall(_ userIds: [String]) async throws(CoreFailure) -> GetOnCallData {
        try stubYou.call("setOnCall:\(userIds.sorted().joined(separator: ","))")
        stubYou.onCallIds = userIds
        return stubYou.onCall
    }

    func hiddenSidebarApps() async throws(CoreFailure) -> [String] {
        try stubYou.call("hiddenApps")
        return stubYou.hidden
    }

    func saveHiddenSidebarApps(_ hidden: [String]) async throws(CoreFailure) -> [String] {
        try stubYou.call("saveHiddenApps:\(hidden.joined(separator: ","))")
        stubYou.hidden = hidden
        return hidden
    }

    func twoFactorFlow() -> TwoFactorFlow { StubTwoFactorFlow() }

    func googleClient() async throws(CoreFailure) -> GoogleClientSummary {
        try stubYou.call("googleClient")
        return stubYou.google
    }

    func removeGoogleClient() async throws(CoreFailure) -> GoogleClientSummary {
        try stubYou.call("removeGoogleClient")
        stubYou.googleSource = "deployment"
        return stubYou.google
    }

    func openDiscussion(app: String, entityType: String, entityId: String) async -> DiscussionAnswer {
        guard (try? stubYou.call("discussion:\(app):\(entityType):\(entityId)")) != nil else {
            return .refused(key: DiscussionProblem.notVisible.key)
        }
        return .thread("thread-discussion-\(entityId)")
    }
}

/// Join and reset against the stand-in: any 16+ character token is a live invitation except one
/// starting `expired`; the name `Taken` is an existing account; `-LiaisonStubSecondFactorGate`
/// makes every new session one that must set up two-step verification first.
extension StubServerClient: AccountRecovering {
    func inviteIsValid(token: String) async throws(CoreFailure) -> Bool { !token.hasPrefix("expired") }

    func join(token: String, name: String) async throws(CoreFailure) -> String? {
        if name.trimmingCharacters(in: .whitespaces).isEmpty { return JoinProblem.nameRequired.key }
        if name == "Taken" { return JoinProblem.accountExists.key }
        hasSession = true
        return nil
    }

    func requestPasswordReset(email: String) async throws(CoreFailure) -> String? { nil }

    func confirmPasswordReset(token: String, password: String, confirm: String) async throws(CoreFailure) -> String? {
        PasswordRules.shared.problem(password: password, confirm: confirm)?.key
    }

    func secondFactorRequired() async -> Bool {
        ProcessInfo.processInfo.arguments.contains("-LiaisonStubSecondFactorGate") && !stubYou.secondFactorOn
    }

    func gateTwoFactorFlow() -> TwoFactorFlow {
        let flow = StubTwoFactorFlow()
        flow.onDone = { [weak self] in self?.stubYou.secondFactorOn = true }
        return flow
    }
}
#endif
