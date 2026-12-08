// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// Files shared from another app: copied in, handed to one conversation once, gone on Cancel.
@MainActor
final class SharedInboxTests: XCTestCase {
    private var root: URL!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("shared-in-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testAFileIsCopiedTakenOnceAndCancelDeletesTheCopies() throws {
        let inbox = SharedInbox(folder: root.appendingPathComponent("inbox"))
        let source = root.appendingPathComponent("quote.pdf")
        try Data("pdf".utf8).write(to: source)
        XCTAssertTrue(inbox.receive(source))
        XCTAssertEqual(inbox.pending.map(\.filename), ["quote.pdf"])
        XCTAssertTrue(FileManager.default.fileExists(atPath: source.path), "a file outside the Inbox is copied, never moved")
        let taken = inbox.take()
        XCTAssertEqual(taken.count, 1)
        XCTAssertEqual(try Data(contentsOf: taken[0].url), Data("pdf".utf8))
        XCTAssertTrue(inbox.take().isEmpty, "the next conversation opened does not take it again")
        XCTAssertTrue(inbox.receive(source))
        let copy = inbox.pending[0].url
        inbox.cancel()
        XCTAssertTrue(inbox.pending.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: copy.path))
    }

    func testOnlyFileUrlsAreTakenAndAtMostTen() throws {
        let inbox = SharedInbox(folder: root.appendingPathComponent("inbox"))
        XCTAssertFalse(inbox.receive(URL(string: "https://example.com/a.pdf")!))
        let source = root.appendingPathComponent("a.txt")
        try Data("a".utf8).write(to: source)
        for _ in 0..<SharedInbox.maxFiles { XCTAssertTrue(inbox.receive(source)) }
        XCTAssertFalse(inbox.receive(source))
        XCTAssertEqual(inbox.pending.count, SharedInbox.maxFiles)
        inbox.cancel()
    }
}
