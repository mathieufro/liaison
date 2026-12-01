// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCalls
import LiaisonCallsCore
@preconcurrency import LiaisonCore

/// The call engine's server access through the core's own session of each server (bearer,
/// single-flight refresh, Keychain-held credential). Every request names its server: a
/// ring or a call is bound to the server it came from for its whole life, whatever server
/// the app shows later (CAL-1), and each server has one API, shared with the app (CAL-4).
final class CoreCallsAPI: CallsAPI, @unchecked Sendable {
    /// A server's API handed across actors (the core's API is safe from any thread).
    struct Ref: @unchecked Sendable { let api: LiaisonApi? }

    /// A signed-in server's API, nil when this device holds no session there.
    private let apiFor: @MainActor @Sendable (String) -> Ref

    init(apiFor: @escaping @MainActor @Sendable (String) -> Ref) {
        self.apiFor = apiFor
    }

    private func api(_ server: String) async throws -> LiaisonApi {
        guard let api = await apiFor(server).api else {
            throw CallsAPIError(status: 401, code: "signed_out", message: nil)
        }
        return api
    }

    /// A core failure as the engine reads it: status 0 is no connection.
    static func failure(_ error: Error) -> CallsAPIError {
        guard let apiError = (error as NSError).userInfo["KotlinException"] as? ApiError else {
            return CallsAPIError(status: 0, code: nil, message: nil)
        }
        switch onEnum(of: apiError) {
        case .http(let e): return CallsAPIError(status: Int(e.status), code: e.code, message: e.serverMessage)
        case .rateLimited(let e): return CallsAPIError(status: 429, code: e.code, message: nil)
        case .clientUpdateRequired: return CallsAPIError(status: 426, code: nil, message: nil)
        case .signedOut: return CallsAPIError(status: 401, code: "signed_out", message: nil)
        case .offline, .serverUpdateRequired, .decode: return CallsAPIError(status: 0, code: nil, message: nil)
        }
    }

    /// The engine's grant, from the core's answer (same fields as the route's JSON).
    static func grant(call: GetCallData, token: String, url: String, identity: String, serverNowMs: Int64,
                      leaveToken: String) throws -> CallsApi.JoinGrant {
        var view: [String: Any] = [
            "id": call.id, "threadId": call.threadId, "status": call.status.wire, "transcription": call.transcription,
        ]
        if let startedAt = call.startedAt { view["startedAt"] = startedAt }
        let json: [String: Any] = [
            "call": view, "token": token, "url": url, "identity": identity, "serverNowMs": serverNowMs,
            "leaveToken": leaveToken,
        ]
        let data = try JSONSerialization.data(withJSONObject: json)
        return try JSONDecoder().decode(CallsApi.JoinGrant.self, from: data)
    }

    func start(server: String, threadId: String, deviceId: String, ring: [String]) async throws -> CallsApi.JoinGrant {
        let api = try await api(server)
        do {
            let d = try await api.startCall(
                threadId: threadId, body: StartCallRequest(deviceId: deviceId, ring: ring.isEmpty ? nil : ring),
                traceId: TraceId.shared.next())
            return try Self.grant(call: d.call, token: d.token, url: d.url, identity: d.identity,
                                  serverNowMs: d.serverNowMs, leaveToken: d.leaveToken)
        } catch let error as CallsAPIError {
            throw error
        } catch {
            throw Self.failure(error)
        }
    }

    func join(server: String, callId: String, deviceId: String) async throws -> CallsApi.JoinGrant {
        let api = try await api(server)
        do {
            let d = try await api.joinCall(id: callId, body: JoinCallRequest(deviceId: deviceId), traceId: TraceId.shared.next())
            return try Self.grant(call: d.call, token: d.token, url: d.url, identity: d.identity,
                                  serverNowMs: d.serverNowMs, leaveToken: d.leaveToken)
        } catch let error as CallsAPIError {
            throw error
        } catch {
            throw Self.failure(error)
        }
    }

    func decline(server: String, callId: String) async throws {
        let api = try await api(server)
        do { _ = try await api.declineCall(id: callId, traceId: TraceId.shared.next()) } catch { throw Self.failure(error) }
    }

    func leave(server: String, callId: String, deviceId: String, finalSeq: Int) async throws {
        let api = try await api(server)
        do {
            _ = try await api.leaveCall(
                id: callId, body: LeaveCallRequest(deviceId: deviceId, finalSeq: KotlinLong(value: Int64(finalSeq))),
                traceId: TraceId.shared.next())
        } catch {
            throw Self.failure(error)
        }
    }

    func ring(server: String, callId: String) async -> RingPoll {
        guard let api = try? await api(server) else { return .unreachable }
        do {
            let r = try await api.getMyCallRing(id: callId, traceId: TraceId.shared.next())
            return .state(ring: r.state.wire, call: r.callStatus.wire)
        } catch {
            let f = Self.failure(error)
            if f.status == 0 || f.status >= 500 || f.status == 401 || f.status == 429 { return .unreachable }
            return .refused(status: f.status)
        }
    }

    func upload(server: String, callId: String, deviceId: String, chunk: PendingChunk) async -> ChunkOutcome {
        guard let api = try? await api(server), let audio = try? Data(contentsOf: chunk.file) else { return .retry }
        let bytes = KotlinByteArray(size: Int32(audio.count))
        audio.withUnsafeBytes { raw in
            for (i, b) in raw.bindMemory(to: Int8.self).enumerated() { bytes.set(index: Int32(i), value: b) }
        }
        do {
            _ = try await api.uploadCallChunk(
                id: callId, deviceId: deviceId, seq: Int64(chunk.seq), capturedAtMs: chunk.capturedAtServerMs,
                durationMs: Int64(chunk.durationMs), final: chunk.final, audio: bytes, contentType: "audio/mp4",
                traceId: TraceId.shared.next())
            return .sent
        } catch {
            let f = Self.failure(error)
            let body = f.code.flatMap { try? JSONSerialization.data(withJSONObject: ["error": ["code": $0]]) }
            return ChunkUploads.outcome(status: f.status, body: body)
        }
    }
}
