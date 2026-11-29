// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit

/// LiaisonUI: the native iOS design kit.
///
/// Rules the kit holds for every screen built on it:
/// - Liquid Glass comes only from the system (`glassEffect`, `GlassEffectContainer`,
///   the `.glass` / `.glassProminent` button styles, toolbar and tab bar glass).
///   Glass is for the control layer that floats over content (buttons, the
///   composer, banners, toasts); content itself (rows, cards) sits on grouped
///   system backgrounds.
/// - Colour is semantic system colour plus ONE brand accent, the web theme's
///   `--color-accent` (apps/web/src/styles/theme.css). Urgency changes order,
///   never colour: nothing here paints red or orange to get attention.
/// - Type is system text styles only, so Dynamic Type reaches AX5; essential
///   text wraps and is never truncated.
/// - Every control carries an accessibility identifier (the test id) and a
///   VoiceOver label read from the generated string catalog.
enum LiaisonColor {
    /// `--color-accent`: #4A5468 in light, #B0B8C8 in dark.
    static let accent = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(rgb: 0xB0B8C8) : UIColor(rgb: 0x4A5468)
    })

    /// `--color-accent-foreground`: what is painted on the accent (#FFFFFF light, #16161A dark).
    static let onAccent = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(rgb: 0x16161A) : UIColor(rgb: 0xFFFFFF)
    })

    /// A quiet wash of the accent for fills behind accent content (avatars, payload wells).
    static let accentWash = accent.opacity(0.14)

    /// Card surfaces: grouped system backgrounds, so light/dark and increased
    /// contrast follow the system.
    static let cardBackground = Color(uiColor: .secondarySystemGroupedBackground)
    static let wellBackground = Color(uiColor: .tertiarySystemFill)
    static let screenBackground = Color(uiColor: .systemGroupedBackground)
}

extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(
            red: CGFloat((rgb >> 16) & 0xFF) / 255,
            green: CGFloat((rgb >> 8) & 0xFF) / 255,
            blue: CGFloat(rgb & 0xFF) / 255,
            alpha: 1
        )
    }
}

/// Corner radii, continuous, nested so inner shapes stay concentric with outer ones.
enum LiaisonRadius {
    static let card: CGFloat = 22
    static let well: CGFloat = 14
}

extension View {
    /// The app-wide tint. The shell applies it once at its root.
    func liaisonTheme() -> some View {
        tint(LiaisonColor.accent)
    }
}

/// Copy the kit formats itself (placeholders and plurals) from the generated catalog.
enum LiaisonStrings {
    /// `native.kit.badgeCount`: "3 new items", plural-aware.
    static func badgeCount(_ count: Int) -> String {
        String.localizedStringWithFormat(NSLocalizedString("native.kit.badgeCount", comment: ""), count)
    }

    /// `native.kit.agentAvatarLabel`: "Claire's agent, agent".
    static func agentAvatarLabel(_ name: String) -> String {
        String(format: String(localized: "native.kit.agentAvatarLabel"), name)
    }
}
