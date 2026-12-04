// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// Search: the newest query always wins, an index starting up is never "No results",
/// chips from the unfiltered set, paging, recent searches per server and user.
@MainActor
final class SearchModelTests: XCTestCase {
    private var workspace: FakeWorkspaceClient!

    override func setUp() async throws {
        workspace = FakeWorkspaceClient()
    }

    private func hit(_ id: String, app: String = "kernel", type: String = "message") -> SearchHit {
        SearchHit(id: id, app: app, entityType: type, entityId: id, title: id, body: nil)
    }

    private func model() -> SearchModel {
        let made = SearchModel(workspace: workspace)
        made.debounce = .milliseconds(10)
        return made
    }

    func testASlowerAnswerToAnOlderQueryNeverReplacesTheNewerOne() async {
        workspace.searchAnswers["stu"] = .success(SearchPage(hits: [hit("old")], total: 1))
        workspace.searchAnswers["studio"] = .success(SearchPage(hits: [hit("new")], total: 1))
        workspace.gated = ["search:stu"]
        let search = model()
        search.type("stu")
        _ = await eventually { self.workspace.searches.contains { $0.query == "stu" } }
        search.type("studio")
        let newest = await eventually { if case .page(let hits, _, _) = search.results { hits.map(\.id) == ["new"] } else { false } }
        XCTAssertTrue(newest)
        workspace.open("search:stu")
        try? await Task.sleep(for: .milliseconds(60))
        guard case .page(let hits, _, _) = search.results else { return XCTFail("\(search.results)") }
        XCTAssertEqual(hits.map(\.id), ["new"])
    }

    func testAnIndexStartingUpIsNotNoResults() async {
        workspace.searchDefault = .failure(WorkspaceError(.server, status: 503))
        let search = model()
        search.submit("monitors")
        let done = await eventually { search.results == .unavailable }
        XCTAssertTrue(done)
    }

    func testAFailureSaysSoAndIsNotNoResults() async {
        workspace.searchDefault = .failure(WorkspaceError(.offline))
        var failures: [CoreFailure] = []
        let search = SearchModel(workspace: workspace, onFailure: { failures.append($0) })
        search.submit("monitors")
        let done = await eventually { search.results == .failed }
        XCTAssertTrue(done)
        XCTAssertEqual(failures, [.offline])
    }

    func testChipsComeFromTheUnfilteredSetAndASelectedChipStays() async {
        let all = [hit("a", app: "kernel", type: "message"), hit("b", app: "tickets", type: "ticket"), hit("c", app: "files", type: "file")]
        workspace.searchAnswers["monitors"] = .success(SearchPage(hits: all, total: 3))
        workspace.searchAnswers["monitors|0|tickets|"] = .success(SearchPage(hits: [all[1]], total: 1))
        let search = model()
        search.submit("monitors")
        _ = await eventually { if case .page = search.results { true } else { false } }
        XCTAssertEqual(search.chips.apps, ["files", "kernel", "tickets"])
        search.toggleApp("tickets")
        let filtered = await eventually { if case .page(let h, _, _) = search.results { h.map(\.id) == ["b"] } else { false } }
        XCTAssertTrue(filtered)
        XCTAssertEqual(search.chips.apps, ["files", "kernel", "tickets"], "turning a chip on keeps the others")
        // A new query: its own chips, none of the previous filters.
        workspace.searchAnswers["datasheet"] = .success(SearchPage(hits: [hit("d", app: "files", type: "file")], total: 1))
        search.type("datasheet")
        let fresh = await eventually { search.chips.apps == ["files"] }
        XCTAssertTrue(fresh)
        XCTAssertNil(search.app)
    }

    func testAnAppChipThatReadsLikeATypeIsLeftOutUnlessItIsOn() {
        let hits = [hit("a", app: "files", type: "file"), hit("b", app: "tickets", type: "ticket")]
        let label: (String) -> String = { $0 == "files" || $0 == "file" ? "Files" : $0 }
        XCTAssertEqual(SearchModel.chips(hits, selectedApp: nil, selectedType: nil, label: label).apps, ["tickets"])
        XCTAssertEqual(SearchModel.chips(hits, selectedApp: "files", selectedType: nil, label: label).apps, ["files", "tickets"])
        XCTAssertEqual(SearchModel.chips([], selectedApp: nil, selectedType: "task").types, ["task"])
    }

    func testPagingAppendsTheNextPageWithoutTwins() async {
        let first = (0..<20).map { hit("h\($0)") }
        workspace.searchAnswers["m|0||"] = .success(SearchPage(hits: first, total: 25))
        workspace.searchAnswers["m|20||"] = .success(SearchPage(hits: [hit("h19")] + (20..<25).map { hit("h\($0)") }, total: 25))
        let search = model()
        search.submit("m")
        _ = await eventually { if case .page = search.results { true } else { false } }
        search.loadMore()
        let all = await eventually { if case .page(let h, _, false) = search.results { h.count == 25 } else { false } }
        XCTAssertTrue(all)
        XCTAssertEqual(SearchModel.range(count: 25, total: 25), "1-25 of 25")
    }

    func testRecentSearchesAreKeptNewestFirstWithoutTwinsAndRemovable() async {
        let search = model()
        search.submit("Studio")
        search.submit("firmware")
        search.submit("studio")
        XCTAssertEqual(search.recent, ["studio", "firmware"])
        search.removeRecent("firmware")
        XCTAssertEqual(workspace.recentSearches, ["studio"])
        XCTAssertEqual(RecentSearches.key(origin: "https://a.example", userId: "u1"), "liaison.native.recentSearches@https://a.example#u1")
        XCTAssertNotEqual(RecentSearches.key(origin: "https://a.example", userId: "u1"), RecentSearches.key(origin: "https://b.example", userId: "u1"))
    }

    func testMessageHitsOpenTheirConversationRecordsTheirScreenAndOthersTheWebSearch() {
        var message = hit("m1")
        message.threadId = "t2"
        message.replyRootId = "r1"
        XCTAssertEqual(SearchRouting.destination(message, query: "x"), .thread(id: "t2", replyRootId: "r1", focusMessageId: "m1"))
        XCTAssertEqual(SearchRouting.destination(hit("t9", type: "thread"), query: "x"), .thread(id: "t9", replyRootId: nil, focusMessageId: nil))
        // A record the app shows opens its screen (P8 walk: a ticket hit said "coming version").
        XCTAssertEqual(SearchRouting.destination(hit("1042", app: "tickets", type: "ticket"), query: "x"), .ticket(id: "1042"))
        XCTAssertEqual(SearchRouting.destination(hit("k1", app: "knowledge", type: "document"), query: "x"), .knowledgeDocument(id: "k1"))
        XCTAssertEqual(SearchRouting.destination(hit("p1", app: "projects", type: "task"), query: "x"), .task(projectId: nil, taskId: "p1"))
        XCTAssertEqual(SearchRouting.destination(hit("f1", app: "social", type: "finding"), query: "studio monitors"),
                       .elsewhere(webPath: "/search?q=studio%20monitors"))
    }
}
