// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// A trimmed-blank test.
private func blank(_ s: String?) -> Bool { (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

/// The `@`-less handle a route carries.
func bareHandle(_ handle: String) -> String { handle.hasPrefix("@") ? String(handle.dropFirst()) : handle }

// ---- directory -------------------------------------------------------------------------------

/// The agents directory and switcher: every agent, and a search across agents, skills, routines and memory.
struct AgentsDirectoryScreen: View {
    let app: AppModel
    let session: AgentsSession
    @State private var model: AgentsDirectoryModel

    init(app: AppModel, session: AgentsSession) {
        self.app = app
        self.session = session
        _model = State(initialValue: AgentsDirectoryModel(session: session))
    }

    var body: some View {
        List {
            Section {
                TextField("kernel.agents.searchPlaceholder", text: Binding(get: { model.query }, set: { model.setQuery($0) }))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("agents.directory.search")
            }
            content
        }
        .listStyle(.insetGrouped)
        .navigationTitle("kernel.nav.agents")
        .toolbar {
            if model.canCreate {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { app.select(.newAgent, in: .agentsDirectory, on: app.selectedTab) } label: { Label("kernel.agents.newAgent", systemImage: "plus") }
                        .accessibilityIdentifier("agents.directory.new")
                }
            }
        }
        .agentsChrome(session, stale: model.agents.stale)
        .task { await model.start() }
        .agentsScreen("agents.directory")
    }

    @ViewBuilder
    private var content: some View {
        let searching = !blank(model.query)
        if searching && model.searchFailed {
            Section { Text("native.agents.tabFailed").foregroundStyle(.secondary) }
        } else if searching, let r = model.results {
            if r.agents.isEmpty && r.skills.isEmpty && r.routines.isEmpty && r.memories.isEmpty {
                Section { Text("kernel.agents.searchEmpty").foregroundStyle(.secondary).accessibilityIdentifier("agents.directory.searchEmpty") }
            }
            if !r.agents.isEmpty {
                Section("kernel.agents.searchGroupAgents") {
                    ForEach(r.agents, id: \.agentId) { a in
                        row(agentName(a.displayName), a.handle, id: "agents.search.agent.\(a.agentId)") { open(a.handle) }
                    }
                }
            }
            if !r.skills.isEmpty {
                Section("kernel.agents.searchGroupSkills") {
                    ForEach(r.skills, id: \.id) { s in
                        row(s.name, "\(s.description_) · \(agentName(s.agentName))", id: "agents.search.skill.\(s.id)") { open(s.agentHandle) }
                    }
                }
            }
            if !r.routines.isEmpty {
                Section("kernel.agents.searchGroupRoutines") {
                    ForEach(r.routines, id: \.id) { s in
                        row(s.name, "\(s.description_) · \(agentName(s.agentName))", id: "agents.search.routine.\(s.id)") { open(s.agentHandle, tab: "routines") }
                    }
                }
            }
            if !r.memories.isEmpty {
                Section("kernel.agents.searchGroupMemory") {
                    ForEach(r.memories, id: \.path) { m in
                        row(m.name, "\(m.description_) · \(agentName(m.agentName))", id: "agents.search.memory.\(m.path)") { open(m.agentHandle, tab: "memory") }
                    }
                }
            }
        } else if let agents = model.agents.value {
            Section {
                ForEach(agents, id: \.id) { a in
                    Button { open(a.handle) } label: {
                        HStack(spacing: 12) {
                            AgentDisc(name: a.displayName, agentId: a.id, color: a.avatarColor?.int64Value)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: agentName(a.displayName)).font(.body).foregroundStyle(.primary)
                                Text(verbatim: a.handle).font(.caption).foregroundStyle(.secondary)
                                if !blank(a.purpose) { Text(verbatim: a.purpose).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("agents.directory.\(a.id)")
                }
            }
        } else if let p = model.agents.problem {
            AgentProblemView(problem: p, id: "agents.directory.failed") { model.retry() }
        } else {
            SkeletonRows(id: "agents.directory.loading")
        }
    }

    private func row(_ title: String, _ subtitle: String, id: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).foregroundStyle(.primary)
                Text(verbatim: subtitle).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }

    private func open(_ handle: String, tab: String? = nil) {
        app.select(.agent(handle: bareHandle(handle), tab: tab), in: .agentsDirectory, on: app.selectedTab)
    }
}

// ---- the page --------------------------------------------------------------------------------

/// One agent's page: the header (picture, name, kind, "{User}'s agent", where it runs, Message)
/// and the tabs the viewer may open, scrolling across; a tab without its right is absent.
struct AgentPageScreen: View {
    let app: AppModel
    let session: AgentsSession
    let askedTab: String?
    @State private var model: AgentPageModel
    @State private var appeared = false
    @State private var channelOptions: [ChannelOption]?
    @State private var templateSetup: ListRoutineTemplatesDataItem?
    @Environment(\.dynamicTypeSize) private var typeSize

    init(app: AppModel, session: AgentsSession, handle: String, tab: String?, now: @escaping () -> Int64 = agentsNowMs) {
        self.app = app
        self.session = session
        askedTab = tab
        _model = State(initialValue: AgentPageModel(session: session, handle: handle, now: now))
    }

    var body: some View {
        content
            .navigationTitle(Text(verbatim: model.page.value.map { agentName($0.detail.displayName) } ?? AT.text("kernel.nav.agent")))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { app.push(.agentsDirectory) } label: { Label("kernel.agents.searchPlaceholder", systemImage: "magnifyingglass") }
                        .accessibilityIdentifier("agents.switch")
                }
            }
            .agentsChrome(session, stale: model.page.stale)
            .task { await model.start(asked: SwiftAgents.shared.tab(path: askedTab)) }
            .onAppear {
                // Back from a pushed skill, routine or memory screen: the open tab reads again.
                if appeared { refreshTab() }
                appeared = true
            }
            .sheet(item: Binding(get: { channelOptions.map(ChannelPick.init) }, set: { channelOptions = $0?.options })) { pick in
                ChannelSheet(options: pick.options) { c in
                    channelOptions = nil
                    model.addToChannel(c)
                }
            }
            .sheet(item: $templateSetup) { t in
                TemplateSheet(template: t) { time in
                    templateSetup = nil
                    model.enableTemplate(t, time: time)
                }
            }
            .agentsScreen("agents.page")
    }

    private func refreshTab() {
        switch model.tab {
        case .skills: model.reloadSkills()
        case .routines: model.reloadRoutines()
        case .memory: model.reloadMemory()
        default: break
        }
    }

    @ViewBuilder
    private var content: some View {
        if let page = model.page.value, let access = model.access {
            List {
                Section { header(page, access) }
                Section { tabStrip(access) }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                switch model.tab {
                case .overview: OverviewTab(app: app, model: model, access: access) { channelOptions = $0 }
                case .skills: SkillsTab(app: app, model: model, access: access)
                case .routines: RoutinesTab(app: app, model: model, access: access) { templateSetup = $0 }
                case .memory: MemoryTab(app: app, model: model, access: access)
                case .knowledge: KnowledgeTab(app: app, model: model)
                case .activity: ActivityTab(app: app, model: model)
                case .settings: AgentSettingsTab(app: app, model: model, access: access)
                }
            }
            .listStyle(.insetGrouped)
        } else if let p = model.page.problem {
            switch p {
            case .gone, .noAccess:
                EmptyState(title: "kernel.agentProfileNotFound", systemImage: "questionmark.circle", id: "agents.page.gone")
            case .rateLimited: ErrorState(title: "kernel.agentProfileRateLimited", id: "agents.page.failed") { model.retry() }
            case .failed: ErrorState(title: "native.agents.loadFailed", id: "agents.page.failed") { model.retry() }
            }
        } else {
            SkeletonRows(id: "agents.page.loading")
        }
    }

    private func header(_ page: AgentPage, _ access: AgentAccess) -> some View {
        let d = page.detail
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { headerText(page, d); Spacer(minLength: 8); messageButton(access, fullWidth: false) }
            VStack(alignment: .leading, spacing: 12) { headerText(page, d); messageButton(access, fullWidth: true) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("agents.header")
    }

    private func headerText(_ page: AgentPage, _ d: GetAgentData) -> some View {
        HStack(spacing: 12) {
            AgentDisc(name: d.displayName, agentId: d.id, color: d.avatarColor?.int64Value, size: 48)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: agentName(d.displayName)).font(.headline).accessibilityAddTraits(.isHeader)
                if let kind = kindLabel(page.kind) {
                    Text(verbatim: "\(kind) · \(d.handle)").font(.caption).foregroundStyle(.secondary).accessibilityIdentifier("agents.header.kind")
                }
                Text(d.runsOn == .local ? "kernel.agents.runsOnLocal" : "kernel.agents.runsOnLiaison").font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func messageButton(_ access: AgentAccess, fullWidth: Bool) -> some View {
        if access.canCorrespond {
            SecondaryButton(title: "kernel.agents.message", systemImage: fullWidth ? nil : "bubble.left", id: "agents.message", fullWidth: fullWidth) {
                model.message { app.openThread($0) }
            }
            .disabled(model.busy.contains("message"))
        }
    }

    @ViewBuilder
    private func tabStrip(_ access: AgentAccess) -> some View {
        if typeSize.isAccessibilitySize {
            // At the largest text a strip of chips no longer fits: the tabs as one menu.
            Menu {
                ForEach(access.visibleTabs, id: \.self) { t in
                    Button { model.select(t) } label: {
                        if t == model.tab { Label { Text(verbatim: tabLabel(t)) } icon: { Image(systemName: "checkmark") } } else { Text(verbatim: tabLabel(t)) }
                    }
                    .accessibilityIdentifier("agents.tab.\(tabKey(t))")
                }
            } label: {
                HStack {
                    Text(verbatim: tabLabel(model.tab)).font(.headline)
                    Spacer()
                    Image(systemName: "chevron.up.chevron.down")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(RoundedRectangle(cornerRadius: 12).fill(Color.secondary.opacity(0.1)))
            }
            .accessibilityIdentifier("agents.tabs.menu")
        } else {
            chips(access)
        }
    }

    private func chips(_ access: AgentAccess) -> some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(access.visibleTabs, id: \.self) { t in
                        let selected = t == model.tab
                        Button { model.select(t) } label: {
                            Text(verbatim: tabLabel(t))
                                .font(.subheadline.weight(selected ? .semibold : .regular))
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(Capsule().fill(selected ? LiaisonColor.accent.opacity(0.18) : Color.secondary.opacity(0.1)))
                                .foregroundStyle(selected ? LiaisonColor.accent : .primary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? [.isSelected] : [])
                        .accessibilityIdentifier("agents.tab.\(tabKey(t))")
                        .id(t)
                    }
                }
                .padding(.horizontal, 4)
                .padding(.vertical, 4)
            }
            .onChange(of: model.tab) { _, t in withAnimation { proxy.scrollTo(t, anchor: .center) } }
        }
    }
}

