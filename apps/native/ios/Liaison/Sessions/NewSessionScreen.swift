// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// "New session" as a pushed screen: what it should do, on which computer, with which
/// model, in which shared folder. Started, the session opens in its place.
struct NewSessionScreen: View {
    let app: AppModel
    @State private var model: NewSessionModel?

    var body: some View {
        Group {
            if let model {
                NewSessionForm(app: app, model: model)
            } else {
                ProgressView()
            }
        }
        .task {
            guard model == nil, let client = app.client else { return }
            let made = NewSessionModel(
                workspace: client.workspace, onFailure: { [weak app] in app?.handle($0) },
                confirmOwner: app.confirmOwner)
            made.onMaybeStarted = { [weak app] in Task { await app?.sessions?.refresh() } }
            model = made
            await made.load()
        }
    }
}

private struct NewSessionForm: View {
    let app: AppModel
    @Bindable var model: NewSessionModel
    @FocusState private var promptFocused: Bool

    var body: some View {
        Form {
            if model.nodes != nil && model.usable.isEmpty {
                Section {
                    Text("kernel.nodeSessions.newDialog.noNode")
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("new-session-no-node")
                }
            } else if model.loadFailed {
                Section {
                    ErrorState(title: "kernel.nodeSessions.list.error", id: "new-session-error") { Task { await model.load() } }
                }
            } else {
                Section {
                    TextField("kernel.nodeSessions.newDialog.prompt", text: $model.prompt, axis: .vertical)
                        .lineLimit(4...12)
                        .focused($promptFocused)
                        .accessibilityIdentifier("new-session-prompt")
                }
                Section {
                    if model.usable.count > 1 {
                        Picker(selection: Binding(get: { model.nodeId }, set: { id in model.pick(model.usable.first { $0.id == id }) })) {
                            ForEach(model.usable) { node in
                                Text(verbatim: SessionsModel.nodeState(node))
                                    .tag(Optional(node.id))
                            }
                        } label: {
                            Text("native.sessions.computer")
                        }
                        .accessibilityIdentifier("new-session-node")
                    }
                    if let node = model.node {
                        Picker(selection: $model.model) {
                            ForEach(node.models, id: \.id) { m in Text(verbatim: m.label).tag(Optional(m.id)) }
                        } label: {
                            Text("kernel.nodeSessions.newDialog.model")
                        }
                        .accessibilityIdentifier("new-session-model")
                        Picker(selection: $model.folder) {
                            Text("kernel.nodeSessions.newDialog.noFolder").tag(String?.none)
                            ForEach(node.folders, id: \.self) { f in Text(verbatim: f).tag(Optional(f)) }
                        } label: {
                            Text("kernel.nodeSessions.newDialog.folder")
                        }
                        .accessibilityIdentifier("new-session-folder")
                    }
                } footer: {
                    Text("kernel.nodeSessions.newDialog.hint")
                }
                if let refusal = model.refusal {
                    Section {
                        Text(verbatim: refusal)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("new-session-refusal")
                    }
                }
            }
        }
        .overlay { if model.nodes == nil && !model.loadFailed { ProgressView() } }
        .navigationTitle(Text(verbatim: model.node.map { String(format: String(localized: "kernel.nodeSessions.newDialog.title"), $0.name) }
            ?? String(localized: "kernel.nodeSessions.app.newSession")))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button {
                    Task {
                        if let started = await model.start() { app.openStartedSession(started.id) }
                    }
                } label: {
                    if model.starting { ProgressView() } else { Text("kernel.nodeSessions.newDialog.start") }
                }
                .disabled(!model.canStart)
                .accessibilityIdentifier("new-session-start")
            }
        }
        .onAppear { promptFocused = true }
        .accessibilityIdentifier("new-session")
    }
}
