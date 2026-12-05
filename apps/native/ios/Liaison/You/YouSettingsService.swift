// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// The settings You reads and writes in place on the current server (the core's
/// NotificationSettingsClient, SidebarAppsClient, TwoFactorEnrollment, GoogleClientSectionClient
/// and EntityDiscussions): Notifications, Sidebar, two-step verification setup, mail's Google
/// client section, a record's discussion. A client that has none of it is not cast to it.
@MainActor
protocol YouSettingsService: DiscussionOpening {
    func notificationSettings() async throws(CoreFailure) -> GetNotificationSettingsData
    func setKindMode(group: String, mode: KindMode) async throws(CoreFailure) -> GetNotificationSettingsData
    func setDigest(_ cadence: GetNotificationSettingsDataDigestCadence) async throws(CoreFailure) -> GetNotificationSettingsData
    func setApprovalReminder(_ frequency: GetNotificationSettingsDataApprovalReminder) async throws(CoreFailure) -> GetNotificationSettingsData
    func setWorkHours(_ draft: WorkHoursDraft) async throws(CoreFailure) -> GetNotificationSettingsData
    func notificationConversations() async throws(CoreFailure) -> GetNotificationConversationsData
    func unmute(threadId: String) async throws(CoreFailure)
    func mentionsOnly(threadId: String) async throws(CoreFailure)
    func onCall() async throws(CoreFailure) -> GetOnCallData
    func setOnCall(_ userIds: [String]) async throws(CoreFailure) -> GetOnCallData

    /// The apps hidden from the Work list (`hiddenSidebarApps`).
    func hiddenSidebarApps() async throws(CoreFailure) -> [String]
    /// Saves the whole list; the server's list after it.
    func saveHiddenSidebarApps(_ hidden: [String]) async throws(CoreFailure) -> [String]

    /// A fresh two-step verification setup (one per screen).
    func twoFactorFlow() -> TwoFactorFlow

    /// Mail's Google client section (org admins).
    func googleClient() async throws(CoreFailure) -> GoogleClientSummary
    func removeGoogleClient() async throws(CoreFailure) -> GoogleClientSummary

}

/// Opens a record's discussion (an add-on view's discussion anchor).
@MainActor
protocol DiscussionOpening: AnyObject {
    /// A record's discussion thread (made the first time): its id, or the catalog key of why not.
    func openDiscussion(app: String, entityType: String, entityId: String) async -> DiscussionAnswer
}

/// The record an add-on view shows a discussion for (core DiscussionAnchor, as plain strings).
struct DiscussionTarget: Equatable, Sendable {
    let app: String
    let entityType: String
    let entityId: String
}

enum DiscussionAnswer: Equatable {
    case thread(String)
    case refused(key: String)
}

/// Two-step verification setup as the screen drives it: the core's TwoFactorEnrollment state and
/// its steps (email code, authenticator, recovery codes kept, a code from the app).
@MainActor
protocol TwoFactorFlow: AnyObject {
    var state: TwoFactorState { get }
    func sendCode() async
    func submitEmailCode(_ code: String) async
    func codesSaved()
    func confirm(_ code: String) async
}

extension AppModel {
    /// The current server's in-place settings, when its client has them.
    var youSettings: YouSettingsService? { client as? YouSettingsService }
}

/// The apps hidden from the Work list, per server origin: Settings > Sidebar writes it, the Work
/// tab reads it (absent: not read yet this session).
@MainActor
@Observable
final class SidebarStore {
    static let shared = SidebarStore()
    var hidden: [String: [String]] = [:]

    func load(origin: String, service: YouSettingsService) async {
        if let list = try? await service.hiddenSidebarApps() { hidden[origin] = list }
    }

    func hides(_ id: String, origin: String?) -> Bool {
        guard let origin, let list = hidden[origin] else { return false }
        return !SidebarApps.shared.shown(id: id, hidden: list)
    }
}

/// The live calls, on the core clients of the server's session.
extension LiveServerClient: YouSettingsService {
    private var notifications: NotificationSettingsClient { NotificationSettingsClient(api: connection.api) }