private struct ChannelPick: Identifiable {
    let options: [ChannelOption]
    var id: Int { options.count }
}

/// Add to channel: the channels the person is in and the agent is not.
private struct ChannelSheet: View {
    let options: [ChannelOption]
    let pick: (ChannelOption) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if options.isEmpty { Text("native.agents.noChannels").foregroundStyle(.secondary) }
                ForEach(options, id: \.id) { c in
                    Button { pick(c) } label: { Text(verbatim: c.name) }.accessibilityIdentifier("agents.channels.\(c.id)")
                }
            }
            .navigationTitle("kernel.agents.addToChannel")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("kernel.agents.cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("agents.channels")
    }
}

/// An app template's setup: the time it runs (a recurring one), then Turn on.
private struct TemplateSheet: View {
    let template: ListRoutineTemplatesDataItem
    let turnOn: (String?) -> Void
    @State private var time = "09:00"
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(verbatim: template.description_)
                    if template.kind == "recurring" {
                        TextField("kernel.agents.templateSetupTime", text: $time)
                            .keyboardType(.numbersAndPunctuation)
                            .accessibilityIdentifier("agents.template.time")
                    }
                }
                Section {
                    PrimaryButton(title: "kernel.agents.templateSetupTurnOn", id: "agents.template.turnOn", fullWidth: true) {
                        turnOn(template.kind == "recurring" ? time.trimmingCharacters(in: .whitespaces) : nil)
                    }
                }
            }
            .navigationTitle(Text(verbatim: template.templateKey))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("kernel.agents.cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("agents.template.sheet")
    }
}

