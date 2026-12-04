// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// A project status as a person reads it (core ProjectStatusLabel, the web's prettyStatus): a
/// seeded column ("in_progress") in the reader's language, a named one tidied. The stored
/// label stays the identity (test ids, moves); only what is drawn goes through here.
enum ProjectStatusText {
    static func display(_ label: String) -> String {
        if let key = ProjectStatusLabel.shared.catalogKey(label: label) {
            return String(localized: String.LocalizationValue(key))
        }
        return ProjectStatusLabel.shared.tidy(label: label)
    }
}
