// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The add-on parity gate's session path is Debug only: a Release build compiles no code that
/// reads `-parityServer` / `-paritySession` / `-parityPlan` / `-parityOnly` or writes a session
/// from them (apps/native/parity/README.md; Android's twin is ParityHarnessGuardTest). Every
/// mention in the app's sources sits inside an `#if DEBUG` branch.
final class ParityHarnessGuardTests: XCTestCase {
    private static let appSources = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() // ios/
        .appendingPathComponent("Liaison", isDirectory: true)

    private static let names = ["parityServer", "paritySession", "parityPlan", "parityOnly",
                                "ParityGateLaunch", "ParityGateRun"]

    /// The lines of [source] outside any `#if DEBUG` branch that name the harness.
    static func releaseMentions(_ source: String) -> [String] {
        // One entry per open `#if`: whether the branch being read is a DEBUG one.
        var stack: [Bool] = []
        var found: [String] = []
        for raw in source.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("#if ") {
                stack.append(line.replacingOccurrences(of: " ", with: "") == "#ifDEBUG")
            } else if line.hasPrefix("#else") {
                // `#elseif` / `#else`: never the DEBUG branch (counted as Release, the strict side).
                if !stack.isEmpty { stack[stack.count - 1] = false }
            } else if line.hasPrefix("#endif") {
                if !stack.isEmpty { stack.removeLast() }
            } else if !line.hasPrefix("//"), !stack.contains(true), names.contains(where: line.contains) {
                found.append(line)
            }
        }
        return found
    }

    func testReleaseBuildsCompileNoParityHarness() throws {
        let files = try XCTUnwrap(FileManager.default.enumerator(at: Self.appSources, includingPropertiesForKeys: nil))
            .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        XCTAssertGreaterThan(files.count, 100, "the app's sources were found")
        var mentioned = 0
        for file in files {
            let source = try String(contentsOf: file, encoding: .utf8)
            if Self.names.contains(where: source.contains) { mentioned += 1 }
            XCTAssertEqual(Self.releaseMentions(source), [], "\(file.lastPathComponent): outside #if DEBUG")
        }
        XCTAssertGreaterThanOrEqual(mentioned, 2, "the harness and its launch hooks are scanned")
    }

    func testTheScanSeesAMentionOutsideDebug() {
        XCTAssertEqual(Self.releaseMentions("#if DEBUG\nlet a = \"parityServer\"\n#else\nlet b = \"paritySession\"\n#endif\n"),
                       [#"let b = "paritySession""#])
        XCTAssertEqual(Self.releaseMentions("#if os(iOS)\nParityGateRun.shared.start(m)\n#endif"), ["ParityGateRun.shared.start(m)"])
        XCTAssertEqual(Self.releaseMentions("#if DEBUG\n#if os(iOS)\nParityGateRun.shared.start(m)\n#endif\n#endif"), [])
    }
}
