// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LiaisonCallsCore

/// THE ENGINE'S ONLY WAY TO THE SERVER. The host app implements it with its own
/// client (the native app's core); `URLSessionCallsAPI` is the reference over
/// URLSession. Every call must work with the phone locked and no UI running: a
/// VoIP push may have relaunched the app a second ago (R1-P6).
///
/// Routes: apps/api calls/routes.ts, calls/chunk-routes.ts, push/routes.ts.
public protocol CallsAPI: Sendable {
    /// `POST /api/threads/:threadId/calls {deviceId, ring?}`: start, or join the live call.
    func start(server: String, threadId: String, deviceId: String, ring: [String]) async throws -> CallsApi.JoinGrant
    /// `POST /api/calls/:id/join {deviceId}`: the media token; answers this person's ring.
    func join(server: String, callId: String, deviceId: String) async throws -> CallsApi.JoinGrant
    /// `POST /api/calls/:id/decline`.
    func decline(server: String, callId: String) async throws
    /// `POST /api/calls/:id/leave {deviceId, finalSeq}` (D17).
    func leave(server: String, callId: String, deviceId: String, finalSeq: Int) async throws
    /// `GET /api/calls/:id/ring`: this person's ring (D18). Never throws: a failure is `.unreachable`.
    func ring(server: String, callId: String) async -> RingPoll
    /// `POST /api/calls/:id/chunks` with the chunk headers. Never throws: the outcome says what next.
    func upload(server: String, callId: String, deviceId: String, chunk: PendingChunk) async -> ChunkOutcome
}

/// One ring poll's answer.
public enum RingPoll: Sendable, Equatable {
    /// 200: `data.state` and `data.callStatus`.
    case state(ring: String, call: String)
    /// Answered with this HTTP status (404: not rung, 403: not ours).
    case refused(status: Int)
    /// No answer (network, 5xx, no bearer).
    case unreachable

    /// What `RingMachine.apply` reads.
    var machineInput: (status: Int, ringState: String?, callStatus: String?) {
        switch self {
        case let .state(ring, call): return (200, ring, call)
        case let .refused(status): return (status, nil, nil)
        case .unreachable: return (0, nil, nil)
        }
    }
}

/// A refused request, in the server's words.
public struct CallsAPIError: Error, Sendable, Equatable, CustomStringConvertible {
    public let status: Int
    public let code: String?
    public let message: String?

    public init(status: Int, code: String?, message: String?) {
        self.status = status
        self.code = code
        self.message = message
    }

    public var description: String { "http_\(status)\(code.map { "_\($0)" } ?? "")" }
    /// Words for the person (the host shows them).
    public var userMessage: String {
        if status == 0 { return message ?? "No connection to the server" }
        if status == 401 { return "Sign in to Liaison again to take calls on this phone." }
        return message ?? "The call could not connect"
    }
}

/// A bearer for a server, for a host that has a session. The reference API asks
/// it before each request and again with `forceRefresh` after a 401.
public protocol CallsSessionProvider: Sendable {
    func bearer(for server: String, forceRefresh: Bool) async throws -> String
}

/// The reference `CallsAPI` over URLSession (tests, the Example host).
public final class URLSessionCallsAPI: CallsAPI {
    private let session: any CallsSessionProvider
    private let urlSession: URLSession

    public init(session: any CallsSessionProvider, urlSession: URLSession = .shared) {
        self.session = session
        self.urlSession = urlSession
    }

    public func start(server: String, threadId: String, deviceId: String, ring: [String]) async throws -> CallsApi.JoinGrant {
        try await decoded(server) { CallsApi.start(server, threadId: threadId, deviceId: deviceId, ring: ring, bearer: $0) }
    }

    public func join(server: String, callId: String, deviceId: String) async throws -> CallsApi.JoinGrant {
        try await decoded(server) { CallsApi.join(server, callId: callId, deviceId: deviceId, bearer: $0) }
    }

    public func decline(server: String, callId: String) async throws {
        try check(await send(server) { CallsApi.decline(server, callId: callId, bearer: $0) })
    }

