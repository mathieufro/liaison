// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// Accessibility ids of Notifications, Sidebar and two-step verification under You (the same ids
/// as Android's test tags).
enum YouSettingsIds {
    static let notifications = "you.notifications"
    static func kind(_ group: String, _ mode: KindMode) -> String { "you.notifications.kind.\(group).\(mode.name.lowercased())" }
    static func digest(_ c: GetNotificationSettingsDataDigestCadence) -> String { "you.notifications.digest.\(c.wire)" }
    static func reminder(_ f: GetNotificationSettingsDataApprovalReminder) -> String { "you.notifications.reminder.\(f.wire)" }
    static func day(_ d: Int) -> String { "you.notifications.day.\(d)" }
    static let workStart = "you.notifications.workStart"
    static let workEnd = "you.notifications.workEnd"
    static let workSave = "you.notifications.workSave"
    static func unmute(_ threadId: String) -> String { "you.notifications.unmute.\(threadId)" }
    static func onCall(_ id: String) -> String { "you.notifications.onCall.\(id)" }
    static let onCallSave = "you.notifications.onCallSave"
    static let saveFailed = "you.notifications.saveFailed"
    static let sidebarRow = "you.row.sidebar"
    static let sidebar = "you.sidebar"
    static func sidebar(_ id: String) -> String { "you.sidebar.switch.\(id)" }
    static let twoFactor = "you.twoFactor"
    static let twoFactorSend = "you.twoFactor.send"
    static let twoFactorEmailCode = "you.twoFactor.emailCode"
    static let twoFactorContinue = "you.twoFactor.continue"
    static let twoFactorOpenApp = "you.twoFactor.openApp"
    static let twoFactorSecret = "you.twoFactor.secret"
    static let twoFactorSaved = "you.twoFactor.saved"
    static let twoFactorCode = "you.twoFactor.code"
    static let twoFactorConfirm = "you.twoFactor.confirm"
    static let twoFactorDone = "you.twoFactor.done"
    static let twoFactorError = "you.twoFactor.error"
}

/// You > Notifications, the web's preferences: kinds by section, email digest, approval reminders,
/// work hours, muted conversations, on call. Each change saves at once; a failed save says so and
/// reads the settings again.
@MainActor
@Observable
final class NotificationPreferencesModel {
    let service: YouSettingsService
    private(set) var data: GetNotificationSettingsData?
    private(set) var conversations: GetNotificationConversationsData?
    private(set) var onCall: GetOnCallData?
    private(set) var loadFailed = false
    private(set) var saveFailed = false
    /// The work hours being edited (from the settings until the person changes them).
    var workHours: WorkHoursDraft?
    /// The on-call people picked by an admin.
    var onCallPicked: Set<String> = []

    init(service: YouSettingsService) { self.service = service }

    func load() async {
        loadFailed = false
        do {
            let d = try await service.notificationSettings()
            data = d
            workHours = WorkHoursDraft.companion.of(data: d)
        } catch {
            loadFailed = true
        }
        conversations = try? await service.notificationConversations()
        if let oc = try? await service.onCall() { setOnCall(oc) }
    }

    var sections: [KindSection] { data.map { NotificationKinds.shared.sections(data: $0) } ?? [] }

    func setMode(_ row: KindRow, _ mode: KindMode) async {
        guard let d = data, row.mode != mode else { return }
        data = NotificationKinds.shared.withMode(data: d, group: row.id, mode: mode)
        await save { [service] in try await service.setKindMode(group: row.id, mode: mode) }
    }

    func setDigest(_ c: GetNotificationSettingsDataDigestCadence) async {
        guard data?.digestCadence != c else { return }
        await save { [service] in try await service.setDigest(c) }
    }

    func setReminder(_ f: GetNotificationSettingsDataApprovalReminder) async {
        guard data?.approvalReminder != f else { return }
        await save { [service] in try await service.setApprovalReminder(f) }
    }

    /// Why the edited hours cannot be saved (a catalog key), or nil.
    var workHoursProblem: String? { workHours?.problem()?.key }

    var workHoursChanged: Bool {
        guard let d = data, let draft = workHours else { return false }
        return draft != WorkHoursDraft.companion.of(data: d)
    }

    func toggleDay(_ day: Int) {
        guard let w = workHours else { return }
        var days = Set(w.days.map { Int(truncating: $0) })
        if days.contains(day) { days.remove(day) } else { days.insert(day) }
        workHours = WorkHoursDraft(start: w.start, end: w.end, days: Set(days.map { KotlinInt(int: Int32($0)) }))
    }

    func setStart(_ text: String) {
        guard let w = workHours else { return }
        workHours = WorkHoursDraft(start: String(text.prefix(5)), end: w.end, days: w.days)
    }

