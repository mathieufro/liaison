// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

private func blank(_ s: String?) -> Bool { (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

/// The form errors, one per line, above the fields.
private struct FormErrors: View {
    let lines: [String]

    var body: some View {
        if !lines.isEmpty {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(lines, id: \.self) { Text(verbatim: $0).foregroundStyle(.red) }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("agents.form.errors")
            }
        }
    }
}

// ---- routine -------------------------------------------------------------------------------

/// A routine: what it does, when, its status (the worker's reason when stopped; no top-up link
/// next to a no-credits status, S14), On / Off, Run now, Edit, Delete (one confirm naming it),
/// and its runs, paged by the oldest.
struct RoutineScreen: View {
    let app: AppModel
    let session: AgentsSession
    @State private var model: RoutineModel
    @State private var deleting = false
    @State private var appeared = false
    @State private var canWrite = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    init(app: AppModel, session: AgentsSession, agentId: String?, routineId: String) {
        self.app = app
        self.session = session
        _model = State(initialValue: RoutineModel(session: session, agentId: agentId, routineId: routineId))
    }

    var body: some View {
        content
            .navigationTitle(Text(verbatim: model.routine.value.map(routineLabel) ?? AT.text("kernel.agents.tabRoutines")))
            .navigationBarTitleDisplayMode(.inline)
            .agentsChrome(session, stale: model.routine.stale)
            .task {
                canWrite = (await session.service.scopes()).contains { TokenScopes.shared.granted(scope: AgentAccess.companion.ROUTINES_WRITE, granted: [$0]) }
                await model.start()
            }
            .onAppear {
                if appeared { model.retry() }
                appeared = true
            }
            .confirmationDialog(
                Text(verbatim: AT.format("native.agents.deleteRoutineTitle", model.routine.value.map(routineLabel) ?? "")),
                isPresented: $deleting, titleVisibility: .visible
            ) {
                Button("kernel.agentForms.delete", role: .destructive) { model.delete { dismiss() } }
                    .accessibilityIdentifier("agents.confirm.ok")
                Button("kernel.agents.cancel", role: .cancel) {}
            }
            .agentsScreen("agents.routine")
    }

    @ViewBuilder
    private var content: some View {
        if let r = model.routine.value {
            List {
                Section { head(r) }
                Section("kernel.agentForms.prompt") { Text(verbatim: r.prompt).textSelection(.enabled) }
                if !r.scopes.isEmpty {
                    Section("kernel.agentForms.scopes") { ForEach(r.scopes, id: \.self) { Text(verbatim: $0).font(.footnote.monospaced()) } }
                }
                Section("kernel.agentForms.runHistory") { runs }
            }
            .listStyle(.insetGrouped)
        } else if let p = model.routine.problem {
            if p == .gone {
                EmptyState(title: "kernel.agentForms.routineNotFound", systemImage: "questionmark.circle", id: "agents.routine.failed")
            } else {
                AgentProblemView(problem: p, id: "agents.routine.failed") { model.retry() }
            }
        } else {
            SkeletonRows(id: "agents.routine.loading", rows: 5)
        }
    }

    @ViewBuilder
    private func head(_ r: ListRoutinesDataItem) -> some View {
        Text(verbatim: scheduleText(SwiftAgents.shared.schedule(r: r))).font(.subheadline.weight(.semibold))
        if !blank(r.description_) { Text(verbatim: r.description_) }
        let stopped = r.status != "active"
        Text(verbatim: stopped ? (RoutineStatus.shared.stoppedReason(lastRunError: r.lastRunError) ?? routineStatusText(r.status)) : routineStatusText(r.status))
            .font(.footnote)
            .foregroundStyle(stopped && r.status != "completed" ? Color.red : .secondary)
            .accessibilityIdentifier("agents.routine.status")
        if r.status == "completed" { Text("kernel.agentForms.completedBanner").font(.footnote) }
        if canWrite && r.canWrite {
            Toggle(isOn: Binding(get: { r.enabled }, set: { model.setEnabled($0) })) {
                Text(r.enabled ? "kernel.agents.on" : "kernel.agents.off")
            }
            .disabled(model.busy || r.status == "completed")
            .accessibilityIdentifier("agents.routine.switch")
            let blocker: LocalizedStringKey? = r.status == "completed" ? "kernel.agentForms.runNowCompleted"
                : !r.enabled ? "kernel.agentForms.runNowOff" : r.status != "active" ? "kernel.agentForms.runNowPaused" : nil
            PrimaryButton(title: model.running ? "kernel.agentForms.queuing" : "kernel.agentForms.runNow", systemImage: typeSize.isAccessibilitySize ? nil : "play.fill", id: "agents.routine.runNow", fullWidth: true) {
                model.runNow()
            }
            .disabled(blocker != nil || model.running)
            if let blocker { Text(blocker).font(.footnote).foregroundStyle(.secondary) }
            let icons = !typeSize.isAccessibilitySize
            (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))) {
                SecondaryButton(title: "kernel.agentForms.edit", systemImage: icons ? "pencil" : nil, id: "agents.routine.edit", fullWidth: !icons) {
                    app.push(.agentRoutineForm(agentId: model.agentId ?? r.ownerAgentId ?? "", routineId: r.id))
                }
                SecondaryButton(title: "kernel.agentForms.delete", systemImage: icons ? "trash" : nil, id: "agents.routine.delete", fullWidth: !icons) { deleting = true }
                    .disabled(model.busy)
            }
        }
        if let t = r.outputThreadId {
            Button("kernel.agentForms.openOutputThread") { app.openThread(t) }.accessibilityIdentifier("agents.routine.outputThread")
        }
    }

    @ViewBuilder
    private var runs: some View {
        if let list = model.runs.value {
            if list.isEmpty { Text("kernel.agentForms.noRuns").foregroundStyle(.secondary).accessibilityIdentifier("agents.routine.runsEmpty") }
            let now = agentsNowMs()
            ForEach(list, id: \.id) { run in
                Button {
                    app.push(.agentRun(routineId: model.routineId, runId: run.id, title: runStatusText(run.status)))
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        if let t = run.triggerLabel { Text(verbatim: t).font(.caption).foregroundStyle(.secondary) }
                        Text(verbatim: runStatusText(run.status)).foregroundStyle(.primary)
                        if let s = run.summary ?? run.error { Text(verbatim: s).font(.subheadline).foregroundStyle(.secondary).lineLimit(3) }
                        if let at = relativeIso(run.ranAt, now: now) { Text(verbatim: at).font(.caption).foregroundStyle(.secondary) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!run.hasTranscript)
                .accessibilityIdentifier("agents.run.\(run.id)")
            }
            if model.hasMore {
                if model.olderFailed { Text("kernel.agentForms.olderRunsFailed").foregroundStyle(.red) }
                Button("kernel.agentForms.olderRuns") { model.loadOlder() }
                    .disabled(model.loadingOlder)
                    .accessibilityIdentifier("agents.routine.olderRuns")
            }
        } else if let p = model.runs.problem {
            AgentProblemView(problem: p) { model.retry() }
        } else {
            SkeletonRows(id: "agents.runs.loading", rows: 3)
        }
    }
}

