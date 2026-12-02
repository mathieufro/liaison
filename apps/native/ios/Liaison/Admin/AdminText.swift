// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Accessibility identifiers of the admin screens (the same ids as Android's test tags).
enum AdminIds {
    static let index = "admin.index"
    static let youRow = "you.admin"
    static func section(_ id: String) -> String { "admin.section.\(id)" }
    static let people = "admin.people"
    static let viewPicker = "admin.people.views"
    static let loadMore = "admin.loadMore"
    static let inviteButton = "admin.invite.open"
    static func person(_ id: String) -> String { "admin.person.\(id)" }
    static let invite = "admin.invite"
    static let inviteEmail = "admin.invite.email"
    static let inviteSend = "admin.invite.send"
    static let inviteProblem = "admin.invite.problem"
    static func inviteRole(_ id: String) -> String { "admin.invite.role.\(id)" }
    static let viewExisting = "admin.invite.viewExisting"
    static let personPage = "admin.personPage"
    static func personRole(_ id: String) -> String { "admin.person.role.\(id)" }
    static func personScope(_ scope: String) -> String { "admin.person.scope.\(scope)" }
    static func dimension(_ key: String) -> String { "admin.dimension.\(key)" }
    static func dimensionValue(_ v: String) -> String { "admin.dimension.value.\(v)" }
    static let dimensionSave = "admin.dimension.save"
    static func hiddenApp(_ app: String) -> String { "admin.hidden.\(app)" }
    static let rename = "admin.person.rename"
    static let renameSave = "admin.person.rename.save"
    static let deactivate = "admin.person.deactivate"
    static let reactivate = "admin.person.reactivate"
    static let link = "admin.person.link"
    static let confirm = "admin.confirm"
    static let confirmCancel = "admin.confirm.cancel"
    static let accounts = "admin.accounts"
    static func accountsTo(_ id: String) -> String { "admin.accounts.\(id)" }
    static let accountsNobody = "admin.accounts.nobody"
    static let merge = "admin.merge"
    static let roles = "admin.roles"
    static func role(_ id: String) -> String { "admin.role.\(id)" }
    static let newRoleButton = "admin.roles.new"
    static let newRole = "admin.newRole"
    static let newRoleName = "admin.newRole.name"
    static let newRoleDescription = "admin.newRole.description"
    static let newRoleCreate = "admin.newRole.create"
    static let rolePage = "admin.rolePage"
    static func capability(_ scope: String) -> String { "admin.capability.\(scope)" }
    static func member(_ id: String) -> String { "admin.member.\(id)" }
    static func memberRemove(_ id: String) -> String { "admin.member.\(id).remove" }
    static let deleteRole = "admin.role.delete"
    static let failed = "admin.failed"
    static let org = "admin.org"
    static func orgField(_ name: String) -> String { "admin.org.field.\(name)" }
    static let orgSave = "admin.org.save"
    static let exportStart = "admin.export.start"
    static func export(_ id: String) -> String { "admin.export.\(id)" }
    static func exportDownload(_ id: String) -> String { "admin.export.\(id).download" }
    static func importRun(_ id: String) -> String { "admin.import.\(id)" }
    static func importUndo(_ id: String) -> String { "admin.import.\(id).undo" }
    static let newImportButton = "admin.import.new"
    static let newImport = "admin.newImport"
    static func transform(_ id: String) -> String { "admin.newImport.transform.\(id)" }
    static let importPick = "admin.newImport.pick"
    static let importLabel = "admin.newImport.label"
    static let importPlaceholders = "admin.newImport.placeholders"
    static let importPreview = "admin.newImport.preview"
    static let importStart = "admin.newImport.start"
    static let usage = "admin.usage"
    static let credits = "admin.usage.credits"
    static let ranges = "admin.usage.ranges"
    static let types = "admin.usage.types"
    static func transaction(_ id: String) -> String { "admin.usage.txn.\(id)" }
    static let aiModels = "admin.usage.aiModels"
    static let system = "admin.system"
    static let releaseNotes = "admin.system.releaseNotes"
    static let updateChecks = "admin.system.updateChecks"
    static let templates = "admin.templates"
    static func template(_ id: String) -> String { "admin.template.\(id)" }
    static let templatePage = "admin.templatePage"
    static let preview = "admin.template.preview"
    static let archive = "admin.template.archive"
    static let editOnWeb = "admin.editOnWeb"
    static let addRule = "admin.rule.add"
    static func rule(_ id: String) -> String { "admin.rule.\(id)" }
    static func ruleEnabled(_ id: String) -> String { "admin.rule.\(id).enabled" }
    static func ruleEdit(_ id: String) -> String { "admin.rule.\(id).edit" }
    static func ruleDelete(_ id: String) -> String { "admin.rule.\(id).delete" }
    static let ruleForm = "admin.rule.form"
    static func ruleField(_ name: String) -> String { "admin.rule.field.\(name)" }
    static let ruleSave = "admin.rule.save"
    static let ruleCancel = "admin.rule.cancel"
}