extension ListRoutineTemplatesDataItem: @retroactive Identifiable {
    public var id: String { "\(appName)/\(templateKey)" }
}

// ---- overview --------------------------------------------------------------------------------

private struct OverviewTab: View {
    let app: AppModel
    let model: AgentPageModel
    let access: AgentAccess
    let pickChannel: ([ChannelOption]) -> Void
    @State private var asking = false

    var body: some View {
        let d = model.page.value!.detail
        Section("kernel.agents.purpose") {
            Text(verbatim: blank(d.purpose) ? AT.text("kernel.agents.purposeEmpty") : d.purpose)
                .foregroundStyle(blank(d.purpose) ? .secondary : .primary)
                .accessibilityIdentifier("agents.overview.purpose")
        }
        Section("kernel.agents.charter") {
            Text(verbatim: AT.format("kernel.agents.charterBody", agentName(d.displayName))).font(.footnote).foregroundStyle(.secondary)
            Button(model.showInstructions ? "kernel.agents.hideInstructions" : "kernel.agents.showInstructions") { model.toggleInstructions() }
                .accessibilityIdentifier("agents.overview.showInstructions")
            if model.showInstructions {
                if let def = model.definition.value {
                    Text(verbatim: blank(def.systemPrompt) ? AT.text("kernel.agents.instructionsEmpty") : def.systemPrompt)
                        .font(.footnote)
                        .textSelection(.enabled)
                        .accessibilityIdentifier("agents.overview.instructions")
                } else if let p = model.definition.problem {
                    AgentProblemView(problem: p) { model.toggleInstructions(); model.toggleInstructions() }
                } else {
                    SkeletonRows(id: "agents.overview.instructions.loading", rows: 2)
                }
            }
        }
        Section("kernel.agents.capabilities") {
            if d.capabilityCategories.isEmpty {
                Text("kernel.agents.capabilitiesEmpty").foregroundStyle(.secondary)
            } else {
                ForEach(d.capabilityCategories, id: \.self) { Text(verbatim: capabilityText($0)) }
            }
        }
        Section("kernel.agents.channels") {
            if d.channels.isEmpty { Text("kernel.agents.channelsEmpty").foregroundStyle(.secondary) }
            ForEach(d.channels, id: \.id) { c in
                Button { app.openThread(c.id) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: c.name).foregroundStyle(.primary)
                        Text(verbatim: c.handle).font(.caption).foregroundStyle(.secondary)
                    }
                }
                .accessibilityIdentifier("agents.channel.\(c.id)")
            }
            if access.canAddToChannel {
                Button("kernel.agents.addToChannel", systemImage: "plus") {
                    guard !asking else { return }
                    asking = true
                    Task {
                        if let options = await model.channelOptions() { pickChannel(options) }
                        asking = false
                    }
                }
                .disabled(model.busy.contains("channel"))
                .accessibilityIdentifier("agents.overview.addToChannel")
            }
        }
        if let at = d.lastActivityAt {
            Section {
                Text(verbatim: AT.format("kernel.agents.lastActivity", relativeIso(at, now: model.nowMs) ?? at)).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }
}

