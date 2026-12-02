// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// A field's save state beside its label (charters: "Saved", "Waiting for approval", "Not saved").
enum SettingsFieldState: Equatable, Sendable {
    case saving
    case saved
    case pending
    case failed(String)
}

/// One app's settings page: the sections the person may see, the values of their fields,
/// each field's save state, and the Save bar of a section saved as one unit. Saves of one
/// app and scope run one at a time (a tool-backed field is read, changed and written back
/// on the server, so two saves in flight lose the first). Offline, writes are refused with
/// a message and nothing is queued (S17).
@MainActor
@Observable
final class AppSettingsPageModel {
    let app: String
    let service: AppSettingsService
    private(set) var sections: [SettingsSection] = []
    private(set) var loaded = false
    private(set) var loadFailure: SettingsFailure?
    private(set) var values: [SettingsScope: [String: JSONValue]] = [:]
    private(set) var readErrors: [SettingsScope: [String: SettingsFailure]] = [:]
    private(set) var fieldState: [String: SettingsFieldState] = [:]
    /// A unit section's staged edits (section id -> field key -> value), saved by its Save bar.
    private(set) var unitDrafts: [String: [String: JSONValue]] = [:]
    private(set) var unitState: [String: SettingsFieldState] = [:]
    /// Whether the app is offline now: read live from the app's connectivity, never a copy
    /// taken when the page opened (setting it pins a value, for tests and previews).
    var isOffline: Bool {
        get { offline() }
        set { offline = { newValue } }
    }
    private var offline: @MainActor () -> Bool
    var toast: ToastMessage?
    /// The clock the blocks' relative times read (pinned in screenshots).
    var now: () -> Date = Date.init
    /// The value a failed save tried, for Retry.
    private var lastTried: [String: JSONValue] = [:]
    private var queue: [SettingsScope: Task<Void, Never>] = [:]

    /// An add-on's page (D28): its own custom blocks draw in its frame ([addOnApp] when its
    /// interface is served here), its tools run through the settings ops route.
    let addOn: Bool
    /// The add-on itself, for its title, its frame and the settings format it needs.
    let addOnApp: AddOn?
    /// The page draws what it knows plus one calm "Update the app" row (S30).
    private(set) var needsUpdate = false
    /// Where an add-on's inline frame navigates (the app's stacks), when shown in the app.
    @ObservationIgnored weak var appModel: AppModel?

    init(app: String, service: AppSettingsService, isOffline: @escaping @MainActor () -> Bool = { false }, addOn: AddOn? = nil,
         isAddOn: Bool? = nil) {
        self.app = app
        self.service = service
        offline = isOffline
        addOnApp = addOn
        self.addOn = isAddOn ?? (addOn != nil)
    }

    /// The page's title: the add-on's name, else the built-in app's.
    var title: String { addOnApp?.displayName ?? SettingsText.of("kernel.nav.\(app)", app) }

    static func fieldId(_ section: SettingsSection, _ field: SettingsField) -> String { "\(section.id)/\(field.key)" }

    func load() async {
        do throws(SettingsFailure) {
            sections = try await service.page(app: app, addOn: addOn)
            let schema = addOnApp.flatMap { SwiftAddOns.shared.settingsSchema(app: $0) }
            needsUpdate = SwiftAppSettings.shared.needsUpdate(app: app, sections: sections.compactMap(\.core), requiredSchema: schema)
            for scope in [SettingsScope.user, .org] where sections.contains(where: { s in
                s.scope == scope && s.blocks.contains { if case .field = $0 { true } else { false } }
            }) {
                let read = try await service.values(app: app, scope: scope)
                values[scope] = read.values
                readErrors[scope] = read.errors
            }
            loadFailure = nil
        } catch {
            loadFailure = error
        }
        loaded = true
    }

    /// The shown value of a field: a staged unit edit, else the stored value, else its default.
    func value(_ section: SettingsSection, _ field: SettingsField) -> JSONValue? {
        if let staged = unitDrafts[section.id]?[field.key] { return staged }
        return values[section.scope]?[field.key] ?? field.defaultValue
    }

    func readError(_ section: SettingsSection, _ field: SettingsField) -> SettingsFailure? {
        readErrors[section.scope]?[field.key]
    }

    func state(_ section: SettingsSection, _ field: SettingsField) -> SettingsFieldState? {
        fieldState[Self.fieldId(section, field)]
    }

    /// Whether a section's fields wait for its Save bar instead of saving one by one.
    func isUnit(_ section: SettingsSection) -> Bool { section.unitSetTool != nil }

