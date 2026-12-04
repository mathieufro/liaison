// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P5 item 14 on iOS, end to end over the live client: a secret typed on the phone (an AI key,
/// an MCP token and header value, a connection's password, an OAuth client secret) goes to the
/// server in a request body and nowhere else: not in a URL or header, a log line, the screen
/// model's state, a notice, or the device cache.
@MainActor
final class ConnectionsSecretsTests: XCTestCase {
    private let secrets = ["sk-ant-SECRET-1", "tok-SECRET-2", "hdr-SECRET-3", "pw-SECRET-4", "cs-SECRET-5"]

    override func tearDown() {
        RecordingURLProtocol.reset()
        super.tearDown()
    }

    func testATypedSecretReachesTheRequestBodyOnly() async throws {
        RecordingURLProtocol.answer = { path in
            switch true {
            case path == "/api/settings/ai/keys": (400, #"{"error":{"message":"The provider refused this key","code":"invalid_key"}}"#)
            case path == "/api/mcp-manager/connections": (200, #"{"id":"m1"}"#)
            case path.hasSuffix("/test"): (503, #"{"ok":false,"durationMs":1,"error":{"code":"x","message":"Unauthorized"}}"#)
            case path.hasSuffix("/credentials"): (400, #"{"error":{"message":"Those credentials did not work","code":"bad"}}"#)
            case path.hasSuffix("/oauth-client"): (200, #"{"data":{"clientId":"c","configured":true,"created":true,"reconnectToMove":0}}"#)
            case path.hasSuffix("/authorize"): (200, #"{"data":{"redirectUrl":"https://p.example.com/a"}}"#)
            default: (200, #"{"data":{"ok":true}}"#)
            }
        }
        let logger = RecordingLogger()
        let origin = try XCTUnwrap(ServerOrigin.companion.parse(input: "https://liaison.example.com", allowEmulatorHost: false))
        let connection = SwiftConnectionsCalls.shared.recordedConnection(origin: origin, logger: logger) { config in
            config.protocolClasses = [RecordingURLProtocol.self]
        }
        try await connection.auth.saveSession(accessToken: "A0", refreshToken: "R0")
        let service = LiveConnectionsService(connection: connection)
        let session = ConnectionsSession(service: service, browser: NoBrowser()) { false }
        var notices: [String] = []

        // An AI key, typed into the AI models screen.
        let ai = AiModelsModel(session: session)
        ai.openKey("anthropic")
        ai.typeKey(secrets[0])
        await ai.saveKey("anthropic", label: "Anthropic")
        notices.append(session.notice?.text ?? "")

        // An MCP server's token and a custom header value, typed into the add flow.
        let probe = SwiftConnectionsJson.shared.probe(json: ConnFixtures.probeJSON("bearer"))
        let draft = SwiftConnections.shared.mcpDraft(
            url: "https://mcp.example.com/mcp", probe: probe, name: "", token: SwiftConnections.shared.secret(text: secrets[1]), clientId: "",
            clientSecret: SwiftConnections.shared.secret(text: ""), headerNames: ["X-Key"], headerValues: [SwiftConnections.shared.secret(text: secrets[2])])
        let added = try await service.add(draft, org: false, key: "k2")

        // A connection's password, typed into the connect form.
        let tokenForm = SwiftConnections.shared.connectForm(app: "gitlab", connection: SwiftConnectionsJson.shared.connections(json: ConnFixtures.gitlabConnectionsJSON)[0])
        let creds = try await service.connectWithCredentials(
            tokenForm, orgMode: false, displayName: "", plain: ["baseUrl": "https://g.example.com"], secrets: ["token": SwiftConnections.shared.secret(text: secrets[3])])

        // An OAuth client secret, typed before the provider's sign-in.
        let oauthForm = SwiftConnections.shared.connectForm(app: "google-drive", connection: SwiftConnectionsJson.shared.connections(json: ConnFixtures.driveConnectionsJSON)[0])
        let signIn = try await service.connectWithOAuth(oauthForm, orgMode: false, vars: [:], clientId: "cid", clientSecret: SwiftConnections.shared.secret(text: secrets[4]))
        service.cancelSignIn()

        let seen = RecordingURLProtocol.seen
        let bodies = seen.map(\.body).joined(separator: "\n")
        for s in secrets { XCTAssertTrue(bodies.contains(s), "\(s) was never sent") }
        let urlsAndHeaders = seen.map { $0.url + $0.headers.description }.joined(separator: "\n")
        let logs = logger.lines.joined(separator: "\n")
        let printed = [dumped(ai), "\(added)", "\(creds)", "\(signIn)", "\(draft)", notices.joined(separator: "\n"), dumped(session)].joined(separator: "\n")
        for s in secrets {
            XCTAssertFalse(urlsAndHeaders.contains(s), "\(s) reached a URL or header")
            XCTAssertFalse(logs.contains(s), "\(s) reached a log line")
            XCTAssertFalse(printed.contains(s), "\(s) reached a model, an outcome, a draft or a notice")
        }
        XCTAssertEqual(notices.first, "The provider refused this key", "the server's words, never the key")
        XCTAssertEqual(SwiftConnections.shared.secret(text: secrets[0]).description, SecretText.companion.MASK)
        // Nothing reached the device cache: this connection has none, and the core's cache
        // takes only what the server answered (ConnectionsSecretsTest covers its rows).
        XCTAssertNil(service.cachedAiModels())
    }
}

/// The provider page never opens in this test.
@MainActor
private final class NoBrowser: ConnBrowser {
    func signIn(_ url: String) async -> String? { nil }
}

/// Every log line the client writes.
private final class RecordingLogger: Logger, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [String] = []
    var lines: [String] { lock.withLock { stored } }
    func log(level: LogLevel, message: String, traceId: String?) { lock.withLock { stored.append(message) } }
}

/// Answers the live client's requests in the test and keeps each one (URL, headers, body).
final class RecordingURLProtocol: URLProtocol, @unchecked Sendable {
    struct Seen {
        let url: String
        let headers: [String: String]
        let body: String
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var stored: [Seen] = []
    nonisolated(unsafe) static var answer: (String) -> (Int, String) = { _ in (404, "{}") }

    static var seen: [Seen] { lock.withLock { stored } }
    static func reset() { lock.withLock { stored = [] } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buffer, maxLength: buffer.count)
                if n <= 0 { break }
                body.append(buffer, count: n)
            }
            stream.close()
        }
        let url = request.url!
        Self.lock.withLock {
            Self.stored.append(Seen(url: url.absoluteString, headers: request.allHTTPHeaderFields ?? [:], body: String(decoding: body, as: UTF8.self)))
        }
        let (status, json) = Self.lock.withLock { Self.answer }(url.path)
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
