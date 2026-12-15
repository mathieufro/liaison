// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// One line of what an approval would do ("To", "Amount", ...).
struct ApprovalPayloadRow: Identifiable, Hashable {
    let id: String
    let label: String
    let value: String
}

/// A pending action an agent asks a person to approve.
///
/// Approve is the one prominent action. Edit hands off to a pushed editor
/// screen (cognitive work is never a popup). Deny is the only trivial confirm.
struct ApprovalCard: View {
    let id: String
    let title: String
    let summary: String
    var rows: [ApprovalPayloadRow] = []
    var isBusy = false
    let onApprove: () -> Void
    let onDeny: () -> Void
    let onEdit: () -> Void

    @State private var confirmingDeny = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label {
                Text(title)
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutProbe("\(id).title")
            } icon: {
                Image(systemName: "checkmark.seal")
                    .foregroundStyle(LiaisonColor.accent)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)

            Text(summary)
                .font(.body)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .layoutProbe("\(id).summary")

            if !rows.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(rows) { row in
                        payloadRow(row)
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
            }

            actions
        }
        .padding(16)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
        .confirmationDialog("native.kit.denyConfirmTitle", isPresented: $confirmingDeny, titleVisibility: .visible) {
            Button("native.kit.deny", role: .destructive, action: onDeny)
                .accessibilityIdentifier("\(id).deny.confirm")
            Button("native.kit.cancel", role: .cancel) {}
        } message: {
            Text("native.kit.denyConfirmMessage")
        }
    }

    @ViewBuilder private func payloadRow(_ row: ApprovalPayloadRow) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        layout {
            Text(row.label)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
            Text(row.value)
                .font(.subheadline.weight(.medium))
                .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
                .fixedSize(horizontal: false, vertical: true)
                .layoutProbe("\(id).row.\(row.id)")
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(id).row.\(row.id)")
    }

    private var actions: some View {
        // Side by side each action keeps its one-line width (Approve first and filled, never
        // "Ap-/prove"); the larger text sizes stack them full width.
        let stacked = ApprovalCardView.stacksDecideRow(typeSize: typeSize, width: .infinity)
        let layout = stacked
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 8))
        return GlassEffectContainer(spacing: 8) {
            layout {
                PrimaryButton(
                    title: "native.kit.approve", systemImage: "checkmark", id: "\(id).approve",
                    fullWidth: stacked, singleLine: !stacked, action: onApprove)
                    .fixedSize(horizontal: !stacked, vertical: false)
                SecondaryButton(title: "native.kit.edit", id: "\(id).edit", fullWidth: stacked, singleLine: !stacked, action: onEdit)
                    .fixedSize(horizontal: !stacked, vertical: false)
                SecondaryButton(title: "native.kit.deny", id: "\(id).deny", fullWidth: stacked, singleLine: !stacked) {
                    confirmingDeny = true
                }
                .fixedSize(horizontal: !stacked, vertical: false)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .disabled(isBusy)
    }
}