    func setEnd(_ text: String) {
        guard let w = workHours else { return }
        workHours = WorkHoursDraft(start: w.start, end: String(text.prefix(5)), days: w.days)
    }

    func saveWorkHours() async {
        guard let draft = workHours, draft.problem() == nil else { return }
        await save { [service] in try await service.setWorkHours(draft) }
    }

    func unmute(_ threadId: String) async {
        try? await service.unmute(threadId: threadId)
        conversations = try? await service.notificationConversations()
    }

    func mentionsOnly(_ threadId: String) async {
        try? await service.mentionsOnly(threadId: threadId)
        conversations = try? await service.notificationConversations()
    }

    var onCallChanged: Bool { onCallPicked != Set(onCall?.onCall.map(\.id) ?? []) }

    func saveOnCall() async {
        do {
            setOnCall(try await service.setOnCall(Array(onCallPicked).sorted()))
            saveFailed = false
        } catch {
            saveFailed = true
        }
    }

    private func setOnCall(_ oc: GetOnCallData) {
        onCall = oc
        onCallPicked = Set(oc.onCall.map(\.id))
    }

    private func save(_ call: () async throws -> GetNotificationSettingsData) async {
        do {
            let d = try await call()
            data = d
            workHours = WorkHoursDraft.companion.of(data: d)
            saveFailed = false
        } catch {
            saveFailed = true
            await load()
        }
    }
}

/// The preferences as Form sections, under the system permission on You > Notifications.
struct NotificationPreferencesSections: View {
    @State var model: NotificationPreferencesModel

    var body: some View {
        Group {
            if model.saveFailed {
                Section { Text("kernel.notificationSettings.saveFailed").foregroundStyle(.red).accessibilityIdentifier(YouSettingsIds.saveFailed) }
            }
            if let d = model.data {
                kinds
                choices(
                    title: "kernel.notificationSettings.cadenceTitle", hint: "kernel.notificationSettings.cadenceHint",
                    options: [.immediate, .hourly, .daily, .off], selected: d.digestCadence,
                    label: { CNT.text("kernel.settingsUi.digestCadence.\($0.wire)") }, id: YouSettingsIds.digest
                ) { c in Task { await model.setDigest(c) } }
                choices(
                    title: "kernel.notificationSettings.approvalReminderTitle", hint: "kernel.notificationSettings.approvalReminderHelp",
                    options: [.daily, .every3Days, .weekly, .off], selected: d.approvalReminder,
                    label: { CNT.text("kernel.notificationSettings.approvalReminderOptions.\($0.wire)") }, id: YouSettingsIds.reminder
                ) { f in Task { await model.setReminder(f) } }
                workHours(d)
                muted
                onCall
            } else if model.loadFailed {
                Section {
                    Text("kernel.notificationSettings.loadFailed").foregroundStyle(.secondary)
                    Button("kernel.notificationSettings.retry") { Task { await model.load() } }
                }
            } else {
                Section { ProgressView() }
            }
        }
        .task { await model.load() }
    }

