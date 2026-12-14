// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Where a connections push lands: the index, a section, one of its items, or a form.
struct ConnectionsDestination: View {
    let app: AppModel
    let destination: AppDestination

    var body: some View {
        ConnHost(app: app) { session in
            switch destination {
            case .connectionsIndex: ConnectionsIndexScreen(app: app, session: session)
            case .mcpAdd(let org): McpAddScreen(app: app, model: McpAddModel(session: session, org: org))
            case .connectAccount(let a, let c, let org, let prefill, let email):
                ConnectFormScreen(model: ConnectFormModel(session: session, app: a, connection: c, org: org, prefillFrom: prefill, prefillEmail: email))
                    .id("\(a)/\(c)/\(String(describing: org))/\(prefill ?? "")/\(email ?? "")")
            case .mailAccounts: MailAccountsScreen(app: app, model: MailAccountsModel(session: session))
            case .mailboxAccess(let id, let address): MailboxAccessScreen(address: address, model: MailboxAccessModel(session: session, mailboxId: id)).id(id)
            case .mailboxSecurity(let id, let address): MailboxSecurityScreen(app: app, service: session.service, accountId: id, address: address).id(id)
            case .connection(let section, let itemId): section_(session, SwiftConnections.shared.section(id: section), itemId)
            default: EmptyView()
            }
        }
    }

    @ViewBuilder
    private func section_(_ session: ConnectionsSession, _ section: ConnectionsSection?, _ itemId: String?) -> some View {
        switch section {
        case .computers?:
            if let itemId { ComputerScreen(app: app, model: ComputersModel(session: session), id: itemId).id(itemId) } else { ComputersScreen(app: app, model: ComputersModel(session: session)) }
        case .connectedTools?:
            if let itemId, itemId.hasPrefix("mcp:") {
                McpServerScreen(model: McpServerModel(session: session, id: String(itemId.dropFirst(4)))).id(itemId)
            } else {
                ConnectedToolsScreen(app: app, model: ConnectedToolsModel(session: session))
            }
        case .connectors?:
            if let itemId, itemId.hasPrefix("mcp:") {
                McpServerScreen(model: McpServerModel(session: session, id: String(itemId.dropFirst(4)))).id(itemId)
            } else if let itemId {
                ConnectorScreen(app: app, model: ConnectorModel(session: session, app: itemId)).id(itemId)
            } else {
                ConnectorsScreen(app: app, model: ConnectorsModel(session: session))
            }
        case .aiModels?: AiModelsScreen(model: AiModelsModel(session: session))
        case .agentBehavior?: AgentBehaviorScreen(model: AgentBehaviorModel(session: session))
        default: ConnectionsIndexScreen(app: app, session: session)
        }
    }
}

/// You's "Connections and AI" row: Computers and Connected tools are everyone's.
struct ConnectionsYouRow: View {
    let app: AppModel

    var body: some View {
        Button { app.select(.connectionsIndex, in: nil, on: .you) } label: {
            LabeledContent {
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            } label: {
                SettingsLabel("native.connections.title", systemImage: "point.3.connected.trianglepath.dotted", tint: .purple)
            }
        }
        .foregroundStyle(.primary)
        .accessibilityIdentifier(ConnIds.youRow)
    }
}

/// You > Connections and AI: the sections this person's scopes open, web order.
struct ConnectionsIndexScreen: View {
    let app: AppModel
    @State private var model: ConnectionsIndexModel

    init(app: AppModel, session: ConnectionsSession) {
        self.app = app
        _model = State(initialValue: ConnectionsIndexModel(session: session))
    }

    var body: some View {
        List {
            ForEach(model.sections ?? [], id: \.self) { s in
                Button { app.select(.connection(section: s.id, itemId: nil), in: .connectionsIndex, on: .you) } label: {
                    Label { Text(verbatim: ConnFormat.sectionTitle(s)) } icon: { Image(systemName: ConnFormat.sectionSymbol(s)) }
                }
                .foregroundStyle(.primary)
                .accessibilityIdentifier(ConnIds.section(s.id))
            }
        }
        .overlay { if model.sections == nil { ProgressView() } }
        .navigationTitle(Text("native.connections.title"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.index)
        .task { await model.start() }
    }
}

/// A line of secondary text in a list.
private struct Hint: View {
    let text: String
    var body: some View { Text(verbatim: text).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
}

// ---- computers ------------------------------------------------------------------------------

/// settings:kernel:computers: each computer with its status line; read and remove only (D15).
struct ComputersScreen: View {
    let app: AppModel
    @State var model: ComputersModel

