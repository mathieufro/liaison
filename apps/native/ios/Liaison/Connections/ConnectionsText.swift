// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Accessibility identifiers of the connections and AI screens (the same ids as Android's test tags).
enum ConnIds {
    static let youRow = "you.connections"
    static let index = "conn.index"
    static func section(_ id: String) -> String { "conn.section.\(id)" }
    static let computers = "conn.computers"
    static func computer(_ id: String) -> String { "conn.computer.\(id)" }
    static let computerPage = "conn.computerPage"
    static let remove = "conn.remove"
    static let confirm = "conn.confirm"
    static let confirmCancel = "conn.confirm.cancel"
    static let tools = "conn.connectedTools"
    static func copy(_ what: String) -> String { "conn.copy.\(what)" }
    static func client(_ id: String) -> String { "conn.client.\(id)" }
    static func revoke(_ id: String) -> String { "conn.client.\(id).revoke" }
    static func server(_ id: String) -> String { "conn.server.\(id)" }
    static let addServer = "conn.server.add"
    static let serverPage = "conn.serverPage"
    static let tabs = "conn.server.tabs"
    static func tool(_ name: String) -> String { "conn.tool.\(name)" }
    static func decision(_ tool: String, _ d: String) -> String { "conn.tool.\(tool).\(d)" }
    static func resetTool(_ name: String) -> String { "conn.tool.\(name).reset" }
    static let test = "conn.server.test"
    static let signIn = "conn.server.signIn"
    static let enabled = "conn.server.enabled"
    static let delete = "conn.server.delete"
    static let add = "conn.add"
    static let addUrl = "conn.add.url"
    static let addCheck = "conn.add.check"
    static let addName = "conn.add.name"
    static let addToken = "conn.add.token"
    static let addClientId = "conn.add.clientId"
    static let addClientSecret = "conn.add.clientSecret"
    static func header(_ i: Int) -> String { "conn.add.header.\(i)" }
    static func headerValue(_ i: Int) -> String { "conn.add.header.\(i).value" }
    static func headerRemove(_ i: Int) -> String { "conn.add.header.\(i).remove" }
    static let addHeader = "conn.add.header.add"
    static let addConnect = "conn.add.connect"
    static let addSignedIn = "conn.add.signedIn"
    static func policy(_ p: String) -> String { "conn.add.policy.\(p)" }
    static let addDone = "conn.add.done"
    static let addError = "conn.add.error"
    static let failed = "conn.failed"
    static let loading = "conn.loading"
    static let editOnWeb = "conn.editOnWeb"
    static let sessions = "conn.sessions"
    // connectors
    static let connectors = "conn.connectors"
    static func card(_ app: String) -> String { "conn.connector.\(app)" }
    static let connectorPage = "conn.connectorPage"
    static func connection(_ name: String) -> String { "conn.connection.\(name)" }
    static func account(_ id: String) -> String { "conn.account.\(id)" }
    static func disconnect(_ id: String) -> String { "conn.account.\(id).disconnect" }
    static func connect(_ name: String) -> String { "conn.connection.\(name).connect" }
    static let connectorSettings = "conn.connector.settings"
    static let form = "conn.form"
    static func field(_ name: String) -> String { "conn.form.field.\(name)" }
    static let orgMode = "conn.form.org"
    static let displayName = "conn.form.displayName"
    static let clientId = "conn.form.clientId"
    static let clientSecret = "conn.form.clientSecret"
    static let submit = "conn.form.submit"
    // AI
    static let models = "ai.models"
    static func auto(_ key: String) -> String { "ai.auto.\(key)" }
    static let autoDefault = "ai.auto.default"
    static func reasoning(_ level: String) -> String { "ai.reasoning.\(level)" }
    static func provider(_ p: String) -> String { "ai.provider.\(p)" }
    static func addKey(_ p: String) -> String { "ai.provider.\(p).addKey" }
    static func keyField(_ p: String) -> String { "ai.provider.\(p).key" }
    static func saveKey(_ p: String) -> String { "ai.provider.\(p).save" }
    static func cancelKey(_ p: String) -> String { "ai.provider.\(p).cancel" }
    static func recheck(_ p: String) -> String { "ai.provider.\(p).recheck" }
    static func removeKey(_ p: String) -> String { "ai.provider.\(p).remove" }
    static func model(_ key: String) -> String { "ai.model.\(key)" }
    static func modelSwitch(_ key: String) -> String { "ai.model.\(key).switch" }
    static func modelRemove(_ key: String) -> String { "ai.model.\(key).remove" }
    static func aiServer(_ id: String) -> String { "ai.server.\(id)" }
    static func aiServerRemove(_ id: String) -> String { "ai.server.\(id).remove" }
    static func voice(_ key: String) -> String { "ai.voice.\(key)" }
    static let budget = "ai.history.budget"
    static let budgetSave = "ai.history.save"
    static let budgetReset = "ai.history.reset"
    static let warm = "ai.history.warm"
    static let hostInput = "ai.hosts.input"
    static let hostAdd = "ai.hosts.add"
    static func host(_ h: String) -> String { "ai.hosts.\(h)" }
    static func hostRemove(_ h: String) -> String { "ai.hosts.\(h).remove" }
    static let hostsReset = "ai.hosts.reset"
    static let behavior = "ai.behavior"
    static let protection = "ai.behavior.protection"
    static func media(_ surface: String, _ kind: String) -> String { "ai.behavior.media.\(surface).\(kind)" }
}

