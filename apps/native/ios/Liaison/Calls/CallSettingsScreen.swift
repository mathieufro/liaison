// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Workspace > Calls (settings:kernel:calls), admins only: the switches show only what the
/// server confirmed; a refused change goes back to the server's state with "The change could
/// not be saved.". The lines are decided by the core (`CallSettingsRules`), like Android.
@MainActor @Observable
final class CallSettingsModel {
    private let service: AdminService
    private(set) var settings: GetCallSettingsData?
    private(set) var loading = true
    private(set) var failed = false
    private(set) var saving = false
    private(set) var saveFailed = false

    init(service: AdminService) {
        self.service = service
    }

    func load() async {
        loading = true
        failed = false
        do {
            settings = try await service.callSettings()
        } catch {
            failed = true
        }
        loading = false
    }

    func setEnabled(_ on: Bool) async { await save(enabled: on, transcriptionDefault: nil) }

    func setTranscriptionDefault(_ on: Bool) async { await save(enabled: nil, transcriptionDefault: on) }

    private func save(enabled: Bool?, transcriptionDefault: Bool?) async {
        guard !saving, settings != nil else { return }
        saving = true
        saveFailed = false
        do {
            settings = try await service.updateCallSettings(enabled: enabled, transcriptionDefault: transcriptionDefault)
        } catch {
            saveFailed = true
        }
        saving = false
    }

    /// The health line (web CallsSettings).
    static func health(_ data: GetCallSettingsData) -> String {
        switch CallSettingsRules.shared.health(data: data) {
        case .ok: String(localized: "calls.settings.healthOk")
        case .notConfigured: String(localized: "calls.settings.healthNotConfigured")
        case .needsTls: String(localized: "calls.settings.healthNeedsTls")
        case .unhealthy:
            String(format: String(localized: "calls.settings.healthUnhealthy"),
                   CallSettingsRules.shared.healthReason(data: data) ?? String(localized: "calls.settings.healthReasonUnknown"))
        case .disabled: String(localized: "calls.settings.healthDisabled")
        default: String(localized: "calls.settings.healthUnknown")
        }
    }

    static func reason(_ r: CallTranscriptReason) -> LocalizedStringKey {
        switch r {
        case .noModel: "calls.settings.transcriptNoModel"
        case .noKnowledge: "calls.settings.transcriptNoKnowledge"
        default: "calls.settings.transcriptOffDefault"
        }
    }
}

struct CallSettingsScreen: View {
    @State var model: CallSettingsModel
    @Environment(\.openURL) private var openURL

    var body: some View {
        Form {
            if let settings = model.settings {
                Section {
                    if model.saveFailed {
                        Text("calls.settings.saveFailed")
                            .accessibilityIdentifier("settings.calls.saveFailed")
                    }
                    Toggle("calls.settings.enabled", isOn: Binding(
                        get: { settings.settings.enabled },
                        set: { on in Task { await model.setEnabled(on) } }))
                        .disabled(model.saving)
                        .accessibilityIdentifier("settings.calls.enabled")
                    Text(verbatim: CallSettingsModel.health(settings))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("settings.calls.health")
                    if CallSettingsRules.shared.showsDocsLink(data: settings), let url = URL(string: CallSettingsRules.shared.DOCS_URL) {
                        Button("calls.settings.docsLink") { openURL(url) }
                            .accessibilityIdentifier("settings.calls.docs")
                    }
                    if CallSettingsRules.shared.phonesWillNotRing(data: settings) {
                        Text("calls.settings.phonesWillNotRing")
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("settings.calls.noRing")
                    }
                } header: {
                    Text("calls.settings.callsTitle")
                } footer: {
                    Text("calls.settings.intro")
                }
                Section {
                    Toggle("calls.settings.transcriptionDefault", isOn: Binding(
                        get: { settings.settings.transcriptionDefault },
                        set: { on in Task { await model.setTranscriptionDefault(on) } }))
                        .disabled(model.saving)
                        .accessibilityIdentifier("settings.calls.transcription")
                    // One place for the model (AI > Models): named, never a dead link.
                    Text(verbatim: String(localized: "calls.settings.modelHelp") + " " + String(localized: "calls.settings.modelLink"))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    ForEach(CallSettingsRules.shared.transcriptReasons(data: settings), id: \.self) { r in
                        Text(CallSettingsModel.reason(r))
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("settings.calls.reason.\(r.wire)")
                    }
                } header: {
                    Text("calls.settings.transcriptsTitle")
                } footer: {
                    Text("calls.settings.transcriptsHelp")
                }
            } else if model.failed {
                ErrorState(title: "calls.settings.loadFailed", id: "settings.calls.failed") { Task { await model.load() } }
            }
        }
        .overlay { if model.settings == nil && model.loading { ProgressView() } }
        .navigationTitle(Text("calls.settings.title"))
        .accessibilityIdentifier("settings.calls")
        .task { if model.settings == nil { await model.load() } }
    }
}
