// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// The words of search hits and chips: an app's name, a record type's label.
enum SearchLabels {
    /// The app's name from the catalog ("Workspace" for `kernel`), else its id in words.
    static func app(_ app: String) -> String {
        if let known = localized("kernel.capabilities.apps.\(app)") { return known }
        let spaced = app.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ")
        return spaced.prefix(1).uppercased() + spaced.dropFirst()
    }

    /// The record type's label (`kernel.searchUi.entityTypes.<type>`), else the type spaced.
    static func type(_ type: String) -> String {
        localized("kernel.searchUi.entityTypes.\(type)") ?? app(type)
    }

    /// A type chip's label (`kernel.searchUi.entityTypeChips.<type>`), else the type's label.
    static func typeChip(_ type: String) -> String {
        localized("kernel.searchUi.entityTypeChips.\(type)") ?? Self.type(type)
    }

    /// Chips compare apps and types by these labels (an app that reads like a type is left out).
    static func chip(_ value: String) -> String { localized("kernel.searchUi.entityTypeChips.\(value)") ?? app(value) }

    /// A hit without a title reads its type, capitalised ("Message").
    static func untitled(_ type: String) -> String {
        let label = Self.type(type)
        return label.prefix(1).uppercased() + label.dropFirst()
    }

    /// "{App} · {Type}" under a hit's title.
    static func line(_ hit: SearchHit) -> String { "\(app(hit.app)) · \(type(hit.entityType))" }

    static func symbol(_ hit: SearchHit) -> String {
        switch hit.entityType {
        case "message": "text.bubble"
        case "thread", "conversation": "bubble.left.and.bubble.right"
        case "file", "document": "doc"
        case "contact", "customer", "user": "person"
        case "company": "building.2"
        case "ticket": "ticket"
        case "task", "project": "checklist"
        case "event": "calendar"
        case "invoice", "order": "doc.text"
        case "product": "shippingbox"
        default: "square.stack"
        }
    }

    private static func localized(_ key: String) -> String? {
        let text = NSLocalizedString(key, comment: "")
        return text == key ? nil : text
    }
}
