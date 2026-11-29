// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// A quiet accent dot that marks an unread item. Weight, not colour noise.
struct UnreadDot: View {
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 9

    var body: some View {
        Circle()
            .fill(LiaisonColor.accent)
            .frame(width: size, height: size)
            .accessibilityLabel(Text("native.kit.unread"))
    }
}

/// A count of new items, accent filled.
struct CountBadge: View {
    let count: Int
    var id: String?

    var body: some View {
        Text(count, format: .number)
            .font(.caption.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(LiaisonColor.onAccent)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(LiaisonColor.accent, in: Capsule())
            .fixedSize()
            .accessibilityLabel(LiaisonStrings.badgeCount(count))
            .accessibilityIdentifier(id ?? "")
    }
}

/// A list row: leading view (avatar or symbol), title, optional subtitle, an
/// unread dot, a count badge and a trailing accessory.
///
/// The title is essential and wraps without limit. At accessibility sizes the
/// row stacks vertically so the title gets the full width.
struct ListRow<Leading: View, Accessory: View>: View {
    /// Accessibility identifier of the row (the test id).
    let id: String
    let title: String
    var subtitle: String?
    var isUnread = false
    var badgeCount: Int?
    @ViewBuilder var leading: () -> Leading
    @ViewBuilder var accessory: () -> Accessory

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
        layout {
            // The title already names the person or agent; the picture would repeat it.
            leading().accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if isUnread { UnreadDot() }
                    Text(title)
                        .font(.body.weight(isUnread ? .semibold : .regular))
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                        .layoutProbe("\(id).title")
                }
                if let subtitle {
                    // A preview line, not essential: two lines, more at large sizes.
                    Text(subtitle)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(stacked ? 4 : 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if badgeCount != nil || Accessory.self != EmptyView.self {
                HStack(spacing: 8) {
                    if let badgeCount, badgeCount > 0 { CountBadge(count: badgeCount) }
                    accessory()
                }
            }
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(id)
    }
}

extension ListRow where Accessory == EmptyView {
    init(
        id: String, title: String, subtitle: String? = nil, isUnread: Bool = false,
        badgeCount: Int? = nil, @ViewBuilder leading: @escaping () -> Leading
    ) {
        self.init(
            id: id, title: title, subtitle: subtitle, isUnread: isUnread, badgeCount: badgeCount,
            leading: leading, accessory: { EmptyView() })
    }
}

extension ListRow where Leading == EmptyView, Accessory == EmptyView {
    init(id: String, title: String, subtitle: String? = nil, isUnread: Bool = false, badgeCount: Int? = nil) {
        self.init(
            id: id, title: title, subtitle: subtitle, isUnread: isUnread, badgeCount: badgeCount,
            leading: { EmptyView() }, accessory: { EmptyView() })
    }
}

/// A section title, optionally with one trailing action.
struct SectionHeader: View {
    let title: LocalizedStringKey
    var id: String
    var actionTitle: LocalizedStringKey?
    var action: (() -> Void)?

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
        layout {
            Text(title)
                .font(.title3.weight(.semibold))
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(id)
                .layoutProbe("\(id).title")
            if !typeSize.isAccessibilitySize { Spacer(minLength: 8) }
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .font(.subheadline.weight(.medium))
                    .accessibilityIdentifier("\(id).action")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
