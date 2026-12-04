// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// settings:kernel:ai-models, the web's order: Auto, default reasoning level, providers (masked
/// keys, a write-only key field), models switched on (rows with chips), your servers, voice
/// dictation, conversation history, blocked hosts. A managed server shows no keys or prices.
struct AiModelsScreen: View {
    @State var model: AiModelsModel
    @State private var confirm: ConnConfirm?
    @Environment(\.openURL) private var openURL

    var body: some View {
        Group {
            if let data = model.models.value { content(data) } else { ConnLoadState(load: model.models) { Task { await model.start() } } }
        }
        .navigationTitle(Text("kernel.aiModels.title"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.models)
        .connConfirm($confirm)
        .task { await model.start() }
    }

    private func hint(_ key: String) -> some View { Text(verbatim: CNT.text(key)).font(.footnote).foregroundStyle(.secondary) }

    @ViewBuilder
    private func content(_ data: GetAiModelsData) -> some View {
        let view = SwiftConnections.shared.aiModels(data: data, ownServerLabel: CNT.text("kernel.aiModels.ownServer"))
        // A managed server serves each model's cost against Auto instead of prices, and takes no keys.
        let managed = data.models.contains { $0.multiplier != nil }
        let locked = data.demoLocked
        let writable = !model.session.isOffline && !locked && !model.busy
        List {
            Section { hint("kernel.aiModels.lede") }
            if locked {
                Section {
                    Text("kernel.aiModels.demoLockedTitle").font(.headline)
                    hint("kernel.aiModels.demoLockedBody")
                }
            }
            auto(data, view, writable)
            reasoning(data, writable)
            if !managed && !locked { providers(view) }
            models(view, managed: managed, writable: writable)
            servers(data, writable)
            Section {
                ConnEditOnWeb(text: "native.connections.addModelsOnWeb") {
                    if let url = URL(string: "\(model.session.service.origin)/settings/ai-models") { openURL(url) }
                }
            }
            voice(writable)
            history(writable)
            hosts(data.blockedHosts, writable)
        }
    }

    private func choice(_ selected: Bool, _ label: String, id: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(verbatim: label).foregroundStyle(.primary)
                Spacer()
                if selected { Image(systemName: "checkmark").foregroundStyle(.tint) }
            }
        }
        .disabled(!enabled)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(id)
    }

    @ViewBuilder
    private func auto(_ data: GetAiModelsData, _ view: AiModelsView, _ writable: Bool) -> some View {
        Section {
            hint("kernel.aiModels.autoDesc")
            if view.autoFellBack {
                Text(verbatim: CNT.format("kernel.aiModels.autoFallback", view.resolvedName, view.nameOf(key: data.auto.modelKey))).font(.footnote)
            }
            choice(data.auto.modelKey == nil, CNT.text("kernel.aiModels.autoDefaultOption"), id: ConnIds.autoDefault, enabled: writable) { Task { await model.setAuto(nil) } }
            ForEach(view.autoChoices, id: \.key) { m in
                choice(data.auto.modelKey == m.key, m.displayName, id: ConnIds.auto(m.key), enabled: writable) { Task { await model.setAuto(m.key) } }
            }
        } header: { Text("kernel.aiModels.autoTitle") }
    }

    @ViewBuilder
    private func reasoning(_ data: GetAiModelsData, _ writable: Bool) -> some View {
        let levels: [(CreateRoutineRequestAgentReasoningLevel, String)] = [
            (.off, "kernel.reasoningOff"), (.low, "kernel.reasoningLow"), (.medium, "kernel.reasoningMedium"), (.high, "kernel.reasoningHigh"),
        ]
        Section {
            hint("kernel.aiModels.reasoningDesc")
            choice(data.defaultReasoningLevel == nil, CNT.text("kernel.aiModels.reasoningDefaultOption"), id: ConnIds.reasoning("default"), enabled: writable) {
                Task { await model.setReasoning(nil) }
            }
            ForEach(levels, id: \.0.wire) { level, key in
                choice(data.defaultReasoningLevel == level, CNT.text(key), id: ConnIds.reasoning(level.wire), enabled: writable) { Task { await model.setReasoning(level) } }
            }
        } header: { Text("kernel.aiModels.reasoningTitle") }
    }

    @ViewBuilder
    private func providers(_ view: AiModelsView) -> some View {
        let offline = model.session.isOffline
        Section {
            ForEach(view.usableProviders, id: \.provider) { p in
                VStack(alignment: .leading, spacing: 6) {
                    AdminRow(
                        title: p.label,
                        subtitle: p.keySet ? CNT.format("kernel.usage.connectedHint", p.maskedHint ?? "") : CNT.text("kernel.aiModels.deploymentKey"))
                    if p.keySet {
                        HStack {
                            Button("kernel.usage.revalidate") { Task { await model.recheck(p.provider, label: p.label) } }
                                .buttonStyle(.borderless).disabled(offline)
                                .accessibilityIdentifier(ConnIds.recheck(p.provider))
                            Spacer()
                            Button("kernel.usage.remove", role: .destructive) {
                                confirm = ConnConfirm(
                                    id: p.provider, title: CNT.format("native.connections.removeKeyTitle", p.label),
                                    message: CNT.text("native.connections.removeKeyBody"), action: CNT.text("kernel.usage.remove")
                                ) { Task { await model.removeKey(p.provider, label: p.label) } }
                            }
                            .buttonStyle(.borderless).disabled(offline)
                            .accessibilityIdentifier(ConnIds.removeKey(p.provider))
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(ConnIds.provider(p.provider))
            }
            ForEach(SwiftConnections.shared.lockedProviders(view: view, managed: false), id: \.provider.provider) { lp in
                let p = lp.provider
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: lp.waiting == 0 ? CNT.format("kernel.aiModels.providerLocked", p.label)
                        : lp.waiting == 1 ? CNT.format("kernel.aiModels.providerLockedOne", p.label)
                        : CNT.format("kernel.aiModels.providerLockedMany", p.label, String(lp.waiting)))
                    if model.keyFor == p.provider {
                        ConnSecretField(label: CNT.text("kernel.usage.apiKeyPlaceholder"), id: ConnIds.keyField(p.provider)) { model.typeKey($0) }
                        HStack {
                            Button("kernel.usage.save") { Task { await model.saveKey(p.provider, label: p.label) } }
                                .buttonStyle(.borderedProminent).disabled(offline || !model.keyTyped || model.busy)
                                .accessibilityIdentifier(ConnIds.saveKey(p.provider))
                            Button("kernel.usage.cancel") { model.openKey(nil) }
                                .buttonStyle(.borderless)
                                .accessibilityIdentifier(ConnIds.cancelKey(p.provider))
                        }
                    } else {
                        Button("native.connections.addKey") { model.openKey(p.provider) }
                            .buttonStyle(.borderless).disabled(offline)
                            .accessibilityIdentifier(ConnIds.addKey(p.provider))
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(ConnIds.provider(p.provider))
            }
            hint("kernel.aiModels.openRouterPolicy")
        } header: { Text("kernel.aiModels.providersTitle") }
    }

    @ViewBuilder
    private func models(_ view: AiModelsView, managed: Bool, writable: Bool) -> some View {
        Section {
            hint("kernel.aiModels.switchedOffNote")
            ForEach(view.models, id: \.model.key) { row in modelRow(row, managed: managed, writable: writable) }
        } header: { Text("kernel.aiModels.modelsTitle") }
    }

    private func price(_ m: GetAiModelsDataModelsItem, managed: Bool) -> String {
        if managed { return m.multiplier.map { "≈ \(ConnFormat.multiplier($0.doubleValue))×" } ?? "" }
        guard m.inputCostPerM != nil, m.outputCostPerM != nil else { return CNT.text("kernel.aiModels.tokensOnly") }
        return "\(ConnFormat.money(m.inputCostPerM)) / \(ConnFormat.money(m.outputCostPerM))"
    }

    private func modelRow(_ row: ModelRow, managed: Bool, writable: Bool) -> some View {
        let m = row.model
        return VStack(alignment: .leading, spacing: 4) {
            Toggle(isOn: Binding(get: { m.enabled }, set: { on in Task { await model.setModel(m.key, on: on) } })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: m.displayName)
                    Text(verbatim: [row.providerLabel, price(m, managed: managed), SwiftConnections.shared.contextLabel(tokens: m.contextWindow?.int64Value ?? 0)]
                        .filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            // Auto runs it: locked on ("Auto runs this model…").
            .disabled(!writable || row.autoLocked)
            .accessibilityLabel(Text(verbatim: CNT.format("kernel.aiModels.switchLabel", m.displayName)))
            .accessibilityIdentifier(ConnIds.modelSwitch(m.key))
            // Capability chips as quiet text (nothing to press).
            Text(verbatim: row.chips.map { ConnFormat.chip($0) }.joined(separator: " · ")).font(.caption).foregroundStyle(.tint)
            if row.autoLocked { hint("kernel.aiModels.autoLocked") }
            if row.removable && !row.autoLocked {
                Button("kernel.usage.remove", role: .destructive) {
                    confirm = ConnConfirm(
                        id: m.key, title: CNT.format("native.connections.removeModelTitle", m.displayName), message: nil,
                        action: CNT.text("kernel.usage.remove")) { Task { await model.removeModel(m.key) } }
                }
                .buttonStyle(.borderless).disabled(!writable)
                .accessibilityIdentifier(ConnIds.modelRemove(m.key))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.model(m.key))
    }

    @ViewBuilder
    private func servers(_ data: GetAiModelsData, _ writable: Bool) -> some View {
        Section {
            if data.servers.isEmpty { hint("kernel.aiModels.ownServerNone") }
            ForEach(data.servers, id: \.id) { s in
                HStack {
                    AdminRow(title: s.name, subtitle: s.baseURL)
                    Button("kernel.aiModels.removeServer", role: .destructive) {
                        confirm = ConnConfirm(
                            id: s.id, title: CNT.format("native.connections.removeServerTitle", s.name),
                            message: CNT.text("kernel.aiModels.removeServerConfirm"), action: CNT.text("kernel.aiModels.removeServer")
                        ) { Task { await model.removeServer(s.id) } }
                    }
                    .buttonStyle(.borderless).disabled(!writable)
                    .accessibilityIdentifier(ConnIds.aiServerRemove(s.id))
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(ConnIds.aiServer(s.id))
            }
        } header: { Text("kernel.aiModels.serversTitle") }
    }

    @ViewBuilder
    private func voice(_ writable: Bool) -> some View {
        Section {
            hint("kernel.aiModels.voiceDescription")
            if let t = model.transcription.value {
                if t.available.isEmpty { hint("kernel.aiModels.voiceEmpty") }
                ForEach(t.available, id: \.key) { v in
                    let label = v.key == t.`default` ? "\(v.label) · \(CNT.text("kernel.aiModels.voiceDefaultBadge"))" : v.label
                    choice((t.current ?? t.`default`) == v.key, label, id: ConnIds.voice(v.key), enabled: writable) { Task { await model.setVoice(v.key) } }
                }
            } else if model.transcription.problem != nil {
                hint("kernel.aiModels.voiceLoadFailed")
            }
        } header: { Text("kernel.aiModels.voiceTitle") }
    }

    @ViewBuilder
    private func history(_ writable: Bool) -> some View {
        if let h = model.history.value {
            HistorySection(budget: SwiftConnections.shared.history(s: h), writable: writable, model: model)
        }
    }

    @ViewBuilder
    private func hosts(_ hosts: GetAiModelsDataBlockedHosts, _ writable: Bool) -> some View {
        HostsSection(hosts: hosts, writable: writable, model: model)
    }
}

/// The conversation history budget (thousands of tokens, range checked) and warm summarising.
private struct HistorySection: View {
    let budget: HistoryBudget
    let writable: Bool
    let model: AiModelsModel
    @State private var typed: String?

    var body: some View {
        let text = typed ?? String(budget.currentK)
        let tokens = SwiftConnections.shared.historyTokens(b: budget, typed: text)
        Section {
            TextField(text: Binding(get: { text }, set: { typed = $0 })) {
                Text(verbatim: CNT.text("kernel.aiModels.historyBudgetLabel") + " (" + CNT.text("kernel.aiModels.historyBudgetUnit") + ")")
            }
            .keyboardType(.numberPad)
            .disabled(!writable)
            .accessibilityIdentifier(ConnIds.budget)
            if tokens < 0 {
                Text(verbatim: CNT.format("kernel.aiModels.historyBudgetRange", String(budget.minK), String(budget.maxK))).font(.footnote).foregroundStyle(.red)
            }
            Text("kernel.aiModels.historyBudgetHelp").font(.footnote).foregroundStyle(.secondary)
            Button("kernel.aiModels.historySave") { Task { await model.setBudget(tokens); typed = nil } }
                .disabled(!writable || tokens < 0)
                .accessibilityIdentifier(ConnIds.budgetSave)
            if budget.settings.budgetTokens != nil {
                Button(CNT.format("kernel.aiModels.historyReset", String(budget.defaultK))) { Task { await model.setBudget(nil); typed = nil } }
                    .disabled(!writable)
                    .accessibilityIdentifier(ConnIds.budgetReset)
            }
            Toggle(isOn: Binding(get: { budget.settings.warmCompaction }, set: { on in Task { await model.setWarm(on) } })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("kernel.aiModels.historyWarmLabel")
                    Text("kernel.aiModels.historyWarmHelp").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .disabled(!writable)
            .accessibilityIdentifier(ConnIds.warm)
        } header: { Text("kernel.aiModels.historyTitle") }
    }
}

/// Blocked hosts: the whole list each time (set-style), at most [BlockedHosts.MAX].
private struct HostsSection: View {
    let hosts: GetAiModelsDataBlockedHosts
    let writable: Bool
    let model: AiModelsModel
    @State private var typed = ""

    var body: some View {
        let next = SwiftConnections.shared.addBlockedHost(hosts: hosts.hosts, host: typed)
        Section {
            Text(verbatim: CNT.text("kernel.aiModels.blockedHostsDesc") + (hosts.isDefault ? " " + CNT.text("kernel.aiModels.blockedHostsDefaultNote") : ""))
                .font(.footnote).foregroundStyle(.secondary)
            if hosts.hosts.isEmpty { Text("kernel.aiModels.blockedHostsNone").font(.footnote).foregroundStyle(.secondary) }
            ForEach(hosts.hosts, id: \.self) { h in
                HStack {
                    Text(verbatim: h)
                    Spacer()
                    Button(CNT.format("kernel.aiModels.blockedHostsRemove", h), role: .destructive) {
                        Task { await model.setBlockedHosts(SwiftConnections.shared.removeBlockedHost(hosts: hosts.hosts, host: h)) }
                    }
                    .buttonStyle(.borderless).labelStyle(.titleOnly).disabled(!writable)
                    .accessibilityIdentifier(ConnIds.hostRemove(h))
                }
                .accessibilityIdentifier(ConnIds.host(h))
            }
            if hosts.hosts.count >= Int(BlockedHosts.shared.MAX) {
                Text(verbatim: CNT.format("kernel.aiModels.blockedHostsMax", String(BlockedHosts.shared.MAX))).font(.footnote)
            } else {
                TextField(text: $typed) { Text("kernel.aiModels.blockedHostsInputLabel") }
                    .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    .disabled(!writable)
                    .accessibilityIdentifier(ConnIds.hostInput)
                Button("kernel.aiModels.blockedHostsAdd") {
                    if let next {
                        Task { await model.setBlockedHosts(next) }
                        typed = ""
                    }
                }
                .disabled(!writable || next == nil)
                .accessibilityIdentifier(ConnIds.hostAdd)
            }
            if !hosts.isDefault {
                Button("kernel.aiModels.blockedHostsReset") { Task { await model.setBlockedHosts(hosts.defaultHosts) } }
                    .disabled(!writable)
                    .accessibilityIdentifier(ConnIds.hostsReset)
            }
        } header: { Text("kernel.aiModels.blockedHostsTitle") }
    }
}

// ---- agent behavior -------------------------------------------------------------------------

/// settings:kernel:agent-behavior: untrusted content protection and the media analysis switches.
struct AgentBehaviorScreen: View {
    @State var model: AgentBehaviorModel

    var body: some View {
        let offline = model.session.isOffline
        List {
            Section { Text("kernel.settingsRegroup.agentBehaviorIntro").font(.footnote).foregroundStyle(.secondary) }
            Section {
                Text("kernel.settingsRegroup.outsideContentHelp").font(.footnote).foregroundStyle(.secondary)
                if let value = model.protection.value {
                    let on = value != ContentProtection.companion.OFF
                    Toggle(isOn: Binding(get: { on }, set: { v in Task { await model.setProtection(v) } })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("kernel.agentSafety.untrustedLabel")
                            Text("kernel.agentSafety.untrustedHelp").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .disabled(offline || model.saving)
                    .accessibilityIdentifier(ConnIds.protection)
                    if !on { Text("kernel.agentSafety.offNote").font(.footnote).foregroundStyle(.red) }
                } else {
                    ConnLoadState(load: model.protection) { Task { await model.start() } }
                }
            } header: { Text("kernel.settingsRegroup.outsideContent") }
            Section {
                Text("kernel.settingsRegroup.mediaAnalysisHelp").font(.footnote).foregroundStyle(.secondary)
                if let m = model.media.value {
                    ForEach([(MediaSurface.tickets, "kernel.mediaAnalysisTickets", "tickets"), (MediaSurface.mail, "kernel.mediaAnalysisEmail", "mail")], id: \.2) { surface, label, sid in
                        Text(verbatim: CNT.text(label)).font(.subheadline.weight(.semibold))
                        ForEach([(MediaKind.image, "kernel.mediaAnalysisImages", "image"), (MediaKind.video, "kernel.mediaAnalysisVideos", "video")], id: \.2) { kind, kindLabel, kid in
                            Toggle(isOn: Binding(
                                get: { SwiftConnections.shared.media(s: m, surface: surface, kind: kind) },
                                set: { _ in Task { await model.flipMedia(surface, kind) } })) { Text(verbatim: CNT.text(kindLabel)) }
                                .disabled(offline || model.saving)
                                .accessibilityLabel(Text(verbatim: "\(CNT.text(label)): \(CNT.text(kindLabel))"))
                                .accessibilityIdentifier(ConnIds.media(sid, kid))
                        }
                    }
                } else {
                    ConnLoadState(load: model.media) { Task { await model.start() } }
                }
            } header: { Text("kernel.settingsRegroup.mediaAnalysis") }
        }
        .navigationTitle(Text("kernel.nav.section.agentBehavior"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.behavior)
        .task { await model.start() }
    }
}