// ---- skills ----------------------------------------------------------------------------------

private struct SkillsTab: View {
    let app: AppModel
    let model: AgentPageModel
    let access: AgentAccess

    var body: some View {
        if access.canCreateSkill, let id = model.agentId {
            Section {
                Button("kernel.agents.newSkill", systemImage: "plus") {
                    if model.session.isOffline { model.session.notify(.offline) } else { app.push(.agentSkillForm(agentId: id, skillId: nil)) }
                }
                .accessibilityIdentifier("agents.skills.new")
            }
        }
        if let snap = model.skills.value {
            let s = snap.sections
            if s.isEmpty {
                Section { Text("kernel.agents.skillsEmpty").foregroundStyle(.secondary).accessibilityIdentifier("agents.skills.empty") }
            } else {
                if !s.own.isEmpty {
                    Section(s.grouped ? AT.text("kernel.agents.groupAgentSkills") : "") {
                        ForEach(s.own, id: \.key) { r in skillRow(r) }
                    }
                }
                if !s.app.isEmpty {
                    Section(s.grouped ? AT.text("kernel.agents.groupAppSkills") : "") {
                        ForEach(s.app, id: \.key) { r in skillRow(r) }
                    }
                }
            }
        } else if let p = model.skills.problem {
            Section { AgentProblemView(problem: p) { model.retry() } }
        } else {
            Section { SkeletonRows(id: "agents.skills.loading", rows: 4) }
        }
    }

