// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P5 T5.7 Connections and AI on iOS: the screen models over the stand-in server (sections by
/// scope, computers removed once, clients revoked, the MCP add flow with its sign-in coming
/// back through the handoff, connectors and their accounts, AI settings with Auto's guard,
/// agent behavior put back after a refusal, offline writes refused) and the core's links.
@MainActor
final class ConnectionsTests: XCTestCase {
    private var offline = false

    private func session(_ configure: (StubConnectionsService) -> Void = { _ in }) -> (ConnectionsSession, StubConnectionsService, StubConnBrowser) {
        let service = StubConnectionsService()
        service.member = false
        configure(service)
        let browser = StubConnBrowser()
        return (ConnectionsSession(service: service, browser: browser) { [unowned self] in self.offline }, service, browser)
    }

    override func setUp() {
        super.setUp()
        offline = false
    }

    // ---- sections and links -----------------------------------------------------------------

    func testSectionsFollowTheScopesInWebOrder() async {
        let (s, service, _) = session()
        let index = ConnectionsIndexModel(session: s)
        await index.start()
        XCTAssertEqual(index.sections?.map(\.id), ["computers", "connected-tools", "ai-models", "agent-behavior", "connectors"])
        service.member = true
        let member = ConnectionsIndexModel(session: s)
        await member.start()
        XCTAssertEqual(member.sections?.map(\.id), ["computers", "connected-tools", "connectors"], "a member with a connector's settings scope; no models")
    }

    func testConnectionLinksOpenUnderYouWithTheSectionThenTheItem() {
        let acme = ServerAddress(origin: "https://acme.liaison.sh", host: "acme.liaison.sh", isLiaisonCloud: true)
        guard case .open(_, let tab, let path, _) = CoreRouting.route(link: "https://acme.liaison.sh/settings/computers/n1", current: acme, signedIn: [acme]) else {
            return XCTFail("not routed")
        }
        XCTAssertEqual(tab, .you)
        XCTAssertEqual(path.last, .connection(section: "computers", itemId: "n1"))
        XCTAssertTrue(path.contains(.connection(section: "computers", itemId: nil)), "back goes to the list")
        guard case .open(_, _, let path2, _) = CoreRouting.route(link: "https://acme.liaison.sh/settings/connectors/mcp/m1", current: acme, signedIn: [acme]) else {
            return XCTFail("not routed")
        }
        XCTAssertEqual(path2.last, .connection(section: "connectors", itemId: "mcp:m1"))
        guard case .open(_, _, let path3, _) = CoreRouting.route(link: "https://acme.liaison.sh/settings/nodes", current: acme, signedIn: [acme]) else {
            return XCTFail("not routed")
        }
        XCTAssertEqual(path3.last, .connection(section: "computers", itemId: nil), "the old Nodes address is Computers")
    }

    func testAnOAuthHandoffLinkIsNeverRouted() {
        let acme = ServerAddress(origin: "https://acme.liaison.sh", host: "acme.liaison.sh", isLiaisonCloud: true)
        XCTAssertTrue(SwiftConnections.shared.isOAuthLink(link: "liaison://oauth-complete?code=c&state=s"))
        XCTAssertEqual(CoreRouting.route(link: "liaison://oauth-complete?code=c&state=s", current: acme, signedIn: [acme]), .ignored)
    }

    // ---- computers --------------------------------------------------------------------------

    func testComputersReadThenRemoveOnceAndOfflineRemoveIsRefused() async {
        let (s, service, _) = session()
        let model = ComputersModel(session: s)
        await model.start()
        XCTAssertEqual(model.rows.value?.count, 2)
        let mac = model.rows.value!.first { $0.id == ConnFixtures.mac }!
        XCTAssertTrue(ConnFormat.line(mac).contains("·"))
        offline = true
        let refused = await model.remove(mac)
        XCTAssertFalse(refused)
        XCTAssertFalse(service.calls.contains { $0.hasPrefix("removeComputer") }, "offline: nothing sent")
        offline = false
        let gone = await model.remove(mac)
        XCTAssertTrue(gone)
        XCTAssertEqual(service.calls.filter { $0.hasPrefix("removeComputer") }.count, 1)
        XCTAssertEqual(model.rows.value?.map(\.id), [ConnFixtures.laptop])
    }

    func testAFailedReadIsNeverAnEmptyList() async {
        let (s, _, _) = session { $0.offlineReads = true }
        let model = ComputersModel(session: s)
        await model.start()
        XCTAssertNil(model.rows.value, "no list drawn")
        XCTAssertEqual(model.rows.problem, .offline)
    }

    // ---- connected tools --------------------------------------------------------------------