    var body: some View {
        Group {
            if let list = model.rows.value {
                List {
                    Section { Hint(text: CNT.text("kernel.computers.intro")) }
                    if list.isEmpty {
                        EmptyState(title: "native.connections.computersEmpty", systemImage: "desktopcomputer", message: "native.connections.computersEmptyBody", id: "conn.computers.empty")
                    }
                    Section {
                        ForEach(list, id: \.id) { c in
                            Button { app.push(.connection(section: "computers", itemId: c.id), on: .you) } label: {
                                AdminRow(title: c.name, subtitle: ConnFormat.line(c))
                            }
                            .foregroundStyle(.primary)
                            .accessibilityIdentifier(ConnIds.computer(c.id))
                        }
                    }
                    if list.contains(where: { $0.waiting > 0 }) {
                        Button("kernel.nodeSessions.app.title") { app.push(.sessionsList, on: .you) }.accessibilityIdentifier(ConnIds.sessions)
                    }
                }
                .refreshable { await model.start() }
            } else {
                ConnLoadState(load: model.rows) { Task { await model.start() } }
            }
        }
        .navigationTitle(Text("kernel.nav.section.computers"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.computers)
        .task { await model.start() }
    }
}

/// One computer: its status, folders and agents (read only), and Remove with one confirm.
struct ComputerScreen: View {
    let app: AppModel
    @State var model: ComputersModel
    let id: String
    @State private var confirm: ConnConfirm?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let c = model.rows.value?.first { $0.id == id }
        Group {
            if let c {
                List {
                    Section { Hint(text: ConnFormat.line(c)) }
                    if c.running > 0 || c.waiting > 0 {
                        Button("kernel.nodeSessions.app.title") { app.push(.sessionsList, on: .you) }.accessibilityIdentifier(ConnIds.sessions)
                    }
                    Section("kernel.computers.folders.title") {
                        if c.folders.isEmpty { Hint(text: CNT.text("native.connections.noFolders")) }
                        ForEach(c.folders, id: \.self) { Text(verbatim: $0) }
                    }
                    Section("kernel.computers.agents.title") {
                        if c.agents.isEmpty { Hint(text: CNT.text("kernel.computers.agents.empty")) }
                        ForEach(c.agents, id: \.agentId) { a in AdminRow(title: a.name, subtitle: ConnFormat.level(a.level)) }
                    }
                    Section { Hint(text: CNT.text("native.connections.computerReadOnly")) }
                    Section {
                        Text("kernel.computers.settings.removeTitle").font(.headline)
                        Hint(text: CNT.text("kernel.computers.settings.removeBody"))
                        Button(role: .destructive) {
                            confirm = ConnConfirm(
                                id: c.id, title: CNT.text("kernel.computers.settings.removeTitle"),
                                message: CNT.format("kernel.computers.settings.removeConfirm", c.name),
                                action: CNT.text("kernel.computers.settings.removeConfirmButton")
                            ) { Task { if await model.remove(c) { dismiss() } } }
                        } label: { Text(verbatim: CNT.format("kernel.computers.settings.removeButton", c.name)) }
                            .disabled(model.session.isOffline || model.busy)
                            .accessibilityIdentifier(ConnIds.remove)
                    }
                }
            } else if model.rows.value != nil {
                ContentUnavailableView("kernel.computers.page.gone", systemImage: "questionmark.folder")
            } else {
                ConnLoadState(load: model.rows) { Task { await model.start() } }
            }
        }
        .navigationTitle(Text(verbatim: c?.name ?? CNT.text("kernel.nav.section.computers")))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.computerPage)
        .connConfirm($confirm)
        .task { await model.start() }
    }
}

// ---- connected tools ------------------------------------------------------------------------

/// settings:kernel:connected-tools: how to connect a client, connected clients with Revoke,
/// and the person's own MCP servers with Add.
struct ConnectedToolsScreen: View {
    let app: AppModel
    @State var model: ConnectedToolsModel
    @State private var confirm: ConnConfirm?