    private func skillRow(_ r: SkillRowView) -> some View {
        HStack {
            Button {
                if let id = model.agentId { app.push(.agentSkill(agentId: id, key: r.key)) }
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    if r.isApp, let a = r.skill.appName { Text(verbatim: a).font(.caption).foregroundStyle(.secondary) }
                    Text(verbatim: r.skill.name).foregroundStyle(.primary)
                    Text(verbatim: r.skill.description_).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("agents.skill.\(r.key)")
            if r.isApp && access.canToggleAppSkills {
                Toggle(isOn: Binding(get: { r.appEnabled }, set: { _ in model.toggleAppSkill(r) })) { Text(verbatim: r.skill.name) }
                    .labelsHidden()
                    .disabled(model.busy.contains("skill:\(r.key)"))
                    .accessibilityLabel(Text(verbatim: r.skill.name))
                    .accessibilityIdentifier("agents.skill.\(r.key).switch")
            }
        }
    }
}

// ---- routines --------------------------------------------------------------------------------

private struct RoutinesTab: View {
    let app: AppModel
    let model: AgentPageModel
    let access: AgentAccess
    let setUp: (ListRoutineTemplatesDataItem) -> Void

    var body: some View {
        if access.canCreateRoutine, let id = model.agentId {
            Section {
                Button("kernel.agents.newRoutine", systemImage: "plus") {
                    if model.session.isOffline { model.session.notify(.offline) } else { app.push(.agentRoutineForm(agentId: id, routineId: nil)) }
                }
                .accessibilityIdentifier("agents.routines.new")
            }
        }
        if let list = model.routines.value {
            if list.isEmpty {
                Section { Text("kernel.agents.routinesEmpty").foregroundStyle(.secondary).accessibilityIdentifier("agents.routines.empty") }
            } else {
                let now = model.nowMs
                ForEach(Array(SwiftAgents.shared.sections(routines: list, nowMs: now).enumerated()), id: \.offset) { _, section in
                    Section(section.group.map(groupLabel) ?? "") {
                        ForEach(section.rows, id: \.id) { r in RoutineRow(app: app, model: model, access: access, row: r, now: now) }
                    }
                }
            }
        } else if let p = model.routines.problem {
            Section { AgentProblemView(problem: p) { model.retry() } }
        } else {
            Section { SkeletonRows(id: "agents.routines.loading", rows: 4) }
        }
        if !model.templates.isEmpty {
            Section("kernel.agents.appTemplates") {
                ForEach(model.templates, id: \.id) { t in
                    Button { if !t.enabled { setUp(t) } } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: t.appName).font(.caption).foregroundStyle(.secondary)
                                Text(verbatim: t.templateKey).foregroundStyle(.primary)
                                Text(verbatim: t.description_).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                            }
                            Spacer()
                            Text(t.enabled ? "kernel.agents.enabled" : "kernel.agents.enable").font(.subheadline).foregroundStyle(t.enabled ? Color.secondary : LiaisonColor.accent)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(t.enabled || model.busy.contains("template:\(t.id)"))
                    .accessibilityIdentifier("agents.template.\(t.id)")
                }
            }
            .accessibilityIdentifier("agents.routines.templates")
        }
    }
}

