// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Mail's Swift face (P4 T4.3): the folders, rows, messages and the private mailbox, as the
/// screens read them. `LiveMailService` maps the Kotlin core's `MailClient` and
/// `MailboxController` onto these; `StubMailService` serves the UI tests. The text of a private
/// mailbox is never in these rows: it is opened in memory by the mailbox (`OpenedText`) and
/// dropped on lock.

/// One server session's mail: the service and its private mailbox's observable state.
@MainActor
struct MailHandle {
    let service: MailService
    let mailbox: MailboxModel
}

/// The core's `MailFolder`: the fixed folders and one account's inbox.
enum MailFolderKey: Hashable, Sendable {
    case inbox
    case account(String)
    case assignedToMe
    case starred
    case sent
    case trash

    static let fixed: [MailFolderKey] = [.inbox, .assignedToMe, .starred, .sent, .trash]

    var testId: String {
        switch self {
        case .inbox: "inbox"
        case .account(let id): "account-\(id)"
        case .assignedToMe: "assigned"
        case .starred: "starred"
        case .sent: "sent"
        case .trash: "trash"
        }
    }

    var systemImage: String {
        switch self {
        case .inbox: "tray"
        case .account: "at"
        case .assignedToMe: "person.crop.circle"
        case .starred: "star"
        case .sent: "paperplane"
        case .trash: "trash"
        }
    }
}

struct MailAccountItem: Identifiable, Equatable, Sendable {
    let id: String
    let email: String
    let displayName: String?
    let personal: Bool
    let unread: Int
    let syncStatus: String
    let lastSyncError: String?
    let needsReconnect: Bool
    let encryptionState: String?
    var allowedImageDomains: [String]

    /// A private (end to end encrypted) mailbox: its mail opens only on an unlocked device.
    var isPrivate: Bool { ["ready", "paused", "blocked"].contains(encryptionState ?? "") }
    var title: String { (displayName?.isEmpty == false ? displayName : nil) ?? email }
}

struct MailAddressItem: Equatable, Hashable, Sendable {
    let email: String
    let name: String?

    var display: String { (name?.isEmpty == false ? name : nil) ?? email }
}

/// One conversation in a list: metadata only for a private mailbox (`isSealed`).
struct MailRowItem: Identifiable, Equatable, Sendable {
    let id: String
    let accountId: String
    var subject: String?
    var snippet: String?
    var senderName: String?
    var senderEmail: String?
    var lastMessageAt: Date?
    var isRead: Bool
    var isStarred: Bool
    var labels: [String]
    var status: String
    var messageCount: Int
    var assignedTo: String?
    var isSealed: Bool

    var sender: String? { (senderName?.isEmpty == false ? senderName : nil) ?? senderEmail }
}

struct MailAttachmentItem: Identifiable, Equatable, Sendable {
    let id: String
    let filename: String
    let mimeType: String
    let sizeBytes: Int64
    let contentId: String?
    let inline: Bool
}

struct MailMessageItem: Identifiable, Equatable, Sendable {
    let id: String
    let accountId: String
    let direction: String
    let from: MailAddressItem?
    let to: [MailAddressItem]
    let cc: [MailAddressItem]
    let sentAt: Date?
    let subject: String?
    let textBody: String?
    let htmlBody: String?
    let attachments: [MailAttachmentItem]
    let isRead: Bool
    /// Who sent it from Liaison (a person's name, or "{User}'s agent").
    let sentBy: String?
    let isSealed: Bool
}

struct MailPageItem: Sendable {
    let rows: [MailRowItem]
    let nextCursor: String?
}

struct MailThreadItem: Sendable {
    let row: MailRowItem
    /// Oldest first.
    let messages: [MailMessageItem]
    let olderCursor: String?
    let contactName: String?
}

/// The text of a sealed row or message, opened in memory while the mailbox is unlocked.
struct OpenedText: Equatable, Sendable {
    var subject: String?
    var snippet: String?
    var textBody: String?
    var htmlBody: String?
}