/// One run's transcript: its messages in order (agents' messages read as the agent's).
struct RunScreen: View {
    let session: AgentsSession
    let title: String
    @State private var model: RunModel

    init(session: AgentsSession, routineId: String, runId: String, title: String) {
        self.session = session
        self.title = title
        _model = State(initialValue: RunModel(session: session, routineId: routineId, runId: runId))
    }

    var body: some View {
        content
            .navigationTitle(Text(verbatim: title))
            .navigationBarTitleDisplayMode(.inline)
            .agentsChrome(session)
            .task { await model.start() }
            .agentsScreen("agents.run")
    }

    @ViewBuilder
    private var content: some View {
        if let t = model.transcript.value {
            if t.messages.isEmpty {
                EmptyState(title: "kernel.agentForms.runNoTranscript", systemImage: "text.bubble", id: "agents.run.empty")
            } else {
                List {
                    Section {
                        Text(verbatim: runStatusText(t.run.status)).font(.headline)
                        if let e = t.run.error { Text(verbatim: e).foregroundStyle(.red) }
                    }
                    Section {
                        ForEach(t.messages, id: \.id) { m in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: m.authorName.map(agentName) ?? m.authorType).font(.caption.weight(.semibold)).foregroundStyle(LiaisonColor.accent)
                                Text(verbatim: m.content ?? "").textSelection(.enabled)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
                .listStyle(.insetGrouped)
            }
        } else if model.transcript.problem != nil {
            ErrorState(title: "kernel.agentForms.runTranscriptFailed", id: "agents.tab.failed") { Task { await model.start() } }
        } else {
            SkeletonRows(id: "agents.run.loading", rows: 5)
        }
    }
}

// ---- routine form --------------------------------------------------------------------------

private func routineProblemText(_ p: RoutineProblem) -> String {
    switch p {
    case .name: AT.text("kernel.agentForms.nameInvalid")
    case .prompt: AT.text("kernel.agentForms.promptRequired")
    case .schedule: AT.text("kernel.agentForms.cronExpression")
    case .time: AT.text("kernel.agentForms.dateInvalid")
    case .event: AT.text("kernel.agentForms.eventRequired")
    default: AT.text("kernel.agentForms.descriptionRequired")
    }
}

/// Chips: one choice among a few, as the web's segmented pickers.
private struct Chips<T: Hashable>: View {
    let options: [(T, String)]
    let selected: T?
    let id: String
    let pick: (T) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(options, id: \.0) { value, label in
                    let on = value == selected
                    Button { pick(value) } label: {
                        Text(verbatim: label)
                            .font(.subheadline)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(Capsule().fill(on ? LiaisonColor.accent.opacity(0.18) : Color.secondary.opacity(0.1)))
                            .foregroundStyle(on ? LiaisonColor.accent : .primary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? [.isSelected] : [])
                    .accessibilityIdentifier("\(id).\(label)")
                }
            }
        }
    }
}

