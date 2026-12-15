// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit
@preconcurrency import LiaisonCore

/// LiaisonUI: the native iOS design kit.
///
/// Rules the kit holds for every screen built on it:
/// - Liquid Glass comes only from the system (`glassEffect`, `GlassEffectContainer`,
///   the `.glass` / `.glassProminent` button styles, toolbar and tab bar glass).
///   Glass is for the control layer that floats over content (buttons, the
///   composer, banners, toasts); content itself (rows, cards) sits on grouped
///   system backgrounds.
/// - Colour carries the web's roles (D33), read from the shared core
///   (`BrandColours`, checked against apps/web/src/styles/theme.css): the brand
///   accent as the tint, each app's identity hue, the person and agent avatar
///   palettes, success/warning/danger, ticket status and priority, the charts.
///   Colour is never the only cue: words, glyphs and badges stay.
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

    /// A light/dark pair from the shared core, resolved by the trait collection.
    static func tone(light: String, dark: String) -> Color {
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }

    /// A colour the core picks per theme (a status, a priority), or nil when it has none.
    static func themed(_ pick: @escaping (Bool) -> String?) -> Color? {
        guard let light = pick(false), let dark = pick(true) else { return nil }
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }

    static let success = tone(light: BrandColours.shared.SUCCESS.light, dark: BrandColours.shared.SUCCESS.dark)
    static let warning = tone(light: BrandColours.shared.WARNING.light, dark: BrandColours.shared.WARNING.dark)
    static let danger = tone(light: BrandColours.shared.DANGER.light, dark: BrandColours.shared.DANGER.dark)

    /// The app's filled square, behind a white glyph (web `appSquareColor`).
    static func appSquare(_ appId: String) -> Color { Color(uiColor: UIColor(hex: BrandColours.shared.appSquare(appId: appId))) }

    /// A person's disc (web `--avatar-N-bg`), by a stable seed.
    static func person(_ seed: String) -> Color { Color(uiColor: UIColor(hex: BrandColours.shared.personAvatar(seed: seed))) }

    /// A channel's "#" tile, by its thread id (the avatar palette, white glyph on it).
    static func channel(_ threadId: String) -> Color { Color(uiColor: UIColor(hex: BrandColours.shared.channelTint(threadId: threadId))) }

    /// An agent's disc (web `--agent-avatar-N`): its stored slot, else the hash of its id.
    static func agent(_ seed: String, stored: Int64?) -> (from: Color, to: Color) {
        let a = BrandColours.shared.agentAvatar(agentId: seed, stored: stored.map { KotlinLong(value: $0) })
        return (Color(uiColor: UIColor(hex: a.from)), Color(uiColor: UIColor(hex: a.to)))
    }

    /// A ticket status's dot (web TicketDetail STATUS_TONE).
    static func ticketStatus(_ status: String?) -> Color? {
        themed { BrandColours.shared.ticketStatus(status: status, dark: $0) }
    }

    /// A ticket priority's word colour (high, urgent), nil when it stays neutral.
    static func ticketPriority(_ priority: String?) -> Color? {
        themed { BrandColours.shared.ticketPriority(priority: priority, dark: $0) }
    }
}

/// An app's glyph in white on its filled square, as the web phone's Work rows draw it: the row
/// reads by its colour before its label (which still names it).
struct AppGlyph: View {
    let appId: String
    let systemImage: String

    var body: some View {
        GlyphSquare(fill: LiaisonColor.appSquare(appId), systemImage: systemImage, baseSide: 30)
    }
}

/// A Settings row's tint (the Settings app's coloured squares): each hue goes through the same
/// rule as an app square, so the white glyph keeps at least 3:1 on it in light and dark.
enum SettingsTint {
    case red, orange, green, teal, blue, indigo, purple, grey

    var color: Color {
        switch self {
        case .grey: return Color(uiColor: UIColor(hex: BrandColours.shared.hsl(hue: 220, saturation: 9, lightness: 46)))
        case .red: return Self.square(hue: 2)
        case .orange: return Self.square(hue: 28)
        case .green: return Self.square(hue: 140)
        case .teal: return Self.square(hue: 185)
        case .blue: return Self.square(hue: 212)
        case .indigo: return Self.square(hue: 238)
        case .purple: return Self.square(hue: 275)
        }
    }

    private static func square(hue: Int32) -> Color {
        Color(uiColor: UIColor(hex: BrandColours.shared.appSquareForHue(hue: hue)))
    }
}

/// A Settings row's leading symbol: a white glyph on a 29 pt tinted rounded square.
struct SettingsGlyph: View {
    let tint: SettingsTint
    let systemImage: String

    var body: some View {
        GlyphSquare(fill: tint.color, systemImage: systemImage, baseSide: 29)
    }
}

/// A Settings row's label: its tinted square, then the title.
struct SettingsLabel: View {
    let title: LocalizedStringKey
    let systemImage: String
    let tint: SettingsTint

    init(_ title: LocalizedStringKey, systemImage: String, tint: SettingsTint) {
        self.title = title
        self.systemImage = systemImage
        self.tint = tint
    }

    var body: some View {
        Label {
            Text(title)
        } icon: {
            SettingsGlyph(tint: tint, systemImage: systemImage)
        }
    }
}

/// A white glyph centred on a filled continuous rounded square that grows with the text size
/// (capped, so an accessibility size keeps the row's text the room).
struct GlyphSquare: View {
    let fill: Color
    let systemImage: String
    @ScaledMetric private var side: CGFloat

    init(fill: Color, systemImage: String, baseSide: CGFloat) {
        self.fill = fill
        self.systemImage = systemImage
        _side = ScaledMetric(wrappedValue: baseSide, relativeTo: .body)
    }

    var body: some View {
        let s = min(side, 52)
        Image(systemName: systemImage)
            .font(.system(size: s * 0.52, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: s, height: s)
            .background(fill, in: RoundedRectangle(cornerRadius: s * 0.26, style: .continuous))
            .accessibilityHidden(true)
    }
}

extension UIColor {
    /// `#rrggbb` (anything else: grey).
    convenience init(hex: String) {
        self.init(rgb: UInt32(hex.dropFirst(), radix: 16) ?? 0x808080)
    }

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
