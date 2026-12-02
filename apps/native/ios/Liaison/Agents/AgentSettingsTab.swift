// SPDX-License-Identifier: FSL-1.1-ALv2
import PhotosUI
import SwiftUI
@preconcurrency import LiaisonCore

/// Settings (an agents admin or the personal agent's owner): name, picture, colour, instructions,
/// model, purpose; Archive under Advanced for admins, one confirm naming the agent.
struct AgentSettingsTab: View {
    let app: AppModel
    let model: AgentPageModel
    let access: AgentAccess
    @State private var archiving = false
    @State private var photo: PhotosPickerItem?

    private func bind(_ path: WritableKeyPath<SettingsForm, String>) -> Binding<String> {
        Binding(get: { model.draft?[keyPath: path] ?? "" }, set: { model.draft?[keyPath: path] = $0 })
    }

    var body: some View {
        if let draft = model.draft, let page = model.page.value {
            form(draft, page)
        } else if model.settings.problem != nil {
            Section { ErrorState(title: "kernel.agents.settingsLoadFailed", id: "agents.tab.failed") { model.retry() } }
        } else {
            Section { SkeletonRows(id: "agents.settings.loading", rows: 5) }
        }
    }

    @ViewBuilder
    private func form(_ draft: SettingsForm, _ page: AgentPage) -> some View {
        Section {
            if access.isOwner { Text("kernel.agents.ownerNote").font(.footnote).foregroundStyle(.secondary) }
            TextField("kernel.agents.fieldName", text: bind(\.displayName)).accessibilityIdentifier("agents.settings.name")
            LabeledContent("kernel.agents.fieldHandle") { Text(verbatim: page.detail.handle).foregroundStyle(.secondary) }
                .accessibilityIdentifier("agents.settings.handle")
            Text("kernel.agents.handleHint").font(.footnote).foregroundStyle(.secondary)
        } header: { Text("kernel.agents.fieldName") }
        Section {
            HStack(spacing: 12) {
                AgentDisc(name: page.detail.displayName, agentId: page.id, color: draft.color.map(Int64.init) ?? page.detail.avatarColor?.int64Value, size: 48)
                PhotosPicker(selection: $photo, matching: .images) { Text("kernel.agents.choosePicture") }
                    .disabled(model.session.isOffline || model.busy.contains("picture"))
                    .accessibilityIdentifier("agents.settings.picture")
                if page.detail.avatarUrl != nil {
                    Button("kernel.agents.removePicture") { model.removePicture() }
                        .disabled(model.busy.contains("picture"))
                        .accessibilityIdentifier("agents.settings.removePicture")
                }
            }
            Text("kernel.agents.pictureHint").font(.footnote).foregroundStyle(.secondary)
        } header: { Text("kernel.agents.fieldPicture") }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task {
                guard let data = try? await item.loadTransferable(type: Data.self) else { return model.session.notify(.picture(nil)) }
                model.setPicture(data, contentType: item.supportedContentTypes.first?.preferredMIMEType)
            }
        }
        Section {
            Text("kernel.agents.colorHint").font(.footnote).foregroundStyle(.secondary)
            let current = SwiftAgents.shared.color(agentId: page.id, stored: (draft.color.map(Int64.init) ?? page.detail.avatarColor?.int64Value).map { KotlinLong(value: $0) })
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 48), spacing: 12)], spacing: 12) {
                ForEach(AgentColor.allCases, id: \.self) { c in
                    Button { model.setColor(c.slot) } label: {
                        Circle()
                            .fill(c.color)
                            .frame(width: 36, height: 36)
                            .padding(4)
                            .overlay(Circle().strokeBorder(c == current ? Color.primary : Color.clear, lineWidth: 3))
                    }
                    .buttonStyle(.plain)
                    .disabled(model.busy.contains("color"))
                    .accessibilityLabel(Text(verbatim: c.label))
                    .accessibilityAddTraits(c == current ? [.isSelected] : [])
                    .accessibilityIdentifier("agents.settings.color.\(c.slot)")
                }
            }
        } header: { Text("kernel.agents.fieldColor") }
        Section {
            TextField("kernel.agents.purpose", text: bind(\.purpose), axis: .vertical).accessibilityIdentifier("agents.settings.purpose")
        } header: { Text("kernel.agents.purpose") } footer: { Text("kernel.agents.purposeHint") }
        Section("kernel.agents.fieldInstructions") {
            TextField("kernel.agents.fieldInstructions", text: bind(\.instructions), axis: .vertical)
                .lineLimit(4...20)
                .accessibilityIdentifier("agents.settings.instructions")
        }
        Section {
            ModelPicker(current: draft.modelId, options: model.models, label: "kernel.agents.fieldModel", id: "agents.settings.model") { model.draft?.modelId = $0 }
        }
        Section {
            PrimaryButton(title: model.saving ? "kernel.agents.saving" : "kernel.agents.save", id: "agents.settings.save", fullWidth: true) { model.saveSettings() }
                .disabled(!draft.canSave || model.saving)
        }
        .listRowBackground(Color.clear)
        if access.canArchive {
            Section("kernel.agents.fieldAdvanced") {
                Button("kernel.common.archive", role: .destructive) { archiving = true }
                    .disabled(model.busy.contains("archive") || model.archived)
                    .accessibilityIdentifier("agents.settings.archive")
            }
            .confirmationDialog(
                Text(verbatim: AT.format("native.agents.archiveTitle", agentName(page.detail.displayName))), isPresented: $archiving, titleVisibility: .visible
            ) {
                Button("kernel.common.archive", role: .destructive) { model.archive { app.popTo(.work) } }.accessibilityIdentifier("agents.confirm.ok")
                Button("kernel.agents.cancel", role: .cancel) {}
            }
        }
    }
}