/// New / Edit routine as a pushed full screen (cognitive work, never a popup): name, description,
/// instructions, trigger (schedule presets, once, an event), scopes, approver, model and
/// reasoning. Save sends exactly the form.
struct RoutineFormScreen: View {
    let session: AgentsSession
    @State private var model: RoutineFormModel
    @State private var eventQuery = ""
    @State private var scopeQuery = ""
    @Environment(\.dismiss) private var dismiss

    init(session: AgentsSession, agentId: String, routineId: String?) {
        self.session = session
        _model = State(initialValue: RoutineFormModel(session: session, agentId: agentId, routineId: routineId))
    }

    private var isNew: Bool { model.routineId == nil }

    private func bind<V>(_ path: WritableKeyPath<RoutineForm, V>) -> Binding<V> {
        Binding(get: { model.draft[keyPath: path] }, set: { var d = model.draft; d[keyPath: path] = $0; model.edit(d) })
    }

    var body: some View {
        content
            .navigationTitle(isNew ? "kernel.agents.newRoutine" : "kernel.agentForms.edit")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.saving ? "kernel.agentForms.savingEllipsis" : isNew ? "kernel.agentForms.createRoutine" : "kernel.agents.save") {
                        model.save { _ in dismiss() }
                    }
                    .disabled(model.saving || model.loading)
                    .accessibilityIdentifier("agents.form.save")
                }
            }
            .agentsChrome(session)
            .task { await model.start() }
            .agentsScreen("agents.form")
    }

    @ViewBuilder
    private var content: some View {
        if model.loading {
            SkeletonRows(id: "agents.form.loading", rows: 5)
        } else if model.problem != nil {
            EmptyState(title: "kernel.agentForms.routineNotFound", systemImage: "questionmark.circle", id: "agents.tab.failed")
        } else {
            form
        }
    }

    private var form: some View {
        let d = model.draft
        return Form {
            FormErrors(lines: model.shown.map(routineProblemText))
            Section {
                TextField("kernel.agentUi.routineNamePlaceholder", text: bind(\.name))
                    .accessibilityIdentifier("agents.form.name")
                TextField("kernel.agents.fieldDescription", text: bind(\.description), axis: .vertical)
                    .accessibilityIdentifier("agents.form.description")
            } header: { Text("kernel.agents.fieldName") }
            Section("kernel.agentForms.prompt") {
                TextField("kernel.agentForms.routinePromptPlaceholder", text: bind(\.prompt), axis: .vertical)
                    .lineLimit(4...12)
                    .accessibilityIdentifier("agents.form.prompt")
            }
            Section("kernel.agentForms.trigger") {
                Chips(
                    options: [(RoutineTrigger.schedule, AT.text("kernel.agentForms.recurring")), (.once, AT.text("kernel.agentForms.oneShot")), (.event, AT.text("kernel.agentForms.onEvent"))],
                    selected: d.trigger, id: "agents.form.trigger"
                ) { t in var n = model.draft; n.trigger = t; model.edit(n) }
                switch d.trigger {
                case .schedule: schedule(d)
                case .once:
                    DatePicker("kernel.agentForms.runOnceAt", selection: Binding(get: { onceDate(d.runAt) }, set: { date in
                        var n = model.draft
                        n.runAt = ISO8601DateFormatter().string(from: date)
                        model.edit(n)
                    }), in: Date()...)
                    .accessibilityIdentifier("agents.form.runAt")
                    Text("kernel.agentForms.oneShotHint").font(.footnote).foregroundStyle(.secondary)
                case .event: eventPicker(d)
                }
            }
            Section("kernel.agentForms.scopes") { scopes(d) }
            Section("kernel.agentForms.approver") {
                Chips(
                    options: [("default", AT.text("kernel.agentForms.approverDefault")), ("owner", AT.text("kernel.agentForms.approverOwner"))],
                    selected: d.approver == "owner" ? "owner" : "default", id: "agents.form.approver"
                ) { a in var n = model.draft; n.approver = a; model.edit(n) }
            }
            Section {
                ModelPicker(current: d.modelId, options: model.models, label: "kernel.agentForms.agentModel", id: "agents.form.model") { m in
                    var n = model.draft
                    n.modelId = m
                    n.reasoning = nil
                    model.edit(n)
                }
                let levels = model.models.first { $0.id == d.modelId }?.levels ?? []
                if !levels.isEmpty {
                    Text("kernel.agentForms.reasoning").font(.subheadline)
                    Chips(options: levels.map { ($0, reasoningLabel($0)) }, selected: d.reasoning, id: "agents.form.reasoning") { l in
                        var n = model.draft
                        n.reasoning = n.reasoning == l ? nil : l
                        model.edit(n)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func schedule(_ d: RoutineForm) -> some View {
        Chips(
            options: [
                (SchedulePreset.daily, AT.text("kernel.agentForms.presetDaily")), (.weekdays, AT.text("kernel.agentForms.presetWeekdays")),
                (.weekly, AT.text("kernel.agentForms.presetWeekly")), (.monthly, AT.text("kernel.agentForms.presetMonthly")),
                (.custom, AT.text("kernel.agentForms.presetCustom")),
            ],
            selected: d.preset, id: "agents.form.preset"
        ) { p in var n = model.draft; n.preset = p; model.edit(n) }
        if d.preset == .custom {
            TextField("kernel.agentForms.cronExpression", text: bind(\.customCron))
                .font(.body.monospaced())
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityIdentifier("agents.form.cron")
        } else {
            DatePicker("kernel.agentUi.at", selection: Binding(get: { timeDate(d.time) }, set: { date in
                let c = Calendar.current.dateComponents([.hour, .minute], from: date)
                var n = model.draft
                n.time = String(format: "%02d:%02d", c.hour ?? 9, c.minute ?? 0)
                model.edit(n)
            }), displayedComponents: .hourAndMinute)
            .accessibilityIdentifier("agents.form.time")
        }
        if d.preset == .weekly {
            Chips(
                options: [(1, "kernel.agentForms.dayMon"), (2, "kernel.agentForms.dayTue"), (3, "kernel.agentForms.dayWed"), (4, "kernel.agentForms.dayThu"),
                          (5, "kernel.agentForms.dayFri"), (6, "kernel.agentForms.daySat"), (0, "kernel.agentForms.daySun")].map { ($0.0, AT.text($0.1)) },
                selected: d.dayOfWeek, id: "agents.form.day"
            ) { day in var n = model.draft; n.dayOfWeek = day; model.edit(n) }
        }
        Text(verbatim: d.timezone).font(.footnote).foregroundStyle(.secondary)
    }

    @ViewBuilder
    private func eventPicker(_ d: RoutineForm) -> some View {
        if !blank(d.event) { Text(verbatim: AT.format("kernel.agentForms.runsWhen", RoutineSchedule.shared.eventLabel(event: d.event))) }
        TextField("kernel.agentForms.eventSearchPlaceholder", text: $eventQuery)
            .textInputAutocapitalization(.never)
            .accessibilityIdentifier("agents.form.eventSearch")
        let q = eventQuery.trimmingCharacters(in: .whitespaces).lowercased()
        let matches = model.events.filter {
            q.isEmpty || $0.event.lowercased().contains(q) || RoutineSchedule.shared.eventLabel(event: $0.event).lowercased().contains(q)
        }
        let groups = Dictionary(grouping: matches, by: \.app).sorted { $0.key < $1.key }.prefix(8)
        if groups.isEmpty { Text("kernel.agentForms.eventNoneFound").font(.footnote) }
        ForEach(Array(groups), id: \.key) { app, list in
            Text(verbatim: app).font(.caption.weight(.semibold)).foregroundStyle(LiaisonColor.accent)
            ForEach(list.prefix(12), id: \.event) { e in
                Button { var n = model.draft; n.event = e.event; model.edit(n) } label: {
                    HStack {
                        Text(verbatim: RoutineSchedule.shared.eventLabel(event: e.event)).foregroundStyle(.primary)
                        Spacer()
                        if d.event == e.event { Image(systemName: "checkmark").foregroundStyle(LiaisonColor.accent) }
                    }
                }
                .accessibilityIdentifier("agents.form.event.\(e.event)")
            }
        }
        Text("kernel.agentForms.eventHint").font(.footnote).foregroundStyle(.secondary)
    }

    @ViewBuilder
    private func scopes(_ d: RoutineForm) -> some View {
        Text("kernel.agentForms.scopesHint").font(.footnote).foregroundStyle(.secondary)
        if d.scopes.isEmpty { Text("kernel.agentForms.scopesEmpty").font(.footnote) }
        ForEach(d.scopes, id: \.self) { s in
            HStack {
                Text(verbatim: s).font(.footnote.monospaced())
                Spacer()
                Button {
                    var n = model.draft
                    n.scopes.removeAll { $0 == s }
                    model.edit(n)
                } label: { Image(systemName: "minus.circle.fill").foregroundStyle(.red) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(verbatim: AT.format("kernel.agentForms.scopeRemove", s)))
                    .accessibilityIdentifier("agents.form.scope.\(s)")
            }
        }
        TextField("kernel.agentForms.scopeAddPlaceholder", text: $scopeQuery)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .accessibilityIdentifier("agents.form.scopeSearch")
        let q = scopeQuery.trimmingCharacters(in: .whitespaces).lowercased()
        if !q.isEmpty {
            let matches = model.scopeOptions.map(\.scope).filter { !d.scopes.contains($0) && $0.lowercased().contains(q) }.prefix(20)
            if matches.isEmpty { Text("kernel.agentForms.scopesNoneToAdd").font(.footnote).foregroundStyle(.secondary) }
            ForEach(Array(matches), id: \.self) { m in
                Button {
                    var n = model.draft
                    n.scopes.append(m)
                    model.edit(n)
                    scopeQuery = ""
                } label: { Label { Text(verbatim: m).font(.footnote.monospaced()) } icon: { Image(systemName: "plus") } }
                    .accessibilityIdentifier("agents.form.addScope.\(m)")
            }
        }
    }

    private func timeDate(_ hhmm: String) -> Date {
        var c = DateComponents()
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        c.hour = parts.first ?? 9
        c.minute = parts.count > 1 ? parts[1] : 0
        return Calendar.current.date(from: c) ?? Date()
    }

    private func onceDate(_ iso: String) -> Date {
        if let ms = RoutineSchedule.shared.parseInstant(iso: iso) { return Date(timeIntervalSince1970: Double(ms.int64Value) / 1000) }
        return Date().addingTimeInterval(3600)
    }
}

func reasoningLabel(_ level: String) -> String {
    switch level {
    case "off": AT.text("kernel.reasoningOff")
    case "low": AT.text("kernel.reasoningLow")
    case "medium": AT.text("kernel.reasoningMedium")
    default: AT.text("kernel.reasoningHigh")
    }
}

/// A model picker: Auto first, then the served models; the current one kept when no longer served.
struct ModelPicker: View {
    let current: String?
    let options: [ModelOption]
    let label: LocalizedStringKey
    let id: String
    let pick: (String?) -> Void

    var body: some View {
        Menu {
            Button("kernel.agents.modelAuto") { pick(nil) }
            ForEach(options, id: \.id) { m in Button { pick(m.id) } label: { Text(verbatim: m.name) } }
        } label: {
            LabeledContent(label) {
                Text(verbatim: modelLabel(ModelChoiceCompanion.shared.of(stored: current, options: options))).foregroundStyle(.secondary)
            }
        }
        .accessibilityIdentifier(id)
    }
}

// ---- skills --------------------------------------------------------------------------------

/// A skill: its body; an agent's own edit, fork and delete (when it may); an app skill's on/off.
struct SkillScreen: View {
    let app: AppModel
    let session: AgentsSession
    @State private var model: SkillModel
    @State private var deleting = false
    @State private var canToggle = false
    @State private var appeared = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    init(app: AppModel, session: AgentsSession, agentId: String, key: String) {
        self.app = app
        self.session = session
        _model = State(initialValue: SkillModel(session: session, agentId: agentId, key: key))
    }

    var body: some View {
        content
            .navigationTitle(Text(verbatim: model.row.value?.skill.name ?? AT.text("kernel.agents.tabSkills")))
            .navigationBarTitleDisplayMode(.inline)
            .agentsChrome(session, stale: model.row.stale)
            .task {
                canToggle = (await session.service.scopes()).contains { TokenScopes.shared.granted(scope: AgentAccess.companion.SKILLS_WRITE, granted: [$0]) }
                await model.start()
            }
            .onAppear {
                if appeared { model.retry() }
                appeared = true
            }
            .confirmationDialog(
                Text(verbatim: AT.format("native.agents.deleteSkillTitle", model.row.value?.skill.name ?? "")), isPresented: $deleting, titleVisibility: .visible
            ) {
                Button("kernel.agentForms.delete", role: .destructive) { model.delete { dismiss() } }.accessibilityIdentifier("agents.confirm.ok")
                Button("kernel.agents.cancel", role: .cancel) {}
            }
            .agentsScreen("agents.skill")
    }

    @ViewBuilder
    private var content: some View {
        if let row = model.row.value {
            List {
                Section {
                    Text(verbatim: row.skill.description_)
                    if let d = row.skill.domain { Text(verbatim: d).font(.caption).foregroundStyle(.secondary) }
                    if row.isApp {
                        if canToggle {
                            Toggle(isOn: Binding(get: { row.appEnabled }, set: { _ in model.toggle() })) { Text(verbatim: row.skill.appName ?? "") }
                                .disabled(model.busy)
                                .accessibilityIdentifier("agents.skill.toggle")
                        } else {
                            Text(verbatim: row.skill.appName ?? "").font(.subheadline)
                        }
                    } else if row.skill.canWrite {
                        (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))) {
                            SecondaryButton(title: "kernel.agentForms.edit", id: "agents.skill.edit") {
                                if let id = row.skill.id { app.push(.agentSkillForm(agentId: model.agentId, skillId: id)) }
                            }
                            SecondaryButton(title: "kernel.agentForms.fork", id: "agents.skill.fork") {
                                model.fork { newId in app.push(.agentSkillForm(agentId: model.agentId, skillId: newId)) }
                            }
                            .disabled(model.busy)
                            SecondaryButton(title: "kernel.agentForms.delete", id: "agents.skill.delete") { deleting = true }.disabled(model.busy)
                        }
                    }
                }
                Section("kernel.agentForms.skillBodyLabel") {
                    Text(verbatim: model.appSkill?.body ?? row.skill.body).font(.footnote).textSelection(.enabled)
                }
            }
            .listStyle(.insetGrouped)
        } else if let p = model.row.problem {
            if p == .gone {
                EmptyState(title: "kernel.agentForms.skillNotFound", systemImage: "questionmark.circle", id: "agents.tab.failed")
            } else {
                AgentProblemView(problem: p) { model.retry() }
            }
        } else {
            SkeletonRows(id: "agents.skill.loading", rows: 4)
        }
    }
}

private func skillProblemText(_ p: SkillProblem) -> String {
    switch p {
    case .incomplete: AT.text("kernel.agents.skillIncomplete")
    case .name: AT.text("kernel.agentForms.nameInvalid")
    case .domain: AT.text("kernel.agentForms.domainInvalid")
    case .descriptionTooLong: AT.text("kernel.agentForms.descriptionRequired")
    }
}

/// New / Edit skill, a pushed full screen: name, description, body, domain.
struct SkillFormScreen: View {
    let session: AgentsSession
    @State private var model: SkillFormModel
    @Environment(\.dismiss) private var dismiss

    init(session: AgentsSession, agentId: String, skillId: String?) {
        self.session = session
        _model = State(initialValue: SkillFormModel(session: session, agentId: agentId, skillId: skillId))
    }

    private var isNew: Bool { model.skillId == nil }

    private func bind(_ path: WritableKeyPath<SkillForm, String>) -> Binding<String> {
        Binding(get: { model.draft[keyPath: path] }, set: { var d = model.draft; d[keyPath: path] = $0; model.edit(d) })
    }

    var body: some View {
        content
            .navigationTitle(isNew ? "kernel.agents.newSkill" : "kernel.agentForms.edit")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.saving ? "kernel.agentForms.savingEllipsis" : isNew ? "kernel.agentForms.createSkill" : "kernel.agents.save") {
                        model.save { _ in dismiss() }
                    }
                    .disabled(model.saving || model.loading)
                    .accessibilityIdentifier("agents.form.save")
                }
            }
            .agentsChrome(session)
            .task { await model.start() }
            .agentsScreen("agents.form")
    }

    @ViewBuilder
    private var content: some View {
        if model.loading {
            SkeletonRows(id: "agents.form.loading", rows: 4)
        } else if model.problem != nil {
            EmptyState(title: "kernel.agentForms.skillNotFound", systemImage: "questionmark.circle", id: "agents.tab.failed")
        } else {
            Form {
                FormErrors(lines: model.shown.map(skillProblemText))
                Section("kernel.agents.fieldName") {
                    TextField("kernel.agentUi.skillNamePlaceholder", text: bind(\.name))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("agents.form.name")
                }
                Section("kernel.agents.fieldDescription") {
                    TextField("kernel.agentForms.skillDescriptionPlaceholder", text: bind(\.description), axis: .vertical)
                        .accessibilityIdentifier("agents.form.description")
                }
                Section {
                    TextField("kernel.agentUi.skillDomainPlaceholder", text: bind(\.domain))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("agents.form.domain")
                } header: { Text("kernel.agentForms.skillDomain") } footer: { Text("kernel.agentForms.skillDomainHint") }
                Section("kernel.agentForms.skillBodyLabel") {
                    TextField("kernel.agentForms.skillBodyLabel", text: bind(\.body), axis: .vertical)
                        .lineLimit(8...30)
                        .accessibilityIdentifier("agents.form.body")
                }
            }
        }
    }
}