    /// A field changed: staged in a unit section, else validated and saved.
    func commit(_ section: SettingsSection, _ field: SettingsField, _ value: JSONValue) {
        let id = Self.fieldId(section, field)
        if let problem = SettingsValidator.problem(field, value) {
            fieldState[id] = .failed(problem)
            return
        }
        if isUnit(section) {
            if value == values[section.scope]?[field.key] {
                unitDrafts[section.id]?[field.key] = nil
            } else {
                unitDrafts[section.id, default: [:]][field.key] = value
            }
            if unitDrafts[section.id]?.isEmpty == true { unitDrafts[section.id] = nil }
            fieldState[id] = nil
            return
        }
        if value == (values[section.scope]?[field.key] ?? field.defaultValue), fieldState[id] == nil { return }
        guard !isOffline else { refuseOffline(id); return }
        lastTried[id] = value
        fieldState[id] = .saving
        enqueue(section.scope) { [weak self] in
            guard let self else { return }
            do throws(SettingsFailure) {
                let out = try await self.service.save(app: self.app, scope: section.scope, path: field.key, value: value)
                switch out {
                case .saved(let kept):
                    self.values[section.scope, default: [:]][field.key] = kept[field.key] ?? value
                    self.fieldState[id] = .saved
                case .pending:
                    self.fieldState[id] = .pending
                }
                self.lastTried[id] = nil
            } catch {
                self.fieldState[id] = .failed(error.text)
            }
        }
    }

    func retry(_ section: SettingsSection, _ field: SettingsField) {
        let id = Self.fieldId(section, field)
        guard let value = lastTried[id] else { fieldState[id] = nil; return }
        fieldState[id] = nil
        commit(section, field, value)
    }

    /// The unit section's edits that would be saved (the core's `UnitChanges`: a change of value).
    func unitChanges(_ section: SettingsSection) -> [String: JSONValue] {
        guard let staged = unitDrafts[section.id], !staged.isEmpty else { return [:] }
        guard let core = section.core else { return staged }
        return JSONValue.parse(SwiftAppSettings.shared.unitChanges(
            section: core, stagedText: JSONValue.object(staged).compactText,
            storedText: JSONValue.object(stored(section)).compactText))?.object ?? [:]
    }

    /// The section's stored values by field key (a field that could not be read is absent).
    func stored(_ section: SettingsSection) -> [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        for case .field(let f) in section.blocks { if let v = values[section.scope]?[f.key] { out[f.key] = v } }
        return out
    }

    func unsavedCount(_ section: SettingsSection) -> Int { unitChanges(section).count }

    func discardUnit(_ section: SettingsSection) {
        unitDrafts[section.id] = nil
        unitState[section.id] = nil
    }

    /// A unit section's Save: one `{ values }` write of the fields the person changed (never a
    /// field they did not touch, nor one that could not be read: the server reads the whole object,
    /// sets the sent fields and writes it back), one approval when it is gated.
    func saveUnit(_ section: SettingsSection) {
        guard let staged = unitDrafts[section.id], !staged.isEmpty else { return }
        guard unitState[section.id] != .saving else { return }
        guard !isOffline else { unitState[section.id] = .failed(String(localized: "native.appSettings.notSavedOffline")); return }
        let changed = unitChanges(section)
        guard !changed.isEmpty else { unitDrafts[section.id] = nil; return }
        let stored = stored(section)
        unitState[section.id] = .saving
        enqueue(section.scope) { [weak self] in
            guard let self else { return }
            do throws(SettingsFailure) {
                switch try await self.service.saveUnit(app: self.app, section: section, staged: changed, stored: stored) {
                case .saved(let kept):
                    for (k, v) in changed { self.values[section.scope, default: [:]][k] = kept[k] ?? v }
                    self.unitDrafts[section.id] = nil
                    self.unitState[section.id] = .saved
                case .pending:
                    self.unitDrafts[section.id] = nil
                    self.unitState[section.id] = .pending
                }
            } catch {
                self.unitState[section.id] = .failed(error.text)
            }
        }
    }

    /// Whether leaving the page would lose staged edits.
    var hasUnsaved: Bool { !unitDrafts.isEmpty }

    private func enqueue(_ scope: SettingsScope, _ work: @escaping @MainActor () async -> Void) {
        let previous = queue[scope]
        queue[scope] = Task { @MainActor in
            await previous?.value
            await work()
        }
    }

    private func refuseOffline(_ id: String) {
        fieldState[id] = .failed(String(localized: "native.appSettings.notSavedOffline"))
    }

    static func offlineToast() -> ToastMessage {
        ToastMessage(text: String(localized: "native.appSettings.offlineNoSave"), systemImage: "wifi.slash")
    }
}

/// A field's own rules (manifest `validation`), checked by the core before a save; the server checks again.
enum SettingsValidator {
    static func problem(_ field: SettingsField, _ value: JSONValue) -> String? {
        guard let core = field.core,
              let problem = SwiftAppSettings.shared.problem(field: core, valueText: value.compactText)
        else { return nil }
        let v = core.validation
        switch problem {
        case .required: return String(localized: "native.appSettings.problemRequired")
        case .notANumber: return String(localized: "native.appSettings.problemNumber")
        case .tooSmall: return String(format: String(localized: "native.appSettings.problemTooSmall"), number(v?.min))
        case .tooLarge: return String(format: String(localized: "native.appSettings.problemTooLarge"), number(v?.max))
        case .pattern: return String(localized: "native.appSettings.problemPattern")
        case .badTime: return String(localized: "native.appSettings.problemTime")
        }
    }

    private static func number(_ n: Any?) -> String {
        guard let d = (n as? NSNumber)?.doubleValue else { return "" }
        return SettingsFieldRow.number(d)
    }
}