enum MailRowChange: Equatable, Sendable {
    case read(Bool)
    case starred(Bool)
    /// `open` (back to the inbox), `archived`, `trashed`.
    case status(String)
}

/// What a draft's send did (the core's `MailSendResult`).
enum MailSendOutcome: Equatable, Sendable {
    case sent(conversationId: String?)
    /// 409 `mail_send_outcome_unknown`: it may have been delivered.
    case maybeSent
    /// 409 `mail_send_in_progress`.
    case inProgress
}

/// compose-check: the commercial footer, a refusal, an opted-out line.
struct ComposeCheckItem: Equatable, Sendable {
    let commercial: Bool
    let footerLines: [String]
    let line: String?
    let refusal: String?
}

/// The private mailbox's client jobs (`/api/mailbox/client-jobs`).
struct MailJobsItem: Equatable, Sendable {
    let waiting: Int
    let needsAttention: Int
    /// This phone runs them now (unlocked, in front).
    var runningHere = false

    static let none = MailJobsItem(waiting: 0, needsAttention: 0)
    var isEmpty: Bool { waiting == 0 && needsAttention == 0 }
}

struct MailAbilities: Equatable, Sendable {
    let read: Bool
    let write: Bool
    static let none = MailAbilities(read: false, write: false)
}

/// A file the composer attaches (picked, in memory until uploaded to the draft).
struct MailPickedFile: Sendable {
    let filename: String
    let mimeType: String
    let data: Data
}

// ---- the private mailbox -------------------------------------------------------------

enum MailboxStatusItem: Equatable, Sendable {
    /// Not read yet (or the read failed).
    case unknown
    /// No keyring: the person's mail is not end to end encrypted.
    case notEnrolled
    case locked
    case unlocked
}

enum MailboxMethod: Equatable, Sendable {
    case passphrase
    case passkey
}

struct MailboxOptionItem: Identifiable, Equatable, Sendable {
    let id: String
    let method: MailboxMethod
    let label: String?
    /// When the method was added (the security page's "added {date}"); empty when unknown.
    var createdAt: String = ""
}

/// The web's mailbox error codes, as the screens word them.
enum MailboxFailure: Equatable, Sendable {
    case locked
    case refused
    case devicePrfMismatch
    case keyringUnavailable
    case passkeyCeremonyFailed
    case passwordFormatUnsupported
    case runtimeFailed
    case resetElsewhere
}

struct MailboxFindingItem: Identifiable, Equatable, Sendable {
    let kind: String
    let subject: String
    let detectedAt: String
    var id: String { "\(kind)|\(subject)" }
}

struct MailboxSnapshot: Equatable, Sendable {
    var status: MailboxStatusItem = .unknown
    var loadFailed = false
    var options: [MailboxOptionItem] = []
    var lastError: MailboxFailure?
    var findings: [MailboxFindingItem] = []

    var hasPassphrase: Bool { options.contains { $0.method == .passphrase } }
    var hasPasskey: Bool { options.contains { $0.method == .passkey } }
}

enum AlarmClearResult: Equatable, Sendable {
    case cleared, refused, notRecorded
}

/// The secret for one unlock: the passphrase as typed, or the passkey (asked by the backend).
enum MailboxSecretInput: Sendable {
    case passphrase(String)
    case passkey
}