// ---- memory --------------------------------------------------------------------------------

/// A memory file: read; edit (a summary stays read-only); forget its conversation; delete a typed memory.
struct MemoryFileScreen: View {
    let session: AgentsSession
    let agentDisplay: String
    @State private var model: MemoryFileModel
    @State private var canWrite = false
    @State private var forgetting = false
    @State private var deleting = false
    @Environment(\.dismiss) private var dismiss

    init(session: AgentsSession, agentId: String, path: String, agentName: String) {
        self.session = session
        agentDisplay = agentName
        _model = State(initialValue: MemoryFileModel(session: session, agentId: agentId, path: path))
    }

    private var fileName: String { String(model.path.split(separator: "/").last ?? Substring(model.path)) }

    var body: some View {
        content
            .navigationTitle(Text(verbatim: fileName))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if canWrite && model.editable && model.file.value != nil {
                    if model.editing {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("kernel.agents.cancel") { model.cancelEditing() }.accessibilityIdentifier("agents.memoryFile.cancel")
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            Button(model.saving ? "kernel.agentMemorySaving" : "kernel.agentMemorySave") { model.save() }
                                .disabled(model.saving)
                                .accessibilityIdentifier("agents.memoryFile.save")
                        }
                    } else {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("kernel.agentMemoryEdit") { model.startEditing() }.accessibilityIdentifier("agents.memoryFile.edit")
                        }
                    }
                }
            }
            .navigationBarBackButtonHidden(model.editing)
            .agentsChrome(session)
            .task {
                canWrite = (await session.service.scopes()).contains { TokenScopes.shared.granted(scope: AgentAccess.companion.MEMORY_WRITE, granted: [$0]) }
                await model.start()
            }
            .confirmationDialog(Text("kernel.agentMemoryForget"), isPresented: $forgetting, titleVisibility: .visible) {
                Button("kernel.agentMemoryForgetConfirm", role: .destructive) { model.forget { dismiss() } }.accessibilityIdentifier("agents.confirm.ok")
                Button("kernel.agents.cancel", role: .cancel) {}
            } message: {
                Text(verbatim: AT.format("kernel.agentMemoryForgetConfirmBody", agentName(agentDisplay)))
            }
            .confirmationDialog(
                Text(verbatim: AT.format("native.agents.deleteMemoryTitle", fileName.replacingOccurrences(of: ".md", with: ""))),
                isPresented: $deleting, titleVisibility: .visible
            ) {
                Button("kernel.agentForms.delete", role: .destructive) { model.delete { dismiss() } }.accessibilityIdentifier("agents.confirm.ok")
                Button("kernel.agents.cancel", role: .cancel) {}
            }
            .agentsScreen("agents.memoryFile")
    }

    @ViewBuilder
    private var content: some View {
        if let f = model.file.value {
            List {
                Section {
                    Text(verbatim: model.path).font(.caption).foregroundStyle(.secondary)
                    if !model.editable { Text("kernel.agentMemoryReadOnly").font(.footnote) }
                    if model.editing {
                        TextEditor(text: Binding(get: { model.text }, set: { model.text = $0 }))
                            .frame(minHeight: 240)
                            .font(.body.monospaced())
                            .accessibilityIdentifier("agents.memoryFile.text")
                    } else {
                        Text(verbatim: f.content).textSelection(.enabled)
                    }
                }
                if canWrite && (model.threadHandle != nil || model.typedEntry != nil) {
                    Section {
                        if model.threadHandle != nil {
                            Button("kernel.agentMemoryForget", role: .destructive) { forgetting = true }
                                .disabled(model.busy)
                                .accessibilityIdentifier("agents.memoryFile.forget")
                        }
                        if model.typedEntry != nil {
                            Button("kernel.agentForms.memoryDelete", role: .destructive) { deleting = true }
                                .disabled(model.busy)
                                .accessibilityIdentifier("agents.memoryFile.delete")
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
        } else if let p = model.file.problem {
            if p == .noAccess {
                EmptyState(title: "kernel.agentProfileMemoryDenied", systemImage: "lock", id: "agents.tab.noAccess")
            } else {
                ErrorState(title: "kernel.agentMemoryLoadFailed", id: "agents.tab.failed") { Task { await model.start() } }
            }
        } else {
            SkeletonRows(id: "agents.memoryFile.loading", rows: 5)
        }
    }
}

/// New memory, a pushed screen: type, slug name, one-line description, content.
struct MemoryFormScreen: View {
    let session: AgentsSession
    @State private var model: MemoryFormModel
    @Environment(\.dismiss) private var dismiss

    init(session: AgentsSession) {
        self.session = session
        _model = State(initialValue: MemoryFormModel(session: session))
    }

    private func bind(_ path: WritableKeyPath<MemoryForm, String>) -> Binding<String> {
        Binding(get: { model.draft[keyPath: path] }, set: { model.draft[keyPath: path] = $0 })
    }

    private func problemText(_ p: MemoryProblem) -> String {
        switch p {
        case .name: AT.text("kernel.agentForms.memoryNameInvalid")
        case .incomplete: AT.text("kernel.agentForms.memoryContentRequired")
        case .tooLong: AT.text("kernel.agentForms.memoryDescriptionRequired")
        }
    }

    var body: some View {
        Form {
            FormErrors(lines: model.shown ? model.draft.core.problems().map(problemText) : [])
            Section {
                Chips(
                    options: [ListMemoriesDataItemType.user, .feedback, .project, .reference].map { ($0, $0.wire) },
                    selected: model.draft.type, id: "agents.form.type"
                ) { model.draft.type = $0 }
            }
            Section("kernel.agentForms.memoryNameSlug") {
                TextField("kernel.agentUi.memoryNamePlaceholder", text: bind(\.name))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("agents.form.name")
            }
            Section("kernel.agentForms.memoryDescriptionHook") {
                TextField("kernel.agentForms.memoryDescriptionExample", text: bind(\.description), axis: .vertical)
                    .accessibilityIdentifier("agents.form.description")
            }
            Section("kernel.agentForms.memoryContent") {
                TextField("kernel.agentForms.memoryContent", text: bind(\.content), axis: .vertical)
                    .lineLimit(6...30)
                    .accessibilityIdentifier("agents.form.body")
            }
        }
        .navigationTitle("kernel.agentForms.memoryNew")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(model.saving ? "kernel.agentForms.savingEllipsis" : "kernel.agents.create") { model.save { dismiss() } }
                    .disabled(model.saving)
                    .accessibilityIdentifier("agents.form.save")
            }
        }
        .agentsChrome(session)
        .agentsScreen("agents.form")
    }
}

// ---- new agent -----------------------------------------------------------------------------

/// New agent (admins): name, handle (fixed after creation), purpose, instructions.
struct NewAgentScreen: View {
    let app: AppModel
    let session: AgentsSession
    @State private var model: NewAgentModel

    init(app: AppModel, session: AgentsSession) {
        self.app = app
        self.session = session
        _model = State(initialValue: NewAgentModel(session: session))
    }

    private func bind(_ path: WritableKeyPath<NewAgentForm, String>) -> Binding<String> {
        Binding(get: { model.draft[keyPath: path] }, set: { model.draft[keyPath: path] = $0 })
    }

    var body: some View {
        let d = model.draft.core
        Form {
            Section("kernel.agents.fieldName") {
                TextField("kernel.agents.fieldName", text: bind(\.displayName)).accessibilityIdentifier("agents.form.name")
                if model.shown && blank(model.draft.displayName) { Text("kernel.agents.skillIncomplete").font(.footnote).foregroundStyle(.red) }
            }
            Section {
                HStack(spacing: 2) {
                    Text(verbatim: "@").foregroundStyle(.secondary)
                    TextField("kernel.agents.fieldHandle", text: bind(\.handle))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("agents.form.handle")
                }
            } header: { Text("kernel.agents.fieldHandle") } footer: {
                Text(model.handleTaken ? "native.agents.handleTaken" : "kernel.agents.handleHint")
                    .foregroundStyle(model.handleTaken || (model.shown && !d.handleValid) ? Color.red : .secondary)
            }
            Section {
                TextField("kernel.agents.purpose", text: bind(\.purpose), axis: .vertical).accessibilityIdentifier("agents.form.purpose")
            } header: { Text("kernel.agents.purpose") } footer: { Text("kernel.agents.purposeHint") }
            Section("kernel.agents.fieldInstructions") {
                TextField("kernel.agents.fieldInstructions", text: bind(\.instructions), axis: .vertical)
                    .lineLimit(4...20)
                    .accessibilityIdentifier("agents.form.instructions")
            }
        }
        .navigationTitle("kernel.agents.newAgent")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(model.saving ? "kernel.agentForms.savingEllipsis" : "kernel.agents.create") {
                    model.create { handle in
                        app.popTo(.agentsDirectory)
                        app.push(.agent(handle: handle, tab: nil))
                    }
                }
                .disabled(model.saving)
                .accessibilityIdentifier("agents.form.save")
            }
        }
        .agentsChrome(session)
        .agentsScreen("agents.form")
    }
}