    var body: some View {
        List {
            Section { Hint(text: CNT.text("kernel.settingsUi.connectionsIntro")) }
            Section {
                Hint(text: CNT.text("kernel.settingsUi.connectClaudeCodeOrClaudeDesktop"))
                if let s = model.snippets.value {
                    SnippetRow(label: CNT.text("kernel.mcpUi.serverAddress"), value: s.serverUrl, what: "url", session: model.session)
                    SnippetRow(label: CNT.text("kernel.settingsUi.claudeCode"), value: s.claudeCode, what: "cli", session: model.session)
                    SnippetRow(label: CNT.text("kernel.settingsUi.claudeDesktopConfig"), value: s.claudeDesktop, what: "desktop", session: model.session)
                }
            } header: { Text("kernel.settingsUi.connectionsClients") }
            Section {
                if let list = model.clients.value {
                    if list.isEmpty { Hint(text: CNT.text("kernel.settingsUi.noConnectionsYet")) }
                    ForEach(list, id: \.id) { c in
                        HStack {
                            AdminRow(
                                title: c.label,
                                subtitle: CNT.format("native.connections.clientMeta", relativeTime(c.createdAt), c.lastUsedAt.map(relativeTime) ?? CNT.text("kernel.common.never")))
                            Button("kernel.common.revoke", role: .destructive) {
                                confirm = ConnConfirm(
                                    id: c.id, title: CNT.text("kernel.revokeConnection"), message: CNT.format("native.connections.revokeBody", c.label),
                                    action: CNT.text("kernel.common.revoke")) { Task { await model.revoke(c) } }
                            }
                            .buttonStyle(.borderless)
                            .disabled(model.session.isOffline)
                            .accessibilityIdentifier(ConnIds.revoke(c.id))
                        }
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier(ConnIds.client(c.id))
                    }
                } else if model.clients.problem != nil {
                    ErrorState(title: "kernel.settingsUi.couldnTLoadConnectionsTheConnect", id: ConnIds.failed) { Task { await model.start() } }
                } else {
                    ProgressView()
                }
            } header: { Text("kernel.connections") }
            if model.rights.personalMcp {
                McpServerRows(
                    servers: model.servers, title: "kernel.mcpUi.myTitle", intro: "kernel.mcpUi.myIntro", empty: "kernel.mcpUi.myEmpty",
                    addLabel: "kernel.mcpUi.addConnection", offline: model.session.isOffline,
                    retry: { Task { await model.start() } },
                    open: { app.push(.connection(section: "connected-tools", itemId: "mcp:\($0)"), on: .you) },
                    add: { app.push(.mcpAdd(org: false), on: .you) })
            }
        }
        .refreshable { await model.start() }
        .navigationTitle(Text("kernel.nav.section.connectedTools"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.tools)
        .connConfirm($confirm)
        .task { await model.start() }
    }
}

/// A snippet to copy (an address, a command, a config: never a secret).
private struct SnippetRow: View {
    let label: String
    let value: String
    let what: String
    let session: ConnectionsSession

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(verbatim: label).font(.subheadline.weight(.semibold))
                Spacer()
                Button("kernel.common.copy") {
                    UIPasteboard.general.string = value
                    session.notify(CNT.text("kernel.settingsUi.copied"))
                }
                .buttonStyle(.borderless)
                .accessibilityIdentifier(ConnIds.copy(what))
            }
            Text(verbatim: value).font(.caption.monospaced()).textSelection(.enabled)
        }
    }
}

/// The MCP server rows (yours under Connected tools, the organization's under Connectors), with Add.
struct McpServerRows: View {
    let servers: ConnLoad<[ListMcpManagerConnectionsDataItem]>
    let title: LocalizedStringKey
    let intro: String
    let empty: String
    let addLabel: LocalizedStringKey
    let offline: Bool
    let retry: () -> Void
    let open: (String) -> Void
    let add: () -> Void

