// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// settings:kernel:connectors: a card per connector the viewer can change (Off ones read only),
/// and the organization's MCP servers for org admins.
struct ConnectorsScreen: View {
    let app: AppModel
    @State var model: ConnectorsModel

    var body: some View {
        List {
            Section {
                Text("kernel.settingsPage.connectors.intro").font(.footnote).foregroundStyle(.secondary)
                if let cards = model.cards.value {
                    if cards.isEmpty { Text("kernel.settingsPage.connectors.none").font(.footnote).foregroundStyle(.secondary) }
                    ForEach(cards, id: \.app) { c in
                        Button { app.push(.connection(section: "connectors", itemId: c.app), on: .you) } label: {
                            AdminRow(title: c.name, subtitle: c.off ? CNT.text("kernel.appManagement.offBadge") : nil)
                        }
                        .foregroundStyle(.primary)
                        .accessibilityIdentifier(ConnIds.card(c.app))
                    }
                } else {
                    ConnLoadState(load: model.cards) { Task { await model.start() } }
                }
            }
            if model.orgAdmin {
                McpServerRows(
                    servers: model.servers, title: "kernel.settingsPage.connectors.mcpTitle", intro: "kernel.settingsPage.connectors.mcpDescription",
                    empty: "kernel.mcpUi.emptyBody", addLabel: "kernel.settingsPage.connectors.mcpAdd", offline: model.session.isOffline,
                    retry: { Task { await model.start() } },
                    open: { app.push(.connection(section: "connectors", itemId: "mcp:\($0)"), on: .you) },
                    add: { app.push(.mcpAdd(org: true), on: .you) })
            }
        }
        .refreshable { await model.start() }
        .navigationTitle(Text("kernel.settingsPage.connectors.title"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.connectors)
        .task { await model.start() }
    }
}

/// A connector: each connection with its accounts, Connect (credentials, or OAuth in the
/// system browser) and Disconnect with one confirm; its settings through the app settings
/// renderer (T4.7). A connector turned Off reads only.
struct ConnectorScreen: View {
    let app: AppModel
    @State var model: ConnectorModel
    @State private var confirm: ConnConfirm?

    var body: some View {
        let off = model.card?.off == true
        List {
            if off { Section { Text("native.connections.connectorOff").font(.footnote).foregroundStyle(.secondary) } }
            if let list = model.connections.value {
                if list.isEmpty { Section { Text("native.connections.noConnections").font(.footnote).foregroundStyle(.secondary) } }
                ForEach(list) { c in connection(c, off: off) }
            } else {
                ConnLoadState(load: model.connections) { Task { await model.start() } }
            }
            if !off {
                Section {
                    Button { app.push(.appSettings(app: model.app, section: nil), on: .you) } label: {
                        Label("native.connections.connectorSettings", systemImage: "gearshape")
                    }
                    .accessibilityIdentifier(ConnIds.connectorSettings)
                }
            }
        }
        .refreshable { await model.start() }
        .navigationTitle(Text(verbatim: model.card?.name ?? model.app))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.connectorPage)
        .connConfirm($confirm)
        .task { await model.start() }
        .onChange(of: model.session.completions) { Task { await model.onCompleted() } }
    }