    func testConnectedToolsRevokeAClientAndListYourServers() async {
        let (s, service, _) = session()
        let model = ConnectedToolsModel(session: s)
        await model.start()
        XCTAssertEqual(model.snippets.value?.serverUrl, "https://acme.liaison.sh/mcp")
        XCTAssertEqual(model.servers.value?.map(\.id), [ConnFixtures.linear], "only your own servers")
        let client = model.clients.value!.first!
        await model.revoke(client)
        XCTAssertTrue(service.calls.contains("revokeClient:\(ConnFixtures.client)"))
        XCTAssertEqual(model.clients.value?.count, 0)
    }

    // ---- MCP add flow -----------------------------------------------------------------------

    func testAddATokenServerWithItsTokenKeptOutOfTheState() async {
        let (s, service, _) = session()
        let model = McpAddModel(session: s, org: false)
        model.url = "https://mcp.linear.app/mcp"
        await model.check()
        XCTAssertEqual(model.step, .signIn)
        XCTAssertEqual(model.name, "Linear")
        // Connect without a token: the problem is told, nothing sent.
        await model.connect()
        XCTAssertFalse(service.calls.contains { $0.hasPrefix("add:") })
        model.secret("token", "tok-SECRET-2")
        XCTAssertTrue(model.tokenTyped)
        await model.connect()
        XCTAssertEqual(model.step, .tools)
        XCTAssertEqual(model.toolCount, 3)
        model.policy = .gateAll
        let id = await model.finish()
        XCTAssertNotNil(id)
        XCTAssertTrue(service.calls.contains { $0.hasSuffix(":gate_all") })
        XCTAssertFalse(dumped(model).contains("tok-SECRET-2"))
    }

    func testAnOAuthServerSignsInThroughTheBrowserAndTheHandoffLink() async {
        let (s, service, browser) = session()
        let model = McpAddModel(session: s, org: false)
        model.url = "https://oauth.example.com/mcp"
        await model.check()
        XCTAssertEqual(model.signInMode, .automatic)
        await model.connect()
        XCTAssertEqual(browser.opened, ["https://mcp.example.com/authorize"], "the provider's page in the system browser")
        XCTAssertTrue(service.calls.contains("completeOAuth"))
        XCTAssertEqual(model.step, .tools, "signed in, tested, on to the tools")
    }

    func testLeavingMidSignInRemovesTheServer() async {
        let (s, service, _) = session()
        let model = McpAddModel(session: s, org: false)
        model.url = "https://oauth.example.com/mcp"
        await model.check()
        // Stop before the link comes back: the stand-in browser returns nothing.
        let quiet = QuietBrowser()
        let s2 = ConnectionsSession(service: service, browser: quiet) { false }
        let m2 = McpAddModel(session: s2, org: false)
        m2.url = model.url
        await m2.check()
        await m2.connect()
        XCTAssertTrue(m2.waiting)
        m2.abandon()
        for _ in 0..<20 where !service.calls.contains(where: { $0.hasPrefix("discard:") }) { await Task.yield() }
        XCTAssertTrue(service.calls.contains { $0.hasPrefix("discard:") }, "a server never signed in to is removed")
    }

    func testARefusedAddressSaysWhyInTheServersWords() async {
        let (s, _, _) = session()
        let model = McpAddModel(session: s, org: false)
        model.url = "https://refuse.example.com/mcp"
        await model.check()
        XCTAssertEqual(model.step, .address)
        XCTAssertEqual(model.error, "This address does not answer as an MCP server.")
    }

    // ---- one MCP server ---------------------------------------------------------------------

    func testServerTabsDecisionsAndDelete() async {
        let (s, service, _) = session()
        let model = McpServerModel(session: s, id: ConnFixtures.linear)
        await model.start()
        XCTAssertTrue(model.canManage, "your own server")
        XCTAssertEqual(model.tools.value?.count, 3)
        await model.setDecision("create_issue", .deny)
        XCTAssertTrue(service.calls.contains("decision:create_issue:deny"))
        await model.setTab(.usage)
        XCTAssertEqual(model.usage.value?.calls, 42)
        let gone = await model.delete()
        XCTAssertTrue(gone)
    }

    func testAnOrgServerIsReadOnlyForAMember() async {
        let (s, _, _) = session { $0.member = true }
        let model = McpServerModel(session: s, id: ConnFixtures.orgServer)
        await model.start()
        XCTAssertFalse(model.canManage, "no Test, Sign in, switch or Delete without the right")
    }

    // ---- connectors -------------------------------------------------------------------------