    var body: some View {
        Section {
            Hint(text: CNT.text(intro))
            if let list = servers.value {
                if list.isEmpty { Hint(text: CNT.text(empty)) }
                ForEach(list, id: \.id) { s in
                    Button { open(s.id) } label: {
                        AdminRow(title: s.displayName, subtitle: "\(ConnFormat.status(s)) · \(CNT.format("kernel.mcpUi.toolCount", String(s.toolCount)))")
                    }
                    .foregroundStyle(.primary)
                    .accessibilityIdentifier(ConnIds.server(s.id))
                }
            } else if servers.problem != nil {
                ErrorState(title: "kernel.mcpUi.couldNotLoad", id: ConnIds.failed, retry: retry)
            } else {
                ProgressView()
            }
            Button(action: add) { Label(addLabel, systemImage: "plus") }
                .disabled(offline)
                .accessibilityIdentifier(ConnIds.addServer)
        } header: { Text(title) }
    }
}

// ---- one MCP server -------------------------------------------------------------------------

/// One MCP server: status, Test, Sign in, on/off, the Tools / Usage / Activity tabs, and
/// Delete with one confirm. Its address, sign-in and access are changed on desktop or web.
struct McpServerScreen: View {
    @State var model: McpServerModel
    @State private var confirm: ConnConfirm?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    var body: some View {
        let row = model.row.value ?? nil
        Group {
            if let row { content(row) } else if !model.row.loading && model.row.problem == nil {
                ContentUnavailableView("native.connections.serverGone", systemImage: "questionmark.folder")
            } else {
                ConnLoadState(load: model.row) { Task { await model.start() } }
            }
        }
        .navigationTitle(Text(verbatim: row?.displayName ?? CNT.text("kernel.settingsUi.mcpServers")))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.serverPage)
        .connConfirm($confirm)
        .task { await model.start() }
        .onChange(of: model.session.completions) { Task { await model.onCompleted() } }
    }

    private func detail(_ row: ListMcpManagerConnectionsDataItem) -> String? {
        let status = SwiftConnections.shared.mcpStatus(row: row)
        if row.secretsUnreadable { return CNT.text("kernel.mcpUi.detailSecretsUnreadable") }
        if status == .disabled { return CNT.text("kernel.mcpUi.detailDisabled") }
        if status == .needsReauth { return CNT.format("kernel.mcpUi.detailNeedsReauth", String(row.toolCount)) }
        if status == .oauthPending { return CNT.text("kernel.mcpUi.detailNotSignedIn") }
        if status == .failed { return row.lastError }
        return nil
    }

    @ViewBuilder
    private func content(_ row: ListMcpManagerConnectionsDataItem) -> some View {
        let status = SwiftConnections.shared.mcpStatus(row: row)
        let offline = model.session.isOffline
        List {
            Section {
                Hint(text: ([ConnFormat.status(row)] + [row.httpUrl].compactMap { $0 }).joined(separator: " · "))
                if let d = detail(row) { Hint(text: d) }
                if model.waitingSignIn { Hint(text: CNT.format("native.connections.waitingSignIn", row.displayName)) }
            }
            if model.canManage {
                Section {
                    Button("kernel.mcpUi.test") { Task { await model.test(name: row.displayName) } }
                        .disabled(offline || row.disabled || model.busy)
                        .accessibilityIdentifier(ConnIds.test)
                    if status.signIn || row.authFlavor.hasPrefix("oauth") {
                        Button(status == .oauthPending ? "kernel.mcpUi.signIn" : "kernel.mcpUi.signInAgain") { Task { await model.signIn() } }
                            .disabled(offline || model.busy)
                            .accessibilityIdentifier(ConnIds.signIn)
                    }
                    Toggle("kernel.mcpUi.enable", isOn: Binding(get: { !row.disabled }, set: { on in Task { await model.setEnabled(on) } }))
                        .disabled(offline || model.busy)
                        .accessibilityIdentifier(ConnIds.enabled)
                }
            }
            Section {
                Picker(selection: Binding(get: { model.tab }, set: { t in Task { await model.setTab(t) } })) {
                    Text("kernel.mcpUi.sectionTools").tag(McpTab.tools)
                    Text("kernel.mcpUi.sectionUsage").tag(McpTab.usage)
                    Text("kernel.mcpUi.sectionActivity").tag(McpTab.activity)
                } label: { EmptyView() }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier(ConnIds.tabs)
                switch model.tab {
                case .tools: tools(editable: model.canManage && !offline)
                case .usage: usage
                case .activity: activity
                }
            }
            if model.canManage {
                Section {
                    ConnEditOnWeb(text: "native.connections.serverOnWeb") {
                        if let url = URL(string: "\(model.session.service.origin)/settings/connectors/mcp/\(model.id)") { openURL(url) }
                    }
                    Button("kernel.mcpUi.remove", role: .destructive) {
                        confirm = ConnConfirm(
                            id: row.id, title: CNT.format("native.connections.deleteServerTitle", row.displayName),
                            message: CNT.text("native.connections.deleteServerBody"), action: CNT.text("kernel.mcpUi.confirmDelete")
                        ) { Task { if await model.delete() { dismiss() } } }
                    }
                    .disabled(offline)
                    .accessibilityIdentifier(ConnIds.delete)
                }
            }
        }
    }

    @ViewBuilder
    private func tools(editable: Bool) -> some View {
        if let list = model.tools.value {
            if list.isEmpty { Hint(text: CNT.text("kernel.mcpUi.noToolsYet")) }
            ForEach(list, id: \.name) { t in ToolRow(tool: t, editable: editable) { d in Task { await model.setDecision(t.name, d) } } }
        } else {
            ConnLoadState(load: model.tools) { Task { await model.setTab(.tools) } }
        }
    }

    @ViewBuilder
    private var usage: some View {
        if let u = model.usage.value {
            LabeledContent("kernel.mcpUi.calls24h") { Text(verbatim: String(u.calls)) }
            LabeledContent("kernel.mcpUi.errors24h") { Text(verbatim: String(u.errors)) }
            LabeledContent("kernel.mcpUi.p95") { Text(verbatim: CNT.format("kernel.mcpUi.latencyMs", String(Int64(u.p95LatencyMs)))) }
            if !u.topTools.isEmpty {
                Text("kernel.mcpUi.topTools").font(.subheadline.weight(.semibold))
                ForEach(u.topTools, id: \.toolName) { t in LabeledContent { Text(verbatim: String(t.calls)) } label: { Text(verbatim: t.toolName) } }
            }
        } else {
            ConnLoadState(load: model.usage) { Task { await model.setTab(.usage) } }
        }
    }

    @ViewBuilder
    private var activity: some View {
        if let list = model.audit.value {
            if list.isEmpty { Hint(text: CNT.text("kernel.mcpUi.noAuditEvents")) }
            ForEach(list, id: \.id) { a in AdminRow(title: a.action, subtitle: relativeTime(a.timestamp)) }
        } else {
            ConnLoadState(load: model.audit) { Task { await model.setTab(.activity) } }
        }
    }
}