    @ViewBuilder
    private func connection(_ c: ConnectionAccounts, off: Bool) -> some View {
        let offline = model.session.isOffline
        Section {
            if let accounts = c.accounts.value {
                if accounts.isEmpty { Text("kernel.settingsPage.notConnected").foregroundStyle(.secondary) }
                ForEach(accounts, id: \.id) { a in
                    HStack {
                        AdminRow(
                            title: SwiftConnections.shared.accountName(a: a),
                            subtitle: ([CNT.text(SwiftConnections.shared.accountState(a: a) == .connected ? "kernel.settingsPage.connected" : "kernel.settingsPage.needsReconnect")]
                                + [a.connectedByName.map { CNT.format("kernel.settingsPage.connectedBy", $0) }].compactMap { $0 }).joined(separator: " · "))
                        if !off {
                            Button("kernel.common.disconnect", role: .destructive) {
                                let name = SwiftConnections.shared.accountName(a: a)
                                confirm = ConnConfirm(
                                    id: a.id, title: CNT.format("native.connections.disconnectTitle", name),
                                    message: CNT.text("native.connections.disconnectBody"), action: CNT.text("kernel.common.disconnect")
                                ) { Task { await model.disconnect(a) } }
                            }
                            .buttonStyle(.borderless)
                            .disabled(offline)
                            .accessibilityIdentifier(ConnIds.disconnect(a.id))
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier(ConnIds.account(a.id))
                }
            } else {
                Text(verbatim: CNT.text(c.accounts.problem == .noAccess ? "native.connections.noRight" : "native.connections.loadFailed")).foregroundStyle(.secondary)
            }
            let accounts = c.accounts.value ?? []
            if !off && (accounts.isEmpty || c.connection.multiInstance?.boolValue == true
                || accounts.contains { SwiftConnections.shared.accountState(a: $0) != .connected }) {
                Button("kernel.common.connect") { app.push(.connectAccount(app: model.app, connection: c.connection.name), on: .you) }
                    .disabled(offline)
                    .accessibilityIdentifier(ConnIds.connect(c.connection.name))
            }
        } header: {
            // On the header: an identifier on the Section would replace its rows' own.
            Text(verbatim: c.connection.purpose ?? c.connection.description_ ?? c.connection.name)
                .accessibilityIdentifier(ConnIds.connection(c.connection.name))
        }
    }
}

/// Connect an account (web ConnectAppDialog), a pushed form: the credentials fields (secret ones
/// write-only), or the OAuth sign-in in the system browser with its client fields when none is set.
struct ConnectFormScreen: View {
    @State var model: ConnectFormModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if let form = model.form.value { content(form) } else { ConnLoadState(load: model.form) { Task { await model.start() } } }
        }
        .navigationTitle(Text("kernel.common.connect"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.form)
        .task { await model.start() }
        .onChange(of: model.session.completions) { if model.onCompleted() { dismiss() } }
    }

    private func hint(_ s: String) -> some View { Text(verbatim: s).font(.footnote).foregroundStyle(.secondary) }

    @ViewBuilder
    private func content(_ form: ConnectForm) -> some View {
        Form {
            if let d = form.connection.description_ ?? form.connection.purpose { Section { hint(d) } }
            if let g = form.connection.setupGuide?.summary { Section { hint(g) } }
            if model.canOrg {
                Section {
                    Toggle("native.connections.modeOrg", isOn: Binding(get: { model.orgMode }, set: { model.setOrgMode($0) }))
                        .accessibilityIdentifier(ConnIds.orgMode)
                    Text(model.orgMode ? "native.connections.modeOrgHint" : "native.connections.modePersonalHint").font(.footnote).foregroundStyle(.secondary)
                }
            }
            if form.isOAuth {
                Section {
                    ForEach(form.templateVars, id: \.self) { v in
                        TextField(text: Binding(get: { model.vars[v] ?? "" }, set: { model.vars[v] = $0 })) { Text(verbatim: v) }
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .accessibilityIdentifier(ConnIds.field(v))
                    }
                    if model.clientConfigured == false {
                        Text("native.connections.clientRequired").font(.footnote).foregroundStyle(.secondary)
                        TextField(text: $model.clientId) { Text("kernel.mcpUi.clientId") }
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .accessibilityIdentifier(ConnIds.clientId)
                        ConnSecretField(label: CNT.text("kernel.mcpUi.clientSecret"), id: ConnIds.clientSecret) { model.secret(ConnectFormModel.clientSecretField, $0) }
                    }
                    Text(model.waiting ? "native.connections.waitingBrowser" : "native.connections.signInBrowser").font(.footnote).foregroundStyle(.secondary)
                }
            } else {
                Section {
                    ForEach(form.fields, id: \.name) { f in
                        if f.secret {
                            ConnSecretField(label: f.label, id: ConnIds.field(f.name)) { model.secret(f.name, $0) }
                        } else {
                            TextField(text: Binding(get: { model.plain[f.name] ?? "" }, set: { model.plain[f.name] = $0 })) { Text(verbatim: f.label) }
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .accessibilityIdentifier(ConnIds.field(f.name))
                        }
                    }
                    TextField(text: $model.displayName) { Text("native.connections.displayName") }
                        .accessibilityIdentifier(ConnIds.displayName)
                }
            }
            if let e = model.error { Section { Text(verbatim: e).foregroundStyle(.red) } }
            Section {
                Button(form.isOAuth ? "kernel.settingsUi.connectViaOauth" : "kernel.common.connect") {
                    Task { if await model.submit() { dismiss() } }
                }
                .disabled(model.session.isOffline || model.busy)
                .accessibilityIdentifier(ConnIds.submit)
            }
        }
    }
}