private struct RoutineRow: View {
    let app: AppModel
    let model: AgentPageModel
    let access: AgentAccess
    let row: RoutineRowView
    let now: Int64

    var body: some View {
        let r = row.routine
        HStack {
            Button {
                app.push(.agentRoutine(agentId: model.agentId ?? "", routineId: r.id))
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: scheduleText(row.schedule)).font(.caption).foregroundStyle(.secondary)
                    Text(verbatim: routineLabel(r)).foregroundStyle(.primary)
                    if let second { Text(verbatim: second).font(.subheadline).foregroundStyle(row.paused ? Color.red : .secondary) }
                    if let last = row.lastRunStatus { Text(verbatim: runStatusText(last)).font(.caption).foregroundStyle(.secondary) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("agents.routine.\(r.id)")
            if r.canWrite && access.canWriteRoutines && !row.done {
                Toggle(isOn: Binding(get: { r.enabled }, set: { model.setRoutineEnabled(r.id, $0) })) { Text(verbatim: routineLabel(r)) }
                    .labelsHidden()
                    .disabled(model.busy.contains("routine:\(r.id)"))
                    .accessibilityLabel(Text(verbatim: routineLabel(r)))
                    .accessibilityIdentifier("agents.routine.\(r.id).switch")
            }
        }
    }

    /// Done, stopped (the worker's reason, never a top-up link: S14), switched off, or the next run.
    private var second: String? {
        let r = row.routine
        if row.done { return AT.text("kernel.agents.completed") }
        if row.paused { return RoutineStatus.shared.stoppedReason(lastRunError: r.lastRunError) ?? routineStatusText(r.status) }
        if !r.enabled { return AT.text(r.kind == "event" ? "kernel.agents.eventOff" : "kernel.agents.scheduleOff") }
        if let next = row.nextRunAt?.int64Value {
            return AT.format("kernel.agents.nextRun", next <= now ? AT.text("kernel.agentUi.nextFireImminent") : relative(next, now: now))
        }
        return nil
    }
}

// ---- memory ----------------------------------------------------------------------------------

private struct MemoryTab: View {
    let app: AppModel
    let model: AgentPageModel
    let access: AgentAccess