/// One tool: its decision (Auto, Ask, Never) for who can manage the server, or why it is unavailable.
private struct ToolRow: View {
    let tool: ListMcpManagerConnectionToolsDataItem
    let editable: Bool
    let decide: (ListMcpManagerToolPoliciesDataItemOverrideDecision?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: tool.name).font(.subheadline.weight(.semibold))
            if let d = tool.description_ { Text(verbatim: d).font(.footnote).foregroundStyle(.secondary) }
            if let reason = tool.unavailableReason {
                Text(verbatim: CNT.format("kernel.mcpUi.toolUnavailableReason", reason)).font(.footnote).foregroundStyle(.red)
            } else {
                Picker(selection: Binding(get: { tool.effectiveDecision }, set: { d in if let d { decide(d) } })) {
                    Text("kernel.mcpUi.decisionAuto").tag(ListMcpManagerToolPoliciesDataItemOverrideDecision?.some(.auto))
                    Text("kernel.mcpUi.decisionGate").tag(ListMcpManagerToolPoliciesDataItemOverrideDecision?.some(.gate))
                    Text("kernel.mcpUi.decisionDeny").tag(ListMcpManagerToolPoliciesDataItemOverrideDecision?.some(.deny))
                } label: { EmptyView() }
                    .pickerStyle(.segmented)
                    .disabled(!editable)
                    .accessibilityIdentifier(ConnIds.tool(tool.name) + ".decision")
                if tool.source?.wire == "override" && editable {
                    Button("kernel.mcpUi.resetTool") { decide(nil) }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier(ConnIds.resetTool(tool.name))
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.tool(tool.name))
    }
}

