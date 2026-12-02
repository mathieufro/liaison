// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// The stand-in settings server for stub launches (UI tests, screenshots) and unit tests: the
/// real manifest sections, tool answers shaped like the server's, writes kept in memory.
/// `gated` tools answer as parked for approval; `failing` tools answer a refusal.
@MainActor
final class StubAppSettingsService: AppSettingsService {
    var serverOrigin: String? = "https://liaison.example"
    var orgId: String? = "org-1"
    var scopes: Set<String> = ["*"]
    var gated: Set<String> = []
    var failing: [String: SettingsFailure] = [:]
    var offline = false
    /// A create answered as a replay: its id only, never the secret (a request sent again after a lost answer).
    var replayCreates = false
    private(set) var stored: [SettingsScope: [String: JSONValue]] = [:]
    private(set) var calls: [(tool: String, params: [String: JSONValue], write: Bool)] = []
    private(set) var saves: [(path: String?, value: JSONValue)] = []
    var tools: [String: JSONValue] = StubAppSettingsService.defaultTools

    init() {}

    /// Every section the manifest declares, parsed by the core.
    static func sections(app: String) -> [SettingsSection] {
        guard let all = JSONValue.parse(SettingsFixtures.sectionsJSON)?[app] else { return [] }
        return SettingsMapping.page(app: app, json: .object(["sections": all]))
    }

    /// What the server answers: user sections, then org sections whose admin scope the person holds.
    func page(app: String, addOn: Bool) async throws(SettingsFailure) -> [SettingsSection] {
        if offline { throw .offline }
        // An add-on's page: the stand-in add-ons' own sections (StubAddOns).
        let source = addOn ? StubAddOns.settingsJSON : SettingsFixtures.sectionsJSON
        guard let all = JSONValue.parse(source)?[app] else { return [] }
        let parsed = SwiftAppSettings.shared.page(app: app, dataText: JSONValue.object(["sections": all]).compactText, frames: addOn)
        let visible = parsed.sections.filter { s in
            s.scope == .user || (s.adminScope.map { TokenScopes.shared.granted(scope: $0, granted: Array(scopes)) } ?? false)
        }
        return SettingsMapping.page(SettingsPage(app: app, sections: visible))
    }

    func values(app: String, scope: SettingsScope) async throws(SettingsFailure) -> SettingsValues {
        if offline { throw .offline }
        var values = stored[scope] ?? [:]
        if app == "tickets", scope == .user, values["signature.text"] == nil { values["signature.text"] = .string("Ana, support team") }
        if app == "projects", scope == .org, values["hoursPerDay"] == nil { values["hoursPerDay"] = .number(8) }
        return SettingsValues(values: values, errors: [:])
    }

    func save(app: String, scope: SettingsScope, path: String, value: JSONValue) async throws(SettingsFailure) -> SettingsSaveOutcome {
        if offline { throw .offline }
        saves.append((path, value))
        if let f = failing["save:\(path)"] { throw f }
        if gated.contains("save:\(path)") { return .pending }
        stored[scope, default: [:]][path] = value
        return .saved([path: value])
    }

    func saveUnit(app: String, section: SettingsSection, staged: [String: JSONValue], stored current: [String: JSONValue]) async throws(SettingsFailure) -> SettingsSaveOutcome {
        if offline { throw .offline }
        // The core's rule, as the live client applies it: only the edits that change a value.
        let values = section.core.map {
            JSONValue.parse(SwiftAppSettings.shared.unitChanges(
                section: $0, stagedText: JSONValue.object(staged).compactText, storedText: JSONValue.object(current).compactText))?.object ?? [:]
        } ?? staged
        if values.isEmpty { return .saved([:]) }
        saves.append((nil, .object(values)))
        if gated.contains("unit") { return .pending }
        for (k, v) in values { stored[section.scope, default: [:]][k] = v }
        return .saved(values)
    }

    func hasTool(app: String, tool: String) -> Bool { true }