    private var kinds: some View {
        Section {
            ForEach(model.sections, id: \.id) { section in
                if let key = section.labelKey {
                    Text(verbatim: CNT.textOr(key, section.label)).font(.subheadline.weight(.semibold))
                }
                ForEach(section.kinds, id: \.id) { row in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: CNT.textOr(row.labelKey, row.label))
                        HStack(spacing: 8) {
                            ForEach([KindMode.interrupt, .inbox, .off], id: \.self) { mode in
                                Chip(label: CNT.text(mode.key), on: row.mode == mode, id: YouSettingsIds.kind(row.id, mode)) {
                                    Task { await model.setMode(row, mode) }
                                }
                            }
                        }
                    }
                    .accessibilityElement(children: .contain)
                }
            }
        } header: {
            Text("kernel.notificationSettings.kindsTitle")
        } footer: {
            Text("kernel.notificationSettings.kindsHint")
        }
    }

    private func choices<T: Hashable>(
        title: LocalizedStringKey, hint: LocalizedStringKey, options: [T], selected: T,
        label: @escaping (T) -> String, id: @escaping (T) -> String, onPick: @escaping (T) -> Void
    ) -> some View {
        Section {
            FlowChips(options: options) { o in
                Chip(label: label(o), on: o == selected, id: id(o)) { if o != selected { onPick(o) } }
            }
        } header: {
            Text(title)
        } footer: {
            Text(hint)
        }
    }

    @ViewBuilder
    private func workHours(_ d: GetNotificationSettingsData) -> some View {
        if let draft = model.workHours {
            Section {
                HStack {
                    TextField("kernel.workHoursStart", text: Binding(get: { draft.start }, set: { model.setStart($0) }))
                        .keyboardType(.numbersAndPunctuation)
                        .accessibilityIdentifier(YouSettingsIds.workStart)
                    TextField("kernel.workHoursEnd", text: Binding(get: { draft.end }, set: { model.setEnd($0) }))
                        .keyboardType(.numbersAndPunctuation)
                        .accessibilityIdentifier(YouSettingsIds.workEnd)
                }
                let names = Calendar.current.shortWeekdaySymbols
                FlowChips(options: Array(0...6)) { day in
                    Chip(label: names[day], on: draft.days.contains(KotlinInt(int: Int32(day))), id: YouSettingsIds.day(day)) { model.toggleDay(day) }
                }
                if let problem = model.workHoursProblem { Text(verbatim: CNT.text(problem)).font(.footnote).foregroundStyle(.red) }
                Button("kernel.notificationSettings.onCallSave") { Task { await model.saveWorkHours() } }
                    .disabled(model.workHoursProblem != nil || !model.workHoursChanged)
                    .accessibilityIdentifier(YouSettingsIds.workSave)
            } header: {
                Text("kernel.notificationSettings.workHoursTitle")
            } footer: {
                VStack(alignment: .leading) {
                    Text("kernel.notificationSettings.workHoursHint")
                    if !d.workHours.explicit { Text("kernel.notificationSettings.workHoursDefault") }
                }
            }
        }
    }

    @ViewBuilder
    private var muted: some View {
        if let c = model.conversations {
            Section {
                if c.muted.isEmpty { Text("kernel.notificationSettings.mutedEmpty").foregroundStyle(.secondary) }
                ForEach(c.muted, id: \.threadId) { t in
                    conversationRow(t, action: "kernel.notificationSettings.unmute") { Task { await model.unmute(t.threadId) } }
                }
            } header: {
                Text("kernel.notificationSettings.mutedTitle")
            } footer: {
                Text("kernel.notificationSettings.mutedHint")
            }
            Section("kernel.notificationSettings.allPostsTitle") {
                if c.allPosts.isEmpty { Text("kernel.notificationSettings.allPostsEmpty").foregroundStyle(.secondary) }
                ForEach(c.allPosts, id: \.threadId) { t in
                    conversationRow(t, action: "kernel.notificationSettings.mentionsOnly") { Task { await model.mentionsOnly(t.threadId) } }
                }
            }
        }
    }

    private func conversationRow(_ t: GetNotificationConversationsDataAllPostsItem, action: LocalizedStringKey, run: @escaping () -> Void) -> some View {
        LabeledContent {
            Button(action, action: run).buttonStyle(.borderless).accessibilityIdentifier(YouSettingsIds.unmute(t.threadId))
        } label: {
            if let title = t.title { Text(verbatim: title) } else { Text("kernel.notificationSettings.untitledConversation") }
        }
    }

    @ViewBuilder
    private var onCall: some View {
        if let oc = model.onCall {
            Section {
                switch oc.source {
                case .admins: Text("kernel.notificationSettings.onCallDefault").foregroundStyle(.secondary)
                case .nobody: Text("kernel.notificationSettings.onCallNobody").foregroundStyle(.secondary)
                default: EmptyView()
                }
                if oc.canEdit {
                    ForEach(oc.members, id: \.id) { m in
                        Toggle(isOn: Binding(
                            get: { model.onCallPicked.contains(m.id) },
                            set: { on in if on { model.onCallPicked.insert(m.id) } else { model.onCallPicked.remove(m.id) } }
                        )) { Text(verbatim: m.name) }
                            .accessibilityIdentifier(YouSettingsIds.onCall(m.id))
                    }
                    Button("kernel.notificationSettings.onCallSave") { Task { await model.saveOnCall() } }
                        .disabled(!model.onCallChanged)
                        .accessibilityIdentifier(YouSettingsIds.onCallSave)
                } else {
                    if oc.source == .list { Text(verbatim: oc.onCall.map(\.name).joined(separator: ", ")) }
                    Text("kernel.notificationSettings.onCallAdminOnly").foregroundStyle(.secondary)
                }
            } header: {
                Text("kernel.notificationSettings.onCallTitle")
            } footer: {
                Text("kernel.notificationSettings.onCallHint")
            }
        }
    }
}

/// A selectable capsule (one of a setting's choices).
struct Chip: View {
    let label: String
    let on: Bool
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: label)
                .font(.footnote)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Capsule().fill(on ? LiaisonColor.accent.opacity(0.18) : Color.secondary.opacity(0.12)))
                .overlay(Capsule().stroke(on ? LiaisonColor.accent : .clear, lineWidth: 1))
        }
        .buttonStyle(.borderless)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier(id)
    }
}

/// Chips that wrap onto the next line (large text sizes, narrow phones).
struct FlowChips<T: Hashable, Content: View>: View {
    let options: [T]
    @ViewBuilder let chip: (T) -> Content

    var body: some View {
        WrapLayout(spacing: 8) { ForEach(options, id: \.self) { chip($0) } }
    }
}