/// Opens a connections screen on the current session (a calm placeholder before sign-in).
struct ConnHost<Content: View>: View {
    let app: AppModel
    @ViewBuilder let content: (ConnectionsSession) -> Content

    var body: some View {
        if let session = app.connections {
            content(session)
                .toast(Binding(get: { session.notice }, set: { session.notice = $0 }))
        } else {
            ProgressView()
        }
    }
}

enum ConnFormat {
    static func sectionTitle(_ s: ConnectionsSection) -> String {
        switch s {
        case .computers: CNT.text("kernel.nav.section.computers")
        case .connectedTools: CNT.text("kernel.nav.section.connectedTools")
        case .connectors: CNT.text("kernel.nav.section.connectors")
        case .aiModels: CNT.text("kernel.nav.section.models")
        case .agentBehavior: CNT.text("kernel.nav.section.agentBehavior")
        }
    }

    static func sectionSymbol(_ s: ConnectionsSection) -> String {
        switch s {
        case .computers: "desktopcomputer"
        case .connectedTools: "point.3.connected.trianglepath.dotted"
        case .connectors: "puzzlepiece.extension"
        case .aiModels: "cpu"
        case .agentBehavior: "shield.lefthalf.filled"
        }
    }

    static func presence(_ p: any Presence) -> String {
        switch onEnum(of: p) {
        case .online: CNT.text("kernel.computers.status.online")
        case .lastSeen(let l): CNT.format("kernel.computers.status.lastSeen", relativeTime(l.at))
        case .never: CNT.text("kernel.computers.status.neverSeen")
        }
    }

    /// "Online · 2 sessions running · 1 waiting on you · 2 folders · 1 agent".
    static func line(_ c: ComputerRow) -> String {
        var parts = [presence(c.presence)]
        parts.append(c.running == 1 ? CNT.text("kernel.computers.status.runningOne") : CNT.format("kernel.computers.status.running", String(c.running)))
        if c.waiting > 0 { parts.append(CNT.format("kernel.computers.status.waiting", String(c.waiting))) }
        parts.append(c.folders.count == 1 ? CNT.text("kernel.computers.status.foldersOne") : CNT.format("kernel.computers.status.folders", String(c.folders.count)))
        parts.append(c.agents.count == 1 ? CNT.text("kernel.computers.status.agentsOne") : CNT.format("kernel.computers.status.agents", String(c.agents.count)))
        return parts.joined(separator: " · ")
    }

    static func level(_ level: String) -> String {
        switch level {
        case "strict": CNT.text("kernel.computers.agents.short.strict")
        case "open": CNT.text("kernel.computers.agents.short.open")
        default: CNT.text("kernel.computers.agents.short.standard")
        }
    }