    func run(app: String, tool: String, params: [String: JSONValue], write: Bool) async throws(SettingsFailure) -> SettingsToolOutcome {
        if offline { throw .offline }
        calls.append((tool, params, write))
        if let f = failing[tool] { throw f }
        if gated.contains(tool) { return .pending }
        switch tool {
        case "apiKeys.create":
            if replayCreates { return .done(.object(["id": .string("k-new")])) }
            return .done(.object(["id": .string("k-new"), "key": .string("LSK7QW2MX4PZ9TR3VB8N")]))
        case "idSegment.set", "inboxes.update", "inboxes.create", "apiKeys.revoke", "categories.reorder", "labels.reorder",
             "days_off_set", "days_off_remove", "inboxes.disconnect":
            return .done(.object(["ok": .bool(true)]))
        default:
            return .done(tools["\(app):\(tool)"] ?? tools[tool] ?? .array([]))
        }
    }

    static let defaultTools: [String: JSONValue] = {
        func j(_ s: String) -> JSONValue { JSONValue.parse(s) ?? .null }
        return [
            "categories.tree": j(#"""
            {"version":"v7","rows":[
             {"id":"c1","name":"Orders","parent_id":null,"sort_order":0},
             {"id":"c2","name":"Shipping delay","parent_id":"c1","sort_order":0},
             {"id":"c3","name":"Wrong item","parent_id":"c1","sort_order":1},
             {"id":"c4","name":"Returns","parent_id":null,"sort_order":1},
             {"id":"c5","name":"Warranty","parent_id":null,"sort_order":2}]}
            """#),
            "categories.list": j(#"[{"id":"c1","name":"Orders"},{"id":"c4","name":"Returns"},{"id":"c5","name":"Warranty"}]"#),
            "labels.tree": j(#"""
            {"version":3,"rows":[
             {"id":"l1","name":"Priority","parentId":null,"sortOrder":0},
             {"id":"l2","name":"High","parentId":"l1","sortOrder":0},
             {"id":"l3","name":"Low","parentId":"l1","sortOrder":1},
             {"id":"l4","name":"Area","parentId":null,"sortOrder":1},
             {"id":"l5","name":"Firmware","parentId":"l4","sortOrder":0}]}
            """#),
            "apiKeys.list": j(#"""
            [{"id":"k1","key_prefix":"LSK4D2QA","label":"Website contact form","allowed_origins":["https://shop.example"],"inbox_id":null,"last_used_at":"2026-11-30T18:00:00.000Z","created_at":"2026-10-02T09:00:00.000Z"},
             {"id":"k2","key_prefix":"LSK9ZT1B","label":"Partner portal","allowed_origins":[],"inbox_id":null,"last_used_at":null,"created_at":"2026-11-12T09:00:00.000Z"}]
            """#),
            "idSegment.get": j(#"{"idSegment":{"by":"audience","codes":{"b2b":"B2B","b2c":"C"}}}"#),
            "teams.list": j(#"[{"team":"Support"},{"team":"Sales"}]"#),
            "inboxes.list": j(#"""
            [{"id":"i1","name":"support@shop.example","kind":"mailbox","default_team":"Support","default_sensitivity":"internal","ack_enabled":true,"connection_health":{"status":"ok","connection":"gmail"}},
             {"id":"i2","name":"sales@shop.example","kind":"mailbox","connection_health":{"status":"needs_reconnect","reason":"missing_scopes","missingScopes":["gmail.modify"],"connection":"gmail"}},
             {"id":"i3","name":"Bug reports","kind":"api","reply_via_inbox_id":"i1"}]
            """#),
            "time_settings_get": j(#"{"hoursPerDay":8,"daysOffCalendarId":null,"options":[{"value":"cal-1","label":"Team holidays"}]}"#),
            "days_off_list": j(#"""
            [{"id":"d1","from":"2026-12-24","to":"2026-12-26","label":"Winter break","source":"manual"},
             {"id":"d2","from":"2027-01-01","to":"2027-01-01","label":"New Year","source":"calendar"}]
            """#),
        ]
    }()
}
#endif