// ---- adding an MCP server -------------------------------------------------------------------

/// Add an MCP server (web McpAddFlow): the address, how to sign in (a token or headers in
/// secret fields, or the provider's page in the system browser), then the tools' default.
struct McpAddScreen: View {
    let app: AppModel
    @State var model: McpAddModel

    var body: some View {
        Form {
            Section {
                Text(verbatim: steps).font(.footnote).foregroundStyle(.secondary)
            }
            switch model.step {
            case .address: address
            case .signIn: signIn
            case .tools: toolsReview
            }
            if let e = model.error {
                Section { Text(verbatim: e).foregroundStyle(.red).accessibilityIdentifier(ConnIds.addError) }
            }
        }
        .navigationTitle(Text("kernel.mcpUi.addConnection"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ConnIds.add)
        .onChange(of: model.session.completions) { Task { await model.onCompleted() } }
        .onDisappear { model.abandon() }
    }

    private var steps: String {
        ["kernel.mcpUi.stepAddress", "kernel.mcpUi.stepSignIn", "kernel.mcpUi.stepTools"].enumerated()
            .map { (i, k) in (i == model.step.rawValue ? "● " : "○ ") + CNT.text(k) }.joined(separator: "   ")
    }

    private var offline: Bool { model.session.isOffline }

    @ViewBuilder
    private var address: some View {
        Section {
            TextField(text: $model.url) { Text("kernel.mcpUi.serverAddress") }
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                .accessibilityIdentifier(ConnIds.addUrl)
            Hint(text: CNT.text("kernel.mcpUi.serverAddressHint"))
        }
        Section {
            Button(model.busy ? "kernel.mcpUi.checking" : "kernel.mcpUi.continue") { Task { await model.check() } }
                .disabled(offline || model.busy || model.url.trimmingCharacters(in: .whitespaces).isEmpty)
                .accessibilityIdentifier(ConnIds.addCheck)
        }
    }

    private func discovery(_ mode: McpSignIn) -> String {
        switch mode {
        case .automatic: CNT.text("kernel.mcpUi.discoveryAutomatic")
        case .client: CNT.text("kernel.mcpUi.discoveryClient")
        case .token: CNT.text("kernel.mcpUi.discoveryToken")
        default: CNT.text("kernel.mcpUi.discoveryOpen")
        }
    }

    @ViewBuilder
    private var signIn: some View {
        if let probe = model.probe, let mode = model.signInMode {
            Section {
                Hint(text: discovery(mode))
                TextField(text: $model.name) { Text("kernel.mcpUi.displayName") }
                    .disabled(model.waiting)
                    .accessibilityIdentifier(ConnIds.addName)
            }
            if mode == .client {
                Section {
                    Text("kernel.mcpUi.redirectUrlLabel").font(.subheadline.weight(.semibold))
                    Text(verbatim: probe.callbackUrl).font(.caption.monospaced()).textSelection(.enabled)
                    Button("kernel.mcpUi.copy") {
                        UIPasteboard.general.string = probe.callbackUrl
                        model.session.notify(CNT.text("kernel.mcpUi.copied"))
                    }
                    .accessibilityIdentifier(ConnIds.copy("redirect"))
                    TextField(text: $model.clientId) { Text("kernel.mcpUi.clientId") }
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityIdentifier(ConnIds.addClientId)
                    ConnSecretField(
                        label: CNT.text(probe.requiresClientSecret ? "kernel.mcpUi.clientSecret" : "kernel.mcpUi.clientSecretOptional"),
                        id: ConnIds.addClientSecret) { model.secret("clientSecret", $0) }
                }
            }
            if mode == .token {
                Section { ConnSecretField(label: CNT.text("kernel.mcpUi.accessToken"), id: ConnIds.addToken) { model.secret("token", $0) } }
            }
            if !mode.isOAuth {
                Section {
                    Hint(text: CNT.text("kernel.mcpUi.headersHint"))
                    ForEach(Array(model.headerNames.indices), id: \.self) { i in
                        TextField(text: Binding(get: { model.headerNames.indices.contains(i) ? model.headerNames[i] : "" }, set: { if model.headerNames.indices.contains(i) { model.headerNames[i] = $0 } })) {
                            Text("kernel.mcpUi.headerName")
                        }
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityIdentifier(ConnIds.header(i))
                        ConnSecretField(label: CNT.text("kernel.mcpUi.headerValue"), id: ConnIds.headerValue(i)) { model.secret("header:\(i)", $0) }
                        Button("kernel.mcpUi.headerRemove", role: .destructive) { model.removeHeader(i) }
                            .accessibilityIdentifier(ConnIds.headerRemove(i))
                    }
                    Button("kernel.mcpUi.headerAdd") { model.addHeader() }.accessibilityIdentifier(ConnIds.addHeader)
                } header: { Text("kernel.mcpUi.headersLabel") }
            }
            if model.waiting {
                Section {
                    Text(verbatim: CNT.format("native.connections.waitingSignIn", model.name))
                    if model.stillWaiting { Hint(text: CNT.text("native.connections.notSignedInYet")) }
                    Button("kernel.mcpUi.iSignedIn") { Task { await model.checkSignedIn() } }
                        .disabled(offline || model.busy)
                        .accessibilityIdentifier(ConnIds.addSignedIn)
                    Button("kernel.mcpUi.openSignInAgain") { Task { await model.reopen() } }.disabled(offline)
                }
            } else {
                Section {
                    if mode.isOAuth { Hint(text: CNT.text("native.connections.signInBrowser")) }
                    Button(mode.isOAuth ? "kernel.mcpUi.signIn" : "kernel.mcpUi.connect") { Task { await model.connect() } }
                        .disabled(offline || model.busy)
                        .accessibilityIdentifier(ConnIds.addConnect)
                }
            }
        }
    }

    @ViewBuilder
    private var toolsReview: some View {
        Section { Hint(text: CNT.format("kernel.mcpUi.reviewToolCount", String(model.toolCount))) }
        Section {
            policyRow(.gateWrites, CNT.text("kernel.mcpUi.reviewPolicyGateWrites") + " · " + CNT.text("kernel.mcpUi.reviewRecommended"), "kernel.mcpUi.reviewPolicyGateWritesHint")
            policyRow(.gateAll, CNT.text("kernel.mcpUi.policyGateAll"), "kernel.mcpUi.reviewPolicyGateAllHint")
            policyRow(.auto, CNT.text("kernel.mcpUi.reviewPolicyAuto"), "kernel.mcpUi.reviewPolicyAutoWarn")
        } header: { Text("kernel.mcpUi.connectionDefaultPolicy") }
        Section {
            Button("kernel.mcpUi.done") {
                Task {
                    guard let id = await model.finish() else { return }
                    var path = app.path(for: .you)
                    if !path.isEmpty { path.removeLast() }
                    path.append(.connection(section: model.org ? "connectors" : "connected-tools", itemId: "mcp:\(id)"))
                    app.setPath(path, for: .you)
                }
            }
            .disabled(offline)
            .accessibilityIdentifier(ConnIds.addDone)
        }
    }

    private func policyRow(_ p: ListMcpManagerConnectionsDataItemConnectionDefaultPolicy, _ label: String, _ hint: String) -> some View {
        Button { model.policy = p } label: {
            HStack(alignment: .top) {
                Image(systemName: model.policy == p ? "largecircle.fill.circle" : "circle").foregroundStyle(.tint)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: label).foregroundStyle(.primary)
                    Text(verbatim: CNT.text(hint)).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityAddTraits(model.policy == p ? .isSelected : [])
        .accessibilityIdentifier(ConnIds.policy(p.wire))
    }
}
