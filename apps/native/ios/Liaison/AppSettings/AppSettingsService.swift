// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Whose settings a section changes.
typealias SettingsScope = SettingsSection.Scope

/// A save or tool call that did not go through: a refusal with the server's own words, or no answer.
struct SettingsFailure: Error, Equatable, Sendable {
    /// HTTP status; 0 for no answer at all (offline, timeout); 200 for a tool's own `{ error }`.
    let status: Int
    let code: String?
    /// The server's message, already worded for a person; nil when there is none (offline, 5xx).
    let message: String?

    static let offline = SettingsFailure(status: 0, code: "offline", message: nil)

    /// Someone else saved first (a tree's base version moved).
    var isConflict: Bool {
        (status == 409 && code != "idempotency_in_flight" && code != "approval_pending")
            || TreeEditor.companion.CONFLICT_CODES.contains(code ?? "")
    }

    /// What the person reads under a field or a list: the server's message, else a calm generic line.
    var text: String {
        if status == 0 { return String(localized: "native.appSettings.notSavedOffline") }
        if let message, !message.isEmpty { return message }
        return String(localized: "kernel.settingsPage.notSaved")
    }
}

/// The values of one scope: by field key, and the ones that could not be read
/// (`pending`: its get tool waits for approval).
struct SettingsValues: Equatable {
    var values: [String: JSONValue]
    var errors: [String: SettingsFailure]
}

/// A save's answer: saved (with the values the server kept), or parked for approval.
enum SettingsSaveOutcome: Equatable {
    case saved([String: JSONValue])
    case pending
}

/// A tool's answer: its data, or the approval its call parked on.
enum SettingsToolOutcome: Equatable {
    case done(JSONValue)
    case pending
}

/// The calls the declarative settings page makes. Live: the core's `AppSettingsClient`
/// (`/api/app-settings/:app/{sections,org,user}`, `/api/app-tools/:app/:tool`, one save at a
/// time per app and scope, a write's request key kept until it has an answer); tests and
/// stub launches: `StubAppSettingsService`.
@MainActor
protocol AppSettingsService: AnyObject {
    /// The server origin, for "Open in browser" (connect accounts, a block's fallback link).
    var serverOrigin: String? { get }
    /// The workspace id (an API inbox's ingest address names it).
    var orgId: String? { get }
    /// The sections the person sees (the server answers only those: user sections, org sections
    /// by admin scope, feature-off ones left out), parsed by the core. [addOn]: an add-on's page
    /// (D28): its custom blocks draw in its frame, the tools it names run through the ops route.
    func page(app: String, addOn: Bool) async throws(SettingsFailure) -> [SettingsSection]
    func values(app: String, scope: SettingsScope) async throws(SettingsFailure) -> SettingsValues
    /// One field: `{ path, value }`.
    func save(app: String, scope: SettingsScope, path: String, value: JSONValue) async throws(SettingsFailure) -> SettingsSaveOutcome
    /// A tool-backed section's staged edits, as one write: `{ values }`. Only the edits that change
    /// the stored value go (the core's `UnitChanges`): never a field the person did not change.
    func saveUnit(app: String, section: SettingsSection, staged: [String: JSONValue], stored: [String: JSONValue]) async throws(SettingsFailure) -> SettingsSaveOutcome
    /// Whether this build's contract has the tool's route (a tool it lacks makes its block unsupported).
    func hasTool(app: String, tool: String) -> Bool
    /// Runs one of the app's tools as the person; a `write` carries a request key kept until it has an answer.
    func run(app: String, tool: String, params: [String: JSONValue], write: Bool) async throws(SettingsFailure) -> SettingsToolOutcome
}

/// The live service over the core `AppSettingsClient` of the server's signed-in session: one per
/// session (`AppSettingsClient.forSession`), so a write's request key outlives the screen.
@MainActor
final class LiveAppSettingsService: AppSettingsService {
    private let connection: ServerConnection
    private let client: AppSettingsClient

    init(connection: ServerConnection) {
        self.connection = connection
        client = SwiftAppSettings.shared.client(api: connection.api)
    }

    var serverOrigin: String? { connection.origin.origin }
    var orgId: String? { connection.sessionScope.value?.orgId }

    private var bridge: SwiftAppSettings { SwiftAppSettings.shared }