    public func leave(server: String, callId: String, deviceId: String, finalSeq: Int) async throws {
        try check(await send(server) {
            CallsApi.leave(server, callId: callId, deviceId: deviceId, finalSeq: finalSeq, bearer: $0)
        })
    }

    public func ring(server: String, callId: String) async -> RingPoll {
        guard let (data, status) = try? await send(server, { CallsApi.ring(server, callId: callId, bearer: $0) }) else {
            return .unreachable
        }
        if status == 200, let r = try? CallsApi.decode(CallsApi.RingState.self, from: data) {
            return .state(ring: r.state, call: r.callStatus)
        }
        if status == 0 || status >= 500 || status == 401 || status == 429 { return .unreachable }
        return .refused(status: status)
    }

    public func upload(server: String, callId: String, deviceId: String, chunk: PendingChunk) async -> ChunkOutcome {
        do {
            let (data, status) = try await send(server, file: chunk.file) {
                ChunkUploads.request(server: server, callId: callId, deviceId: deviceId, chunk: chunk, bearer: $0)
            }
            return ChunkUploads.outcome(status: status, body: data)
        } catch {
            return .retry
        }
    }

    /// `POST /api/push/tokens {platform:"ios", token, kind:"alert", environment, app}`: the
    /// APNs alert token, first. Answers its row id, the pair the VoIP token names (D34).
    public func registerAlert(server: String, token: String, environment: String,
                              app: String? = "native") async throws -> String {
        let row: CallsApi.RegisteredToken = try await decoded(server) {
            CallsApi.registerAlert(server, token: token, environment: environment, app: app, bearer: $0)
        }
        return row.id
    }

    /// `POST /api/push/tokens {platform:"ios", token, kind:"voip", environment, pairedTokenId, app}`
    /// (D20, D34). `pairedTokenId` is this phone's alert row id (`registerAlert`); without a valid
    /// one nothing is sent (the server would refuse it, 422) and this throws `voip_unpaired`.
    public func registerVoIP(server: String, token: String, environment: String, pairedTokenId: String,
                             app: String? = "native") async throws {
        guard UUID(uuidString: pairedTokenId) != nil else {
            throw CallsAPIError(status: 0, code: "voip_unpaired",
                                message: "A VoIP token is registered after this phone's alert token (pairedTokenId)")
        }
        try check(await send(server) {
            CallsApi.registerVoip(server, token: token, environment: environment, pairedTokenId: pairedTokenId,
                                  app: app, bearer: $0)!
        })
    }

    /// `DELETE /api/push/tokens {platform:"ios", token}`.
    public func unregisterVoIP(server: String, token: String) async throws {
        try check(await send(server) { CallsApi.unregisterVoip(server, token: token, bearer: $0) })
    }

    // MARK: Transport

    private func check(_ answer: (Data, Int)) throws {
        let (data, status) = answer
        guard (200..<300).contains(status) else {
            throw CallsAPIError(status: status, code: ApiErrorBody.code(data), message: ApiErrorBody.message(data))
        }
    }

    private func decoded<T: Decodable & Sendable>(_ server: String, _ build: @Sendable (String) -> URLRequest) async throws -> T {
        let (data, status) = try await send(server, build)
        try check((data, status))
        do { return try CallsApi.decode(T.self, from: data) } catch {
            throw CallsAPIError(status: status, code: "bad_body", message: nil)
        }
    }

    /// The request with a bearer; a 401 is sent once more with a refreshed one.
    private func send(_ server: String, file: URL? = nil, _ build: @Sendable (String) -> URLRequest) async throws -> (Data, Int) {
        var token = try await session.bearer(for: server, forceRefresh: false)
        var answer = try await transport(build(token), file: file)
        if answer.1 == 401 {
            token = try await session.bearer(for: server, forceRefresh: true)
            answer = try await transport(build(token), file: file)
        }
        return answer
    }

    private func transport(_ request: URLRequest, file: URL?) async throws -> (Data, Int) {
        do {
            let (data, response) = if let file {
                try await urlSession.upload(for: request, fromFile: file)
            } else {
                try await urlSession.data(for: request)
            }
            return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch {
            throw CallsAPIError(status: 0, code: "network", message: error.localizedDescription)
        }
    }
}