    static func status(_ row: ListMcpManagerConnectionsDataItem) -> String {
        if row.secretsUnreadable { return CNT.text("kernel.mcpUi.chipSecretsUnreadable") }
        switch SwiftConnections.shared.mcpStatus(row: row) {
        case .connected: return CNT.text("kernel.mcpUi.chipConnected")
        case .connecting: return CNT.text("kernel.mcpUi.chipConnecting")
        case .oauthPending: return CNT.text("kernel.mcpUi.chipNotSignedIn")
        case .needsReauth: return CNT.text("kernel.mcpUi.chipSignInAgain")
        case .failed: return CNT.text("kernel.mcpUi.chipFailed")
        case .disabled: return CNT.text("kernel.mcpUi.chipDisabled")
        default: return CNT.text("kernel.mcpUi.chipNotChecked")
        }
    }

    static func chip(_ c: ModelChip) -> String {
        switch c {
        case .auto: CNT.text("kernel.aiModels.chipAuto")
        case .tools: CNT.text("kernel.aiModels.chipTools")
        case .noTools: CNT.text("kernel.aiModels.chipNoTools")
        case .reasoning: CNT.text("kernel.aiModels.chipReasoning")
        case .gone: CNT.text("kernel.aiModels.chipGone")
        case .keyRemoved: CNT.text("kernel.aiModels.keyRemoved")
        }
    }

    /// A price per million tokens in euros, in the device's locale (web `money`).
    static func money(_ value: String?) -> String {
        guard let value, let n = Decimal(string: value, locale: Locale(identifier: "en_US_POSIX")) else { return "" }
        return n.formatted(.currency(code: "EUR").precision(.fractionLength(2)))
    }

    static func multiplier(_ v: Double) -> String {
        v >= 10 || v == v.rounded() ? String(Int64(v)) : String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), v)
    }
}

/// A read that failed (never an empty state), or the loading line.
struct ConnLoadState<T>: View {
    let load: ConnLoad<T>
    let retry: () -> Void

    var body: some View {
        switch load.problem {
        case .noAccess?:
            ContentUnavailableView("native.connections.noRight", systemImage: "lock")
                .accessibilityIdentifier(ConnIds.failed)
        case .offline?:
            ErrorState(title: "native.connections.offlineRead", id: ConnIds.failed, retry: retry)
        case .gone?, .failed?:
            ErrorState(title: "native.connections.loadFailed", id: ConnIds.failed, retry: retry)
        case nil:
            ProgressView("kernel.loading").frame(maxWidth: .infinity).padding()
                .accessibilityIdentifier(ConnIds.loading)
        }
    }
}

/// A secret field (P5 item 14): masked, no suggestions, no autocorrect, no password autofill
/// or saving. Its text lives only in this view's state and goes straight to [onValue], which
/// keeps it as a SecretText; it is never put back on screen, cached or logged.
struct ConnSecretField: View {
    let label: String
    let id: String
    let onValue: (String) -> Void
    @State private var text = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            SecureField(text: $text) { Text(verbatim: label) }
                .textContentType(.oneTimeCode)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .privacySensitive()
                .accessibilityIdentifier(id)
                .onChange(of: text) { _, v in onValue(v) }
            Text("native.connections.secretHint").font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// One alert for a destructive action, naming its target (P5 item 15).
struct ConnConfirm: Identifiable {
    let id: String
    let title: String
    var message: String?
    let action: String
    let perform: () -> Void
}

extension View {
    func connConfirm(_ confirm: Binding<ConnConfirm?>) -> some View {
        alert(
            Text(verbatim: confirm.wrappedValue?.title ?? ""),
            isPresented: Binding(get: { confirm.wrappedValue != nil }, set: { if !$0 { confirm.wrappedValue = nil } }),
            presenting: confirm.wrappedValue
        ) { c in
            Button(role: .destructive) { c.perform() } label: { Text(verbatim: c.action) }
                .accessibilityIdentifier(ConnIds.confirm)
            Button("kernel.common.cancel", role: .cancel) {}
                .accessibilityIdentifier(ConnIds.confirmCancel)
        } message: { c in
            if let m = c.message { Text(verbatim: m) }
        }
    }
}

/// "Edit on desktop or web": the part the phone does not change, opened in the browser.
struct ConnEditOnWeb: View {
    let text: LocalizedStringKey
    let open: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(text).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Button(action: open) { Label("native.connections.editOnWeb", systemImage: "arrow.up.forward.app") }
                .accessibilityIdentifier(ConnIds.editOnWeb)
        }
    }
}
