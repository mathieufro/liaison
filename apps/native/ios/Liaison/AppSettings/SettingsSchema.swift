// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

// The declarative settings page as the SwiftUI views draw it: the core's parsed page
// (`sh.liaison.core.appsettings`: sections and blocks read defensively, unknown blocks
// never guessed, the unit-save rule, the field checks) mirrored as Swift values the views
// can compare and switch over. Nothing is parsed here: `SettingsMapping.page` maps the
// core's `SettingsPage`, and the core field rides along for its checks.

typealias CoreSettingsField = LiaisonCore.SettingsField

/// The field types this build has a control for (app SDK `SETTINGS_FIELD_TYPES`).
enum SettingsFieldType: String, CaseIterable, Sendable {
    case text, textarea, number, toggle, select, multiselect, url, email, date, dates, duration, schedule
}

/// An option of a select, multiselect, or an enum/status column.
struct SettingsOption: Equatable, Identifiable {
    let value: JSONValue
    let label: String
    let labelKey: String?
    var id: String { value.display }
}

struct SettingsField: Equatable, Identifiable {
    let key: String
    let type: SettingsFieldType
    let label: String
    let labelKey: String?
    let help: String?
    let helpKey: String?
    let options: [SettingsOption]
    let optionsTool: String?
    let defaultValue: JSONValue?
    /// The core's field: its checks (`SettingsValues.problem`) are the ones both apps run.
    let core: CoreSettingsField?
    var id: String { key }
}

struct SettingsFallback: Equatable, Sendable {
    let text: String
    /// A path on the server (`/...`) or an anchor (`#...`); never a host.
    let href: String?
}

struct SettingsListColumn: Equatable, Identifiable {
    enum Format: String, Sendable { case text, datetime, `enum`, status, basisPoints }
    let key: String
    let label: String
    let labelKey: String?
    let format: Format
    let options: [SettingsOption]
    let errorKey: String?
    var id: String { key }
}

struct SettingsRowAction: Equatable, Sendable {
    let label: String
    let labelKey: String?
    let tool: String
}

struct SettingsListBlock: Equatable {
    let title: String?
    let titleKey: String?
    let list: String
    let create: String?
    let update: String?
    let archive: String?
    let rowActions: [SettingsRowAction]
    let columns: [SettingsListColumn]
    let createFields: [SettingsField]
    let archiveLabel: String?
    let archiveLabelKey: String?
    let revealOnCreate: String?
    /// The manifest's line (and link) for a client that cannot draw it after all.
    var fallback: SettingsFallback? = nil
}

struct SettingsTreeBlock: Equatable, Sendable {
    let list: String
    let create: String
    let update: String
    let reorder: String
    let archive: String
    let maxDepth: Int
    var fallback: SettingsFallback? = nil
}

struct SettingsConnectionsBlock: Equatable, Sendable {
    let names: [String]?
    var fallback: SettingsFallback? = nil
}

enum SettingsBlock: Equatable {
    case field(SettingsField)
    case connections(SettingsConnectionsBlock)
    case list(SettingsListBlock)
    case tree(SettingsTreeBlock)
    /// A custom block: the two the native apps draw (`TicketsInboxRouting`, `TicketsIdSegments`),
    /// or a web screen with no native counterpart (`MailAccounts`, ...), opened in the browser.
    case custom(component: String, fallback: SettingsFallback?)
    /// An add-on's own custom block: an export of its interface bundle, drawn inline in its
    /// sandboxed frame (S30); where the app draws nothing here, its fallback line or the web page.
    case frame(component: String, fallback: SettingsFallback?)
    /// A connection's write-only secrets (`appSecrets`): set on the web, where the secret is typed
    /// once and never read back; this build offers that page (the section), never "update Liaison".
    case appSecrets(connection: String, fallback: SettingsFallback?)
    /// A block, or a field type, this build cannot draw.
    case unsupported(kind: String, fallback: SettingsFallback?)
}

struct SettingsSection: Equatable, Identifiable {
    enum Scope: String, Sendable { case user, org }
    let id: String
    let title: String
    let titleKey: String?
    let description: String?
    let descriptionKey: String?
    let scope: Scope
    let adminScope: String?
    let blocks: [SettingsBlock]
    /// The set tool the section saves through as ONE unit (core `unitSetTool`), else nil.
    let unitSetTool: String?
    /// The core's section: its unit-save rule (`UnitChanges`) is the one both apps run.
    var core: LiaisonCore.SettingsSection? = nil
}

/// The core's parsed page as Swift values.
enum SettingsMapping {
    static func page(_ page: SettingsPage) -> [SettingsSection] { page.sections.map(section) }

    /// The sections of `GET /api/app-settings/:app/sections`'s data, parsed by the core.
    static func page(app: String, json: JSONValue, frames: Bool = false) -> [SettingsSection] {
        page(SwiftAppSettings.shared.page(app: app, dataText: json.compactText, frames: frames))
    }