    func page(app: String, addOn: Bool) async throws(SettingsFailure) -> [SettingsSection] {
        do {
            return SettingsMapping.page(try await bridge.loadPage(client: client, app: app, addOn: addOn))
        } catch {
            throw Self.failure(error)
        }
    }

    func values(app: String, scope: SettingsScope) async throws(SettingsFailure) -> SettingsValues {
        do {
            let read = try await bridge.read(client: client, app: app, scope: scope.core)
            var errors: [String: SettingsFailure] = [:]
            for (k, e) in read.errors { errors[k] = SettingsFailure(status: 200, code: e.code, message: e.message) }
            return SettingsValues(values: JSONValue.parse(read.valuesText)?.object ?? [:], errors: errors)
        } catch {
            throw Self.failure(error)
        }
    }

    func save(app: String, scope: SettingsScope, path: String, value: JSONValue) async throws(SettingsFailure) -> SettingsSaveOutcome {
        do {
            return Self.outcome(try await bridge.save(client: client, app: app, scope: scope.core, path: path, valueText: value.compactText))
        } catch {
            throw Self.failure(error)
        }
    }

    func saveUnit(app: String, section: SettingsSection, staged: [String: JSONValue], stored: [String: JSONValue]) async throws(SettingsFailure) -> SettingsSaveOutcome {
        guard let core = section.core else { return .saved([:]) }
        do {
            return Self.outcome(try await bridge.saveUnit(
                client: client, app: app, section: core,
                stagedText: JSONValue.object(staged).compactText, storedText: JSONValue.object(stored).compactText))
        } catch {
            throw Self.failure(error)
        }
    }

    func hasTool(app: String, tool: String) -> Bool { client.hasTool(app: app, tool: tool) }

    func run(app: String, tool: String, params: [String: JSONValue], write: Bool) async throws(SettingsFailure) -> SettingsToolOutcome {
        let answer: SwiftToolOutcome
        do {
            answer = try await bridge.run(client: client, app: app, tool: tool, paramsText: JSONValue.object(params).compactText, write: write)
        } catch {
            throw Self.failure(error)
        }
        if answer.pending { return .pending }
        if let f = answer.failure {
            throw SettingsFailure(status: Int(f.status), code: f.code, message: f.status == 0 || f.status >= 500 ? nil : f.message)
        }
        return .done(JSONValue.parse(answer.dataText) ?? .null)
    }

    private static func outcome(_ out: SwiftSaveOutcome) -> SettingsSaveOutcome {
        out.pending ? .pending : .saved(JSONValue.parse(out.valuesText)?.object ?? [:])
    }

    /// The core's `ApiError` as a settings failure, keeping the server's message.
    static func failure(_ error: Error) -> SettingsFailure {
        guard let apiError = (error as NSError).userInfo["KotlinException"] as? ApiError else { return .offline }
        switch onEnum(of: apiError) {
        case .http(let e):
            return SettingsFailure(status: Int(e.status), code: e.code, message: e.isServerError ? nil : e.serverMessage)
        case .rateLimited(let e): return SettingsFailure(status: 429, code: e.code, message: nil)
        case .signedOut: return SettingsFailure(status: 401, code: nil, message: nil)
        case .clientUpdateRequired: return SettingsFailure(status: 426, code: nil, message: nil)
        case .serverUpdateRequired: return SettingsFailure(status: 400, code: nil, message: nil)
        case .decode: return SettingsFailure(status: 200, code: "invalid_answer", message: nil)
        case .offline: return .offline
        }
    }
}

/// The settings service of the current server: the live core, or the stand-in in stub launches.
@MainActor
enum AppSettingsServices {
    #if DEBUG
    static var stub: StubAppSettingsService?
    #endif

    static func make(_ client: ServerClient?) -> AppSettingsService? {
        #if DEBUG
        if AppEnvironment.isStub {
            let made = stub ?? StubAppSettingsService()
            if ProcessInfo.processInfo.arguments.contains("-LiaisonStubSettingsGated") { made.gated = ["save:signature.text", "idSegment.set"] }
            stub = made
            return made
        }
        #endif
        return (client as? LiveServerClient).map { LiveAppSettingsService(connection: $0.connection) }
    }
}
