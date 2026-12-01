// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Catalog strings with values (`{{name}}` became `%1$@`, a count `%1$lld`): formatted with
/// the catalog's plural rules. Every key is a key of apps/native/strings/keys.json.
enum L10n {
    static func t(_ key: String, _ args: CVarArg...) -> String {
        let format = NSLocalizedString(key, comment: "")
        return args.isEmpty ? format : String(format: format, locale: Locale.current, arguments: args)
    }

    /// "2. Reply to Amina": a step of a sequence, numbered from 1.
    static func numbered(_ index: Int, _ text: String) -> String { (index + 1).formatted() + ". " + text }

    /// A label and its value on one line ("Last attempt failed: timeout").
    static func joined(_ label: String, _ value: String) -> String { label + " " + value }
}
