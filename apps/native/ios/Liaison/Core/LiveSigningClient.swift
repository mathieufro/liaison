// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Read and sign on the Kotlin core. The link token lives in the calling screen's memory
/// only: never cached, logged, put in a URL or shared.
@MainActor
final class LiveSigningClient: SigningClient {
    private let connection: ServerConnection

    init(connection: ServerConnection) { self.connection = connection }

    private var api: LiaisonApi { connection.api }
    private func trace() -> String { TraceId.shared.next() }

    private func call<T>(_ body: () async throws -> T) async throws(CoreFailure) -> T {
        do { return try await body() } catch { throw CoreFailure.from(error) }
    }

    func myLink(actionId: String) async throws(CoreFailure) -> String {
        let api = api
        return try await call { try await api.getMyClientActionLink(id: actionId, traceId: trace()) }.token
    }

    func open(token: String) async throws(CoreFailure) -> SignFrame {
        let api = api
        let answer = try await call { try await api.openClientAction(token: token, traceId: trace()) }
        switch onEnum(of: answer) {
        case .openClientActionResponseOpen(let o):
            return .open(
                SignRequest(
                    title: o.title, ref: o.ref, org: o.sender.org, senderName: o.sender.name, kind: o.kind.wire, phrase: o.phrase,
                    validUntil: ISO8601.parse(o.valid_until), maskedEmail: o.invited_email_masked,
                    summary: o.summary.map { SignRequest.SummaryLine(label: $0.k, value: $0.v) }))
        case .openClientActionResponseSigned(let s): return .signed(org: s.sender.org, copyTo: s.copy_to)
        case .openClientActionResponseExpired(let x): return .closed(state: "expired", org: x.sender.org)
        case .openClientActionResponseUsed(let x): return .closed(state: "used", org: x.sender.org)
        case .openClientActionResponseRevoked(let x): return .closed(state: "revoked", org: x.sender.org)
        case .openClientActionResponseDeclined(let x): return .closed(state: "declined", org: x.sender.org)
        case .openClientActionResponseAttempts(let x): return .closed(state: "attempts", org: x.sender.org)
        case .openClientActionResponseReplaced(let x): return .closed(state: "replaced", org: x.sender.org)
        case .openClientActionResponseEnded(let x): return .closed(state: "ended", org: x.sender.org)
        }
    }

    func documentText(token: String) async throws(CoreFailure) -> String {
        let api = api
        let body = GetClientActionDocumentRequest(format: .text, n: nil, t: token)
        let answer = try await call { try await api.getClientActionDocument(body: body, traceId: trace()) }
        switch onEnum(of: answer) {
        case .getClientActionDocumentResponseText(let t): return t.content
        case .getClientActionDocumentResponsePages(let p): return p.content.compactMap { $0.text }.joined(separator: "\n\n")
        case .getClientActionDocumentResponseBlocks: throw .invalidAnswer
        }
    }

    func markReachedEnd(token: String) async throws(CoreFailure) {
        let api = api
        try await call {
            try await api.markClientActionSeen(body: MarkClientActionSeenRequest(reached_end: KotlinBoolean(bool: true), t: token), traceId: trace())
        }
    }

    func sendCode(token: String) async throws(CoreFailure) -> String {
        let api = api
        return try await call { try await api.sendClientActionCode(token: token, traceId: trace()) }.sent_to
    }

    func verify(token: String, code: String, name: String, capacity: String?) async throws(CoreFailure) -> String? {
        let api = api
        let body = VerifyClientActionCodeRequest(
            capacity: capacity, code: code, lang: Locale.current.language.languageCode?.identifier, name: name, t: token)
        return try await call { try await api.verifyClientActionCode(body: body, traceId: trace()) }
    }

    func decide(token: String, proof: String?, decision: String, typedName: String?, typedPhrase: String?) async throws(CoreFailure) -> SignOutcome {
        let api = api
        let d: DecideClientActionRequestDecision =
            switch decision {
            case "sign": .sign
            case "accept": .accept
            case "approve": .approve
            default: .decline
            }
        let body = DecideClientActionRequest(decision: d, proof: proof, reason: nil, t: token, typed_name: typedName, typed_phrase: typedPhrase)
        let answer = try await call { try await api.decideClientAction(body: body, traceId: trace()) }
        return SignOutcome(state: answer.state.wire, copyTo: answer.copy_to)
    }
}