    private func core<T>(_ call: () async throws -> T) async throws(CoreFailure) -> T {
        do { return try await call() } catch { throw CoreFailure.from(error) }
    }

    func notificationSettings() async throws(CoreFailure) -> GetNotificationSettingsData {
        try await core { try await notifications.load() }
    }

    func setKindMode(group: String, mode: KindMode) async throws(CoreFailure) -> GetNotificationSettingsData {
        try await core { try await notifications.setMode(group: group, mode: mode) }
    }

    func setDigest(_ cadence: GetNotificationSettingsDataDigestCadence) async throws(CoreFailure) -> GetNotificationSettingsData {
        try await core { try await notifications.setDigest(cadence: cadence) }
    }

    func setApprovalReminder(_ frequency: GetNotificationSettingsDataApprovalReminder) async throws(CoreFailure) -> GetNotificationSettingsData {
        try await core { try await notifications.setApprovalReminder(frequency: frequency) }
    }

    func setWorkHours(_ draft: WorkHoursDraft) async throws(CoreFailure) -> GetNotificationSettingsData {
        try await core { try await notifications.setWorkHours(hours: draft) }
    }

    func notificationConversations() async throws(CoreFailure) -> GetNotificationConversationsData {
        try await core { try await notifications.conversations() }
    }

    func unmute(threadId: String) async throws(CoreFailure) {
        try await core { try await notifications.unmute(threadId: threadId) }
    }

    func mentionsOnly(threadId: String) async throws(CoreFailure) {
        try await core { try await notifications.mentionsOnly(threadId: threadId) }
    }

    func onCall() async throws(CoreFailure) -> GetOnCallData {
        try await core { try await notifications.onCall() }
    }

    func setOnCall(_ userIds: [String]) async throws(CoreFailure) -> GetOnCallData {
        try await core { try await notifications.setOnCall(userIds: userIds) }
    }

    func hiddenSidebarApps() async throws(CoreFailure) -> [String] {
        try await core { try await SidebarAppsClient(api: connection.api).hidden() }
    }

    func saveHiddenSidebarApps(_ hidden: [String]) async throws(CoreFailure) -> [String] {
        try await core { try await SidebarAppsClient(api: connection.api).save(hidden: hidden) }
    }

    func twoFactorFlow() -> TwoFactorFlow { LiveTwoFactorFlow(TwoFactorEnrollment(api: connection.api)) }

    func googleClient() async throws(CoreFailure) -> GoogleClientSummary {
        try await core { try await GoogleClientSectionClient(api: connection.api).load() }
    }

    func removeGoogleClient() async throws(CoreFailure) -> GoogleClientSummary {
        try await core { try await GoogleClientSectionClient(api: connection.api).remove() }
    }

    func openDiscussion(app: String, entityType: String, entityId: String) async -> DiscussionAnswer {
        let anchor = DiscussionAnchor(app: app, entityType: entityType, entityId: entityId)
        guard let open = try? await EntityDiscussions(api: connection.api).open(anchor: anchor) else {
            return .refused(key: DiscussionProblem.notVisible.key)
        }
        return switch onEnum(of: open) {
        case .thread(let t): .thread(t.threadId)
        case .refused(let r): .refused(key: r.problem.key)
        }
    }
}

/// The core's enrollment; its state read after each step (a StateFlow's current value).
@MainActor
private final class LiveTwoFactorFlow: TwoFactorFlow {
    private let enrollment: TwoFactorEnrollment

    init(_ enrollment: TwoFactorEnrollment) { self.enrollment = enrollment }

    var state: TwoFactorState { enrollment.state.value }
    func sendCode() async { try? await enrollment.sendCode() }
    func submitEmailCode(_ code: String) async { try? await enrollment.submitEmailCode(code: code) }
    func codesSaved() { enrollment.codesSaved() }
    func confirm(_ code: String) async { try? await enrollment.confirm(code: code) }
}