    func testConnectorsCardsAccountsAndDisconnect() async {
        let (s, service, _) = session()
        let list = ConnectorsModel(session: s)
        await list.start()
        XCTAssertEqual(list.cards.value?.map(\.app), ["gitlab", "google-drive", "database"])
        XCTAssertEqual(list.servers.value?.map(\.id), [ConnFixtures.orgServer], "the organization's servers for an org admin")
        let model = ConnectorModel(session: s, app: "gitlab")
        await model.start()
        let account = model.connections.value!.first!.accounts.value!.first!
        await model.disconnect(account)
        XCTAssertTrue(service.calls.contains("disconnect:\(ConnFixtures.gitlabAccount)"))
        XCTAssertEqual(model.connections.value?.first?.accounts.value?.count, 0)
    }

    func testCredentialsFormRequiresItsFieldsThenConnects() async {
        let (s, service, _) = session()
        let model = ConnectFormModel(session: s, app: "gitlab", connection: "api")
        await model.start()
        XCTAssertTrue(model.canOrg)
        XCTAssertEqual(model.form.value?.fields.first { $0.name == "token" }?.secret, true)
        var done = await model.submit()
        XCTAssertFalse(done)
        XCTAssertEqual(s.notice?.text, "Base URL is required.")
        model.plain["baseUrl"] = "https://gitlab.example.com"
        model.secret("token", "pw-SECRET-4")
        done = await model.submit()
        XCTAssertTrue(done)
        XCTAssertEqual(service.sent.last, "credentials:gitlab:token")
        XCTAssertFalse(dumped(model).contains("pw-SECRET-4"))
    }

    func testAnOAuthConnectionClosesWhenTheHandoffComesBack() async {
        let (s, _, browser) = session()
        let model = ConnectFormModel(session: s, app: "google-drive", connection: "google")
        await model.start()
        XCTAssertEqual(model.form.value?.isOAuth, true)
        let done = await model.submit()
        XCTAssertTrue(done)
        XCTAssertEqual(browser.opened, ["https://accounts.example.com/authorize"])
    }

    // ---- AI models --------------------------------------------------------------------------

    func testAiModelsKeyWriteOnlyAndAutoGuard() async {
        let (s, service, _) = session()
        let model = AiModelsModel(session: s)
        await model.start()
        let view = SwiftConnections.shared.aiModels(data: model.models.value!, ownServerLabel: "Own")
        XCTAssertEqual(SwiftConnections.shared.lockedProviders(view: view, managed: false).map(\.provider.provider), ["openai"])
        model.openKey("openai")
        model.typeKey("sk-SECRET-1")
        XCTAssertTrue(model.keyTyped)
        await model.saveKey("openai", label: "OpenAI")
        XCTAssertNil(model.keyFor, "the form closes")
        XCTAssertFalse(model.keyTyped, "nothing of the key is kept")
        XCTAssertEqual(service.sent.last, "key:openai:typed")
        XCTAssertFalse(dumped(model).contains("sk-SECRET-1"))
        // Switching off the model Auto runs: the server's guard, told calmly.
        await model.setModel("anthropic:claude-y", on: false)
        XCTAssertEqual(s.notice?.text, CNT.text("kernel.aiModels.autoLocked"))
        await model.setBudget(80_000)
        XCTAssertEqual(model.history.value?.budgetTokens?.int64Value, 80_000)
    }

    func testOfflineAiWritesAreRefused() async {
        let (s, service, _) = session()
        let model = AiModelsModel(session: s)
        await model.start()
        offline = true
        await model.setAuto("anthropic:claude-s")
        XCTAssertFalse(service.calls.contains { $0.hasPrefix("auto:") })
        XCTAssertEqual(s.notice?.text, CNT.text("native.connections.offlineWrite"))
    }

    // ---- agent behavior ---------------------------------------------------------------------

    func testARefusedToggleReturnsToTheSavedValue() async {
        let (s, service, _) = session()
        let model = AgentBehaviorModel(session: s)
        await model.start()
        XCTAssertEqual(model.protection.value, "standard")
        service.failNext = .http(500)
        await model.setProtection(false)
        XCTAssertEqual(model.protection.value, "standard", "never a value the server refused")
        await model.setProtection(false)
        XCTAssertEqual(model.protection.value, "off")
        await model.flipMedia(.mail, .video)
        XCTAssertEqual(model.media.value?.mail.video, true)
    }
}

/// Everything a model holds, private fields included, as `dump` prints it (a SecretText prints its mask).
func dumped(_ value: Any) -> String {
    var out = ""
    dump(value, to: &out, maxDepth: 6)
    return out
}

/// A browser whose page never comes back (the person left it open).
@MainActor
private final class QuietBrowser: ConnBrowser {
    func signIn(_ url: String) async -> String? { nil }
}