    var body: some View {
        Section {
            HStack {
                TextField("kernel.agentMemorySearchPlaceholder", text: Binding(get: { model.memoryQuery }, set: { model.setMemoryQuery($0) }))
                    .submitLabel(.search)
                    .onSubmit { model.searchMemory() }
                    .accessibilityIdentifier("agents.memory.search")
                Button("kernel.agentMemorySearchRun") { model.searchMemory() }.accessibilityIdentifier("agents.memory.searchRun")
            }
            if access.canWriteMemory {
                Button("kernel.agentForms.memoryNew", systemImage: "plus") {
                    if model.session.isOffline { model.session.notify(.offline) } else { app.push(.agentMemoryForm) }
                }
                .accessibilityIdentifier("agents.memory.new")
            }
        }
        let hits = model.memoryHits
        if !blank(model.memoryQuery) && (hits.loading || hits.value != nil || hits.problem != nil) {
            Section {
                if hits.problem != nil {
                    Text("kernel.agentMemorySearchFailed").foregroundStyle(.red)
                } else if let list = hits.value {
                    if list.isEmpty { Text("kernel.agentMemorySearchEmpty").foregroundStyle(.secondary) }
                    ForEach(list, id: \.key) { h in
                        Button { if let p = h.path { open(p) } } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: h.path ?? h.threadHandle ?? h.key).foregroundStyle(.primary)
                                Text(verbatim: h.snippet).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
                            }
                        }
                        .disabled(h.path == nil)
                        .accessibilityIdentifier("agents.memory.hit.\(h.key)")
                    }
                } else {
                    SkeletonRows(id: "agents.memory.searching", rows: 2)
                }
            }
        } else if let t = model.memory.value {
            if t.index.full {
                Section { Text("kernel.agentMemoryIndexFull").foregroundStyle(.red) }
            } else if t.index.nearLimit {
                Section { Text(verbatim: AT.format("kernel.agentMemoryIndexNearLimit", String(t.index.lines), String(AgentMemory.shared.INDEX_MAX_LINES))).foregroundStyle(.secondary) }
            }
            let view = AgentMemory.shared.view(files: t.files, scopes: access.scopes)
            if t.files.isEmpty { Section { Text("kernel.agentMemoryEmpty").foregroundStyle(.secondary) } }
            ForEach([MemoryGroup.index, .topics, .episodes, .checkpoints], id: \.self) { g in
                let files = view.groups[g] ?? []
                Section {
                    if files.isEmpty { Text("kernel.agentMemoryGroupEmpty").font(.footnote).foregroundStyle(.secondary) }
                    ForEach(files, id: \.path) { f in
                        Button { open(f.path) } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: f.path).font(.caption).foregroundStyle(.secondary)
                                Text(verbatim: f.name).foregroundStyle(.primary)
                                if !blank(f.description_) { Text(verbatim: f.description_).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("agents.memory.\(f.path)")
                    }
                } header: {
                    Text(verbatim: memoryGroupLabel(g)).accessibilityIdentifier("agents.memory.group.\(groupKey(g))")
                }
            }
            if view.hidden > 0 {
                Section { Text(verbatim: AT.format("kernel.agentMemoryHiddenEntries", String(view.hidden))).font(.footnote).accessibilityIdentifier("agents.memory.hidden") }
            }
        } else if let p = model.memory.problem {
            Section {
                if p == .noAccess {
                    Text("kernel.agentProfileMemoryDenied").accessibilityIdentifier("agents.tab.noAccess")
                } else {
                    ErrorState(title: "kernel.agentMemoryLoadFailed", id: "agents.tab.failed") { model.retry() }
                }
            }
        } else {
            Section { SkeletonRows(id: "agents.memory.loading", rows: 4) }
        }
    }

    private func open(_ path: String) {
        guard let id = model.agentId else { return }
        app.push(.agentMemoryFile(agentId: id, path: path, agentName: model.page.value?.detail.displayName ?? ""))
    }
}

// ---- knowledge and activity ------------------------------------------------------------------

private struct KnowledgeTab: View {
    let app: AppModel
    let model: AgentPageModel