/// Opens an admin screen on the current session (a calm placeholder before sign-in).
struct AdminHost<Content: View>: View {
    let app: AppModel
    @ViewBuilder let content: (AdminSession) -> Content

    var body: some View {
        if let session = app.admin {
            content(session)
                .toast(Binding(get: { session.notice }, set: { session.notice = $0 }))
        } else {
            ProgressView()
        }
    }
}

enum AdminFormat {
    static func sectionTitle(_ s: AdminSection) -> String {
        switch s {
        case .usage: ADT.text("kernel.nav.section.usage")
        case .org: ADT.text("kernel.nav.section.org")
        case .documents: ADT.text("kernel.nav.section.documents")
        case .users: ADT.text("kernel.nav.section.users")
        case .roles: ADT.text("kernel.nav.section.roles")
        case .system: ADT.text("kernel.nav.section.system")
        }
    }

    static func sectionSymbol(_ s: AdminSection) -> String {
        switch s {
        case .usage: "chart.bar"
        case .org: "building.2"
        case .documents: "doc.text"
        case .users: "person.2"
        case .roles: "person.badge.key"
        case .system: "server.rack"
        }
    }

    static func status(_ s: UserStatus) -> String { ADT.text(s.key) }

    static func members(_ n: Int) -> String {
        switch n {
        case 0: ADT.text("kernel.settingsUi.noOneHasThisRole")
        case 1: ADT.text("kernel.settingsUi.roleMembersOne")
        default: ADT.format("kernel.settingsUi.roleMembersMany", String(n))
        }
    }

    /// A date as the phone writes it (the device's zone and locale), from an ISO instant.
    static func date(_ iso: String?) -> String {
        guard let iso else { return "" }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let d = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        return d?.formatted(date: .abbreviated, time: .omitted) ?? iso
    }

    static func size(_ bytes: KotlinLong?) -> String {
        guard let bytes else { return "" }
        return ByteCountFormatter.string(fromByteCount: bytes.int64Value, countStyle: .file)
    }

    static func exportStatus(_ s: ExportState) -> String { ADT.text(s.key) }

    static func kind(_ k: ListDocumentTemplatesDataItemKind) -> String {
        ADT.text(k == .pdfForm ? "kernel.documentsUi.kindPdfForm" : "kernel.documentsUi.kindRichText")
    }

    static func onOff(_ on: Bool) -> String { ADT.text(on ? "kernel.documentsUi.on" : "kernel.documentsUi.off") }
}

/// A row of plain text: title, a secondary line, a trailing word.
struct AdminRow: View {
    let title: String
    var subtitle: String?
    var meta: String?

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
        layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).foregroundStyle(.primary)
                if let subtitle, !subtitle.isEmpty {
                    Text(verbatim: subtitle).font(.footnote).foregroundStyle(.secondary)
                }
            }
            if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
            if let meta, !meta.isEmpty {
                Text(verbatim: meta).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// A read that failed (never an empty state), or the loading line.
struct AdminLoadState<T>: View {
    let load: AdminLoad<T>
    var notFound: LocalizedStringKey = "native.admin.loadFailed"
    let retry: () -> Void

    var body: some View {
        switch load.problem {
        case .noAccess?:
            ContentUnavailableView("native.admin.noRight", systemImage: "lock")
                .accessibilityIdentifier(AdminIds.failed)
        case .gone?:
            ContentUnavailableView(notFound, systemImage: "questionmark.folder")
                .accessibilityIdentifier(AdminIds.failed)
        case .offline?:
            ErrorState(title: "native.admin.offlineRead", id: AdminIds.failed, retry: retry)
        case .failed?:
            ErrorState(title: "native.admin.loadFailed", id: AdminIds.failed, retry: retry)
        case nil:
            ProgressView("kernel.loading").frame(maxWidth: .infinity).padding()
        }
    }
}

/// One alert for a destructive action, naming its target (P5 item 15).
struct AdminConfirm: Equatable, Identifiable {
    let id: String
    let title: String
    var message: String?
    let action: String
}

extension View {
    func adminConfirm(_ confirm: Binding<AdminConfirm?>, perform: @escaping (AdminConfirm) -> Void) -> some View {
        alert(
            Text(verbatim: confirm.wrappedValue?.title ?? ""),
            isPresented: Binding(get: { confirm.wrappedValue != nil }, set: { if !$0 { confirm.wrappedValue = nil } }),
            presenting: confirm.wrappedValue
        ) { c in
            Button(role: .destructive) { perform(c) } label: { Text(verbatim: c.action) }
                .accessibilityIdentifier(AdminIds.confirm)
            Button("kernel.common.cancel", role: .cancel) {}
                .accessibilityIdentifier(AdminIds.confirmCancel)
        } message: { c in
            if let m = c.message { Text(verbatim: m) }
        }
    }
}