/// The private mailbox on one server for the signed-in person (the core's `MailboxController`).
@MainActor
protocol MailboxBackend: AnyObject {
    var isUnlocked: Bool { get }
    func snapshot() -> MailboxSnapshot
    func load() async
    /// True when unlocked.
    func unlock(_ option: MailboxOptionItem, secret: MailboxSecretInput) async -> Bool
    func lock() async
    /// Sign-out, server switch, the session ended: keys zeroed at once, the pin and alarm forgotten.
    func wipe()
    /// A sealed row's subject and snippet (nil: locked, or this keyring does not open it).
    func openRow(_ id: String) async -> OpenedText?
    /// A sealed message's text (nil: locked, or it does not authenticate).
    func openMessage(_ id: String) async -> OpenedText?
    /// The downgrade checks over these messages (a private mailbox's conversation).
    func verify(messageIds: [String]) async
    func clearAlarm(_ option: MailboxOptionItem, secret: MailboxSecretInput) async -> AlarmClearResult
    /// The client jobs as this phone's runtime sees them (nil where the phone runs none).
    func runningJobs() -> MailJobsItem?
    /// The app came to or left the foreground: this phone's client jobs run or pause.
    func setForeground(_ foreground: Bool)
}

/// Mail on one server (the core's `MailClient`, with the session's offline cache).
@MainActor
protocol MailService: AnyObject {
    var meId: String? { get }
    var mailbox: MailboxBackend { get }
    func abilities() async -> MailAbilities
    func accounts() async throws(CoreFailure) -> [MailAccountItem]
    /// The folder's rows as last read on this device (metadata only), or nil.
    func cachedRows(_ folder: MailFolderKey) -> [MailRowItem]?
    func page(_ folder: MailFolderKey, cursor: String?) async throws(CoreFailure) -> MailPageItem
    func search(_ text: String, folder: MailFolderKey, accounts: [MailAccountItem]) async throws(CoreFailure) -> [MailRowItem]
    func conversation(_ id: String, olderCursor: String?) async throws(CoreFailure) -> MailThreadItem
    func update(_ id: String, _ change: MailRowChange) async throws(CoreFailure)
    func allowImages(accountId: String, domain: String) async throws(CoreFailure)
    func composeCheck(to: [MailAddressItem], cc: [MailAddressItem], bcc: [MailAddressItem]) async -> ComposeCheckItem?
    func createDraft(
        accountId: String, to: [MailAddressItem], cc: [MailAddressItem], conversationId: String?, replyToMessageId: String?,
        idempotencyKey: String
    ) async throws(CoreFailure) -> String
    func send(
        draftId: String, subject: String, text: String, to: [MailAddressItem], cc: [MailAddressItem], bcc: [MailAddressItem],
        confirmResend: Bool, idempotencyKey: String
    ) async throws(CoreFailure) -> MailSendOutcome
    func discardDraft(_ id: String) async
    /// Uploads a file onto the draft (as the web's attach button); answers the file id.
    func upload(_ file: MailPickedFile, toDraft draftId: String, ordinal: Int) async throws(CoreFailure) -> String
    func removeFile(_ id: String) async throws(CoreFailure)
    /// An attachment's readable bytes (opened when sealed; nil when locked or it does not open),
    /// in a buffer the holder zeroes (`SecretBytes.wipe`).
    func attachment(_ id: String) async throws(CoreFailure) -> SecretBytes?
    /// An inline part for the message view (opened when sealed).
    func inlinePart(_ id: String) async -> (SecretBytes, String?)?
    /// A remote image through the server's proxy (https only).
    func proxiedImage(_ url: String) async -> (Data, String?)?
    func jobs() async throws(CoreFailure) -> MailJobsItem
}

/// Addresses as the composer reads them: the core's `MailAddress.parseList` (nil when one
/// address does not read as one).
enum MailAddresses {
    static func parse(_ text: String) -> [MailAddressItem]? {
        MailAddress.companion.parseList(text: text).map { $0.map { MailAddressItem(email: $0.email, name: $0.name) } }
    }

    static func core(_ list: [MailAddressItem]) -> [MailAddress] { list.map { MailAddress(email: $0.email, name: $0.name) } }

    static func line(_ list: [MailAddressItem]) -> String {
        list.map { a in a.name.map { "\($0) <\(a.email)>" } ?? a.email }.joined(separator: ", ")
    }
}