    var body: some View {
        if let list = model.knowledge.value {
            Section {
                if list.isEmpty { Text("kernel.agents.knowledgeEmpty").foregroundStyle(.secondary).accessibilityIdentifier("agents.knowledge.empty") }
                ForEach(list, id: \.id) { c in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: c.collectionName ?? c.collectionId)
                        Text(verbatim: detail(c)).font(.subheadline).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("agents.knowledge.\(c.id)")
                }
            }
        } else if let p = model.knowledge.problem {
            Section { AgentProblemView(problem: p) { model.retry() } }
        } else {
            Section { SkeletonRows(id: "agents.knowledge.loading", rows: 3) }
        }
        Section {
            Button("kernel.agents.openInKnowledge", systemImage: "books.vertical") { app.push(.knowledgeHome) }
                .accessibilityIdentifier("agents.knowledge.open")
        }
    }

    private func detail(_ c: GetAgentKnowledgeDataItem) -> String {
        let n = c.documentCount?.int64Value ?? 0
        let docs = n == 0 ? AT.text("kernel.agents.knowledgeNoDocuments")
            : n == 1 ? AT.text("kernel.agents.knowledgeDocumentOne") : AT.format("kernel.agents.knowledgeDocumentsMany", String(n))
        guard let when = relativeIso(c.lastUpdatedAt, now: model.nowMs) else { return docs }
        return "\(docs) · \(AT.format("kernel.agents.knowledgeUpdated", when))"
    }
}

private struct ActivityTab: View {
    let app: AppModel
    let model: AgentPageModel

    var body: some View {
        if let pages = model.activity.value {
            if pages.rows.isEmpty {
                Section {
                    EmptyState(title: "kernel.agents.activityNone", systemImage: "clock", message: "kernel.agents.activityEmpty", id: "agents.activity.empty")
                }
            } else {
                Section {
                    ForEach(Array(pages.rows.enumerated()), id: \.element.key) { i, r in
                        Button { if let t = r.item.threadId { app.openThread(t) } } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                // The agent's act, said as the agent's: never written as the viewer's own.
                                Text(verbatim: activityText(r)).foregroundStyle(.primary)
                                if let place = r.item.threadName ?? (r.item.threadId != nil ? AT.text("kernel.agents.activityThread") : nil) {
                                    Text(verbatim: place).font(.subheadline).foregroundStyle(.secondary)
                                }
                                Text(verbatim: meta(r)).font(.caption).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(r.item.threadId == nil)
                        .accessibilityIdentifier("agents.activity.\(i)")
                    }
                    if pages.hasMore {
                        if model.moreFailed { Text("kernel.agents.activityError").foregroundStyle(.red) }
                        Button("kernel.agents.activityLoadMore") { model.loadMore() }
                            .disabled(model.loadingMore)
                            .accessibilityIdentifier("agents.activity.loadMore")
                    }
                }
            }
        } else if let p = model.activity.problem {
            Section {
                if p == .failed {
                    ErrorState(title: "kernel.agents.activityError", id: "agents.tab.failed") { model.retry() }
                } else {
                    AgentProblemView(problem: p) { model.retry() }
                }
            }
        } else {
            Section { SkeletonRows(id: "agents.activity.loading", rows: 4) }
        }
    }

    private func meta(_ r: ActivityRow) -> String {
        let badge: String? = r.local ? AT.text("kernel.agents.activityLocalBadge") : r.onComputer ? AT.text("kernel.agents.activityNodeBadge") : nil
        return [badge, relativeIso(r.item.at, now: model.nowMs)].compactMap { $0 }.joined(separator: " · ")
    }
}

/// A tab's test-id word.
func tabKey(_ t: AgentTab) -> String {
    switch t {
    case .overview: "overview"
    case .skills: "skills"
    case .routines: "routines"
    case .memory: "memory"
    case .knowledge: "knowledge"
    case .activity: "activity"
    case .settings: "settings"
    }
}

private func groupKey(_ g: MemoryGroup) -> String {
    switch g {
    case .index: "index"
    case .topics: "topics"
    case .episodes: "episodes"
    case .checkpoints: "checkpoints"
    }
}
