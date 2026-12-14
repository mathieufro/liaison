// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The decision toast (ui:decision-toasts): one calm glass undo bar per decision ("Approving in
/// 6s" over the item's title, a countdown bar, Undo), grouped when there are several ("3 decisions", Undo all,
/// Hide decisions). It sits in the bottom safe area of the screen, above the tab bar and
/// never over a decide row (the list scrolls above it). The countdown reads the queue's own
/// send time, so what it shows and when the decision goes never differ.
struct DecisionToastStack: View {
    let desk: AgentDesk

    var body: some View {
        let rows = desk.toasts
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                if rows.count > 1 { groupHeader(rows) }
                if rows.count == 1 || !desk.toastsHidden {
                    ForEach(rows) { row in DecisionToastRowView(row: row, desk: desk) }
                }
            }
            .padding(12)
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            // At the largest text sizes the toast stays a strip, so the list keeps room above it.
            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("decision-toast")
        }
    }

    private func groupHeader(_ rows: [DecisionToastRow]) -> some View {
        let waiting = rows.filter { $0.phase == .queued }.count
        let sending = rows.filter { $0.phase == .sending }.count
        let done = rows.filter { $0.phase == .done }.count
        var parts = [L10n.t("kernel.decisionToast.decisions", "\(rows.count)")]
        if waiting > 0 { parts.append(L10n.t("kernel.decisionToast.waiting", "\(waiting)")) }
        if sending > 0 { parts.append(L10n.t("kernel.decisionToast.inProgress", "\(sending)")) }
        if done > 0 { parts.append(L10n.t("kernel.decisionToast.done", "\(done)")) }
        return HStack(spacing: 10) {
            Text(verbatim: parts.joined(separator: " · "))
                .font(.subheadline.weight(.medium))
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("decision-toast-summary")
            if waiting > 0 {
                Button("kernel.decisionToast.undoAll") { withAnimation(.snappy) { desk.undoAll() } }
                    .buttonStyle(.glass)
                    .frame(minHeight: 44)
                    .fixedSize()
                    .accessibilityIdentifier("decision-toast-undo-all")
            }
            Button(desk.toastsHidden ? "kernel.decisionToast.show" : "kernel.decisionToast.hide") {
                withAnimation(.snappy) { desk.toastsHidden.toggle() }
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .frame(minHeight: 44)
            .fixedSize()
            .accessibilityIdentifier("decision-toast-toggle")
        }
    }
}

/// One decision as an undo bar, like Mail's "Undo Send": what happens (with the seconds left)
/// over the item's title on one line, Undo trailing, a thin countdown bar under it. The title
/// is truncated on screen and read in full by VoiceOver, so the bar never grows into a slab.
struct DecisionToastRowView: View {
    let row: DecisionToastRow
    let desk: AgentDesk

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { context in
            let left = max(0, row.sendsAt.timeIntervalSince(context.date))
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .center, spacing: 12) {
                    text(left: left)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if row.phase == .queued {
                        Button("kernel.decisionToast.undo") { withAnimation(.snappy) { desk.undo(row) } }
                            .buttonStyle(.glass)
                            .frame(minHeight: 44)
                            .fixedSize()
                            .accessibilityIdentifier("decision-toast-undo-\(row.key)")
                    }
                }
                if row.phase == .queued {
                    ProgressView(value: left, total: max(row.windowSeconds, 0.1))
                        .progressViewStyle(.linear)
                        .tint(.secondary)
                        .accessibilityHidden(true)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("decision-toast-row-\(row.key)")
    }

    private func text(left: TimeInterval) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: row.statusText(left: left))
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .lineLimit(1)
                .accessibilityIdentifier("decision-toast-status-\(row.key)")
            if let title = row.title {
                Text(verbatim: stepsSuffix.map { "\(title) · \($0)" } ?? title)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                    .accessibilityLabel(Text(verbatim: accessibleTitle(title)))
                    .accessibilityIdentifier("decision-toast-title-\(row.key)")
            }
        }
    }

    /// "3 steps" for a sequence; the steps themselves are read by VoiceOver, not drawn.
    private var stepsSuffix: String? {
        row.steps.count > 1 ? L10n.t("kernel.decisionToast.sequenceSteps", "\(row.steps.count)") : nil
    }

    private func accessibleTitle(_ title: String) -> String {
        guard let stepsSuffix else { return title }
        let steps = row.steps.enumerated().map { L10n.numbered($0.offset, $0.element) }
        return ([title, stepsSuffix] + steps).joined(separator: ", ")
    }
}

/// Where the decisions are made: the toast stack in the bottom safe area, and the payload
/// editor as a full-height sheet. Applied once per tab stack.
struct DecisionChrome: ViewModifier {
    let desk: AgentDesk?

    func body(content: Content) -> some View {
        if let desk {
            content
                .safeAreaInset(edge: .bottom, spacing: 0) { DecisionToastStack(desk: desk) }
                .animation(.snappy, value: desk.toasts)
                #if DEBUG
                .overlay(alignment: .topLeading) { if AppEnvironment.isStub { StubDecisionLogLabel() } }
                #endif
        } else {
            content
        }
    }
}

extension View {
    func decisionChrome(_ desk: AgentDesk?) -> some View { modifier(DecisionChrome(desk: desk)) }
}

/// The payload editor sheet, at the shell's root (one per app).
struct PayloadEditorSheet: ViewModifier {
    let desk: AgentDesk?

    func body(content: Content) -> some View {
        if let desk {
            @Bindable var bindable = desk
            content.sheet(item: $bindable.editing) { item in
                NavigationStack { EditPayloadScreen(item: item, desk: desk) }
                    .presentationDetents([.large])
            }
        } else {
            content
        }
    }
}

extension DecisionToastRow {
    /// "Approving in 6s", "Approving", "Approved": the toast's line, and what VoiceOver hears.
    func statusText(left: TimeInterval) -> String {
        let seconds = "\(Int(left.rounded(.up)))"
        switch (phase, isAccessRequest, approves) {
        case (.queued, false, true): return L10n.t("kernel.decisionToast.approvingIn", seconds)
        case (.queued, false, false): return L10n.t("kernel.decisionToast.rejectingIn", seconds)
        case (.queued, true, true): return L10n.t("kernel.decisionToast.grantingIn", seconds)
        case (.queued, true, false): return L10n.t("kernel.decisionToast.denyingIn", seconds)
        case (.sending, false, true): return L10n.t("kernel.decisionToast.approving")
        case (.sending, false, false): return L10n.t("kernel.decisionToast.rejecting")
        case (.sending, true, true): return L10n.t("kernel.decisionToast.granting")
        case (.sending, true, false): return L10n.t("kernel.decisionToast.denying")
        case (.done, false, true): return L10n.t("kernel.decisionToast.approved")
        case (.done, false, false): return L10n.t("kernel.decisionToast.rejected")
        case (.done, true, true): return L10n.t("kernel.decisionToast.granted")
        case (.done, true, false): return L10n.t("kernel.decisionToast.denied")
        }
    }
}