    static func section(_ s: LiaisonCore.SettingsSection) -> SettingsSection {
        SettingsSection(
            id: s.id, title: s.title.text, titleKey: s.title.key, description: s.description_?.text,
            descriptionKey: s.description_?.key, scope: s.scope == .org ? .org : .user, adminScope: s.adminScope,
            blocks: s.blocks.map(block), unitSetTool: s.unitSetTool, core: s)
    }

    static func block(_ b: LiaisonCore.SettingsBlock) -> SettingsBlock {
        switch onEnum(of: b) {
        case .field(let f): return .field(field(f.field))
        case .connections(let c): return .connections(SettingsConnectionsBlock(names: c.names, fallback: fallback(c.fallback)))
        case .listBlock(let l):
            return .list(SettingsListBlock(
                title: l.title?.text, titleKey: l.title?.key, list: l.ops.list, create: l.ops.create, update: l.ops.update,
                archive: l.ops.archive,
                rowActions: l.ops.rowActions.map { SettingsRowAction(label: $0.label.text, labelKey: $0.label.key, tool: $0.tool) },
                columns: l.columns.map { c in
                    SettingsListColumn(
                        key: c.key, label: c.label.text, labelKey: c.label.key,
                        format: SettingsListColumn.Format(rawValue: c.format.wire) ?? .text, options: c.options.map(option),
                        errorKey: c.errorKey)
                },
                createFields: l.createFields.map(field), archiveLabel: l.archiveLabel?.text, archiveLabelKey: l.archiveLabel?.key,
                revealOnCreate: l.revealOnCreate, fallback: fallback(l.fallback)))
        case .tree(let t):
            return .tree(SettingsTreeBlock(
                list: t.ops.list, create: t.ops.create, update: t.ops.update, reorder: t.ops.reorder, archive: t.ops.archive,
                maxDepth: Int(t.maxDepth), fallback: fallback(t.fallback)))
        case .custom(let c): return .custom(component: c.kind.component, fallback: fallback(c.fallback))
        case .frame(let f): return .frame(component: f.component, fallback: fallback(f.fallback))
        case .appSecrets(let a): return .appSecrets(connection: a.connection, fallback: fallback(a.fallback))
        case .unsupported(let u):
            // A web custom screen with no native counterpart opens on the server's page.
            if u.what.hasPrefix("custom:") {
                return .custom(component: String(u.what.dropFirst("custom:".count)), fallback: fallback(u.fallback))
            }
            return .unsupported(kind: u.what, fallback: fallback(u.fallback))
        }
    }

    static func field(_ f: CoreSettingsField) -> SettingsField {
        SettingsField(
            key: f.key, type: SettingsFieldType(rawValue: f.type.wire) ?? .text, label: f.label.text, labelKey: f.label.key,
            help: f.help?.text, helpKey: f.help?.key, options: f.options.map(option), optionsTool: f.optionsTool,
            defaultValue: JSONValue.parse(SwiftAppSettings.shared.defaultText(field: f)), core: f)
    }

    static func option(_ o: LiaisonCore.SettingsOption) -> SettingsOption {
        SettingsOption(value: AgentCoreMapping.json(o.value) ?? .string(o.valueText), label: o.label.text, labelKey: o.label.key)
    }

    static func fallback(_ f: LiaisonCore.SettingsFallback?) -> SettingsFallback? {
        f.map { SettingsFallback(text: $0.text, href: $0.href) }
    }
}

extension SettingsSection.Scope {
    var core: LiaisonCore.SettingsScope { self == .org ? .org : .user }
}

extension JSONValue {
    /// The value at a dot path of an object.
    func at(path: String) -> JSONValue? {
        var cur: JSONValue? = self
        for seg in path.split(separator: ".") { cur = cur?[String(seg)] }
        return cur
    }

    var double: Double? { if case .number(let n) = self { return n }; return nil }

    /// Rows out of a list tool's answer: an array, or `{ rows | items | nodes | data }`, or the one array it holds.
    var rows: [[String: JSONValue]] {
        let arr: [JSONValue]?
        switch self {
        case .array(let a): arr = a
        case .object(let o):
            arr = [o["rows"], o["items"], o["nodes"], o["data"]].compactMap { $0?.array }.first
                ?? { let all = o.values.compactMap(\.array); return all.count == 1 ? all[0] : nil }()
        default: arr = nil
        }
        return (arr ?? []).compactMap(\.object)
    }

    /// Compact JSON text (a request body).
    var compactText: String {
        guard let data = try? JSONSerialization.data(
                withJSONObject: any, options: [.sortedKeys, .fragmentsAllowed, .withoutEscapingSlashes]),
              let text = String(data: data, encoding: .utf8)
        else { return "null" }
        return text
    }
}

extension JSONValue: Hashable {
    func hash(into hasher: inout Hasher) { hasher.combine(compactText) }
}
